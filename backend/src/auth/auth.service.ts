import { randomBytes, randomInt } from "node:crypto";
import {
	BadRequestException,
	ConflictException,
	Injectable,
	UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { AuthAuditAction, AuthAuditResult, UserStatus } from "@prisma/client";
import { compare, hash } from "bcryptjs";
import { MailService } from "../mail/mail.service";
import { PrismaService } from "../prisma/prisma.service";
import type { ForgotPasswordDto } from "./dto/forgot-password.dto";
import type { LoginDto } from "./dto/login.dto";
import type { RegisterDto } from "./dto/register.dto";
import type { ResendVerificationDto } from "./dto/resend-verification.dto";
import type { ResetPasswordDto } from "./dto/reset-password.dto";
import type { UpdateProfileDto } from "./dto/update-profile.dto";
import type { VerifyEmailDto } from "./dto/verify-email.dto";
import type { GoogleUser } from "./strategies/google.strategy";

type RequestContext = {
	ipAddress?: string;
	userAgent?: string;
};

type AuthenticatedUser = {
	id: string;
	email: string;
	phoneNumber: string | null;
	fullName: string;
};

export type CurrentUser = AuthenticatedUser & {
	avatarUrl: string | null;
	pendingEmail: string | null;
	gender: string | null;
	emailVerified: boolean;
	createdAt: Date;
};

export type UpdateProfileResult = {
	user: CurrentUser;
	requiresEmailVerification: boolean;
	verificationEmail: string | null;
};

export type LoginResult = {
	user: AuthenticatedUser;
	accessToken: string;
	refreshToken: string;
	accessTokenExpiresInSeconds: number;
	refreshTokenExpiresAt: Date;
};

export type RegisterResult = {
	email: string;
	fullName: string;
	requiresEmailVerification: true;
	verificationCodeExpiresInMinutes: number;
};

type AccessTokenPayload = {
	sub?: string;
	email?: string;
	sessionId?: string;
	type?: string;
};

function createDefaultAvatarUrl() {
	const seed = randomBytes(16).toString("hex");
	return `https://api.dicebear.com/9.x/lorelei/svg?seed=${seed}`;
}

@Injectable()
export class AuthService {
	private readonly accessTokenExpiresInSeconds = 15 * 60;
	private readonly verificationCodeExpiresInMinutes = 10;
	private readonly passwordResetCodeExpiresInMinutes = 10;
	private readonly maxVerificationAttempts = 5;
	private readonly maxResetAttempts = 5;

	constructor(
		private readonly prisma: PrismaService,
		private readonly jwtService: JwtService,
		private readonly configService: ConfigService,
		private readonly mailService: MailService,
	) {}

	async register(
		registerDto: RegisterDto,
		context: RequestContext,
	): Promise<RegisterResult> {
		const email = registerDto.email.toLowerCase();
		const existingUser = await this.prisma.user.findFirst({
			where: {
				OR: [
					{ email },
					...(registerDto.phoneNumber
						? [{ phoneNumber: registerDto.phoneNumber }]
						: []),
				],
			},
		});

		if (existingUser) {
			if (existingUser.email === email) {
				throw new ConflictException("Email is already registered.");
			}
			throw new ConflictException("Phone number is already registered.");
		}

		const passwordHash = await hash(registerDto.password, 12);
		const fullName = `${registerDto.firstName} ${registerDto.lastName}`.trim();

		const user = await this.prisma.user.create({
			data: {
				email,
				phoneNumber: registerDto.phoneNumber || null,
				fullName,
				gender: registerDto.gender || null,
				passwordHash,
				avatarUrl: createDefaultAvatarUrl(),
				status: UserStatus.ACTIVE,
			},
		});

		await this.writeLoginAudit({
			emailOrMobile: email,
			result: AuthAuditResult.SUCCESS,
			context,
			userId: user.id,
			action: AuthAuditAction.REGISTER,
		});

		await this.issueVerificationCode(user);

		return {
			email: user.email,
			fullName: user.fullName,
			requiresEmailVerification: true,
			verificationCodeExpiresInMinutes: this.verificationCodeExpiresInMinutes,
		};
	}

	async verifyEmail(
		verifyEmailDto: VerifyEmailDto,
		context: RequestContext,
	): Promise<LoginResult> {
		const email = verifyEmailDto.email.toLowerCase();
		const user = await this.prisma.user.findFirst({
			where: { OR: [{ email }, { pendingEmail: email }] },
		});

		if (!user || user.status !== UserStatus.ACTIVE) {
			throw new BadRequestException("Invalid verification request.");
		}

		const isPendingEmailChange = user.pendingEmail === email;

		if (user.email === email && user.emailVerifiedAt && !isPendingEmailChange) {
			throw new ConflictException("Email is already verified.");
		}

		const verification = await this.prisma.emailVerification.findFirst({
			where: { userId: user.id, consumedAt: null },
			orderBy: { createdAt: "desc" },
		});

		if (!verification || verification.expiresAt.getTime() < Date.now()) {
			throw new BadRequestException(
				"Verification code is invalid or has expired.",
			);
		}

		if (verification.attempts >= this.maxVerificationAttempts) {
			await this.prisma.emailVerification.update({
				where: { id: verification.id },
				data: { consumedAt: new Date() },
			});
			throw new BadRequestException(
				"Too many attempts. Please request a new verification code.",
			);
		}

		const codeMatches = await compare(
			verifyEmailDto.code,
			verification.codeHash,
		);

		if (!codeMatches) {
			await this.prisma.emailVerification.update({
				where: { id: verification.id },
				data: { attempts: { increment: 1 } },
			});
			await this.writeLoginAudit({
				emailOrMobile: email,
				result: AuthAuditResult.FAILURE,
				context,
				userId: user.id,
				action: AuthAuditAction.EMAIL_VERIFICATION,
			});
			throw new BadRequestException("Verification code is incorrect.");
		}

		const verifiedUser = await this.prisma.$transaction(async (tx) => {
			await tx.emailVerification.update({
				where: { id: verification.id },
				data: { consumedAt: new Date() },
			});
			return tx.user.update({
				where: { id: user.id },
				data: isPendingEmailChange
					? {
							email,
							pendingEmail: null,
							emailVerifiedAt: new Date(),
						}
					: { emailVerifiedAt: new Date() },
			});
		});

		await this.writeLoginAudit({
			emailOrMobile: email,
			result: AuthAuditResult.SUCCESS,
			context,
			userId: user.id,
			action: AuthAuditAction.EMAIL_VERIFICATION,
		});

		return this.createSessionAndTokens(verifiedUser, context);
	}

	async resendVerification(
		resendDto: ResendVerificationDto,
	): Promise<{ requiresEmailVerification: boolean }> {
		const email = resendDto.email.toLowerCase();
		const user = await this.prisma.user.findFirst({
			where: { OR: [{ email }, { pendingEmail: email }] },
		});

		// Do not reveal whether the account exists.
		if (
			user &&
			user.status === UserStatus.ACTIVE &&
			(!user.emailVerifiedAt || user.pendingEmail === email)
		) {
			await this.issueVerificationCode(user, email);
		}

		return { requiresEmailVerification: true };
	}

	async login(
		loginDto: LoginDto,
		context: RequestContext,
	): Promise<LoginResult> {
		const emailOrMobile = loginDto.emailOrMobile.toLowerCase();
		const user = await this.prisma.user.findFirst({
			where: {
				OR: [{ email: emailOrMobile }, { phoneNumber: loginDto.emailOrMobile }],
			},
		});

		if (!user || user.status !== UserStatus.ACTIVE || !user.passwordHash) {
			await this.writeLoginAudit({
				emailOrMobile: loginDto.emailOrMobile,
				result: AuthAuditResult.FAILURE,
				context,
				userId: user?.id,
			});
			throw new UnauthorizedException("Invalid login credentials.");
		}

		const passwordMatches = await compare(loginDto.password, user.passwordHash);

		if (!passwordMatches) {
			await this.writeLoginAudit({
				emailOrMobile: loginDto.emailOrMobile,
				result: AuthAuditResult.FAILURE,
				context,
				userId: user.id,
			});
			throw new UnauthorizedException("Invalid login credentials.");
		}

		if (!user.emailVerifiedAt) {
			await this.issueVerificationCode(user);
			await this.writeLoginAudit({
				emailOrMobile: loginDto.emailOrMobile,
				result: AuthAuditResult.FAILURE,
				context,
				userId: user.id,
			});
			throw new UnauthorizedException(
				"Please verify your email. We sent you a new verification code.",
			);
		}

		await this.writeLoginAudit({
			emailOrMobile: loginDto.emailOrMobile,
			result: AuthAuditResult.SUCCESS,
			context,
			userId: user.id,
		});

		return this.createSessionAndTokens(user, context);
	}

	async loginWithGoogle(
		googleUser: GoogleUser,
		context: RequestContext,
	): Promise<LoginResult> {
		const email = googleUser.email.toLowerCase();

		let user = await this.prisma.user.findUnique({
			where: { googleId: googleUser.googleId },
		});

		if (!user) {
			const existing = await this.prisma.user.findUnique({ where: { email } });

			if (existing) {
				user = await this.prisma.user.update({
					where: { id: existing.id },
					data: {
						googleId: googleUser.googleId,
						fullName: googleUser.fullName,
						avatarUrl: googleUser.avatarUrl,
						emailVerifiedAt: existing.emailVerifiedAt ?? new Date(),
					},
				});
			} else {
				user = await this.prisma.user.create({
					data: {
						email,
						fullName: googleUser.fullName,
						googleId: googleUser.googleId,
						avatarUrl: googleUser.avatarUrl,
						emailVerifiedAt: new Date(),
						status: UserStatus.ACTIVE,
					},
				});
			}
		}

		if (user.status !== UserStatus.ACTIVE) {
			throw new UnauthorizedException("This account is disabled.");
		}

		await this.writeLoginAudit({
			emailOrMobile: email,
			result: AuthAuditResult.SUCCESS,
			context,
			userId: user.id,
			action: AuthAuditAction.LOGIN,
		});

		return this.createSessionAndTokens(user, context);
	}

	// ─── Forgot Password ────────────────────────────────────────────────────────

	async forgotPassword(
		forgotPasswordDto: ForgotPasswordDto,
		context: RequestContext,
	): Promise<void> {
		const email = forgotPasswordDto.email.toLowerCase();
		const user = await this.prisma.user.findUnique({ where: { email } });

		// Always succeed to avoid user enumeration.
		if (user && user.status === UserStatus.ACTIVE) {
			await this.issuePasswordResetCode(user);
			await this.writeLoginAudit({
				emailOrMobile: email,
				result: AuthAuditResult.SUCCESS,
				context,
				userId: user.id,
				action: AuthAuditAction.PASSWORD_RESET,
			});
		}
	}

	async resetPassword(
		resetPasswordDto: ResetPasswordDto,
		context: RequestContext,
	): Promise<void> {
		const email = resetPasswordDto.email.toLowerCase();
		const user = await this.prisma.user.findUnique({ where: { email } });

		if (!user || user.status !== UserStatus.ACTIVE) {
			throw new BadRequestException("Invalid password reset request.");
		}

		const resetRecord = await this.prisma.passwordReset.findFirst({
			where: { userId: user.id, consumedAt: null },
			orderBy: { createdAt: "desc" },
		});

		if (!resetRecord || resetRecord.expiresAt.getTime() < Date.now()) {
			throw new BadRequestException("Reset code is invalid or has expired.");
		}

		if (resetRecord.attempts >= this.maxResetAttempts) {
			await this.prisma.passwordReset.update({
				where: { id: resetRecord.id },
				data: { consumedAt: new Date() },
			});
			throw new BadRequestException(
				"Too many attempts. Please request a new reset code.",
			);
		}

		const codeMatches = await compare(
			resetPasswordDto.code,
			resetRecord.codeHash,
		);

		if (!codeMatches) {
			await this.prisma.passwordReset.update({
				where: { id: resetRecord.id },
				data: { attempts: { increment: 1 } },
			});
			await this.writeLoginAudit({
				emailOrMobile: email,
				result: AuthAuditResult.FAILURE,
				context,
				userId: user.id,
				action: AuthAuditAction.PASSWORD_RESET,
			});
			throw new BadRequestException("Reset code is incorrect.");
		}

		const newPasswordHash = await hash(resetPasswordDto.newPassword, 12);

		await this.prisma.$transaction([
			this.prisma.passwordReset.update({
				where: { id: resetRecord.id },
				data: { consumedAt: new Date() },
			}),
			this.prisma.user.update({
				where: { id: user.id },
				data: { passwordHash: newPasswordHash },
			}),
			// Revoke all active sessions so old tokens can no longer be used.
			this.prisma.authSession.updateMany({
				where: { userId: user.id, revokedAt: null },
				data: { revokedAt: new Date() },
			}),
		]);

		await this.writeLoginAudit({
			emailOrMobile: email,
			result: AuthAuditResult.SUCCESS,
			context,
			userId: user.id,
			action: AuthAuditAction.PASSWORD_RESET,
		});
	}

	// ─── Private helpers ────────────────────────────────────────────────────────

	private async issueVerificationCode(
		user: {
			id: string;
			email: string;
			fullName: string;
		},
		targetEmail = user.email,
	): Promise<void> {
		const mailDevMode =
			this.configService.get<string>("MAIL_DEV_MODE", "false") === "true";
		const configuredDevCode = this.configService.get<string>(
			"DEV_VERIFICATION_CODE",
			"678901",
		);

		if (mailDevMode && !/^\d{6}$/.test(configuredDevCode)) {
			throw new Error(
				"DEV_VERIFICATION_CODE must contain exactly six digits when MAIL_DEV_MODE is enabled.",
			);
		}

		const code = mailDevMode
			? configuredDevCode
			: randomInt(0, 1_000_000).toString().padStart(6, "0");
		const codeHash = await hash(code, 10);
		const expiresAt = new Date(
			Date.now() + this.verificationCodeExpiresInMinutes * 60 * 1000,
		);

		await this.prisma.$transaction([
			this.prisma.emailVerification.updateMany({
				where: { userId: user.id, consumedAt: null },
				data: { consumedAt: new Date() },
			}),
			this.prisma.emailVerification.create({
				data: {
					userId: user.id,
					codeHash,
					expiresAt,
				},
			}),
		]);

		await this.mailService.sendVerificationCode({
			to: targetEmail,
			fullName: user.fullName,
			code,
			expiresInMinutes: this.verificationCodeExpiresInMinutes,
		});
	}

	private async issuePasswordResetCode(user: {
		id: string;
		email: string;
		fullName: string;
	}): Promise<void> {
		const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
		const codeHash = await hash(code, 10);
		const expiresAt = new Date(
			Date.now() + this.passwordResetCodeExpiresInMinutes * 60 * 1000,
		);

		await this.prisma.$transaction([
			// Invalidate any existing pending reset codes.
			this.prisma.passwordReset.updateMany({
				where: { userId: user.id, consumedAt: null },
				data: { consumedAt: new Date() },
			}),
			this.prisma.passwordReset.create({
				data: {
					userId: user.id,
					codeHash,
					expiresAt,
				},
			}),
		]);

		await this.mailService.sendPasswordResetCode({
			to: user.email,
			fullName: user.fullName,
			code,
			expiresInMinutes: this.passwordResetCodeExpiresInMinutes,
		});
	}

	private async createSessionAndTokens(
		user: {
			id: string;
			email: string;
			phoneNumber: string | null;
			fullName: string;
		},
		context: RequestContext,
	): Promise<LoginResult> {
		const refreshToken = randomBytes(64).toString("base64url");
		const refreshTokenHash = await hash(refreshToken, 12);
		const refreshTokenExpiresAt = this.getRefreshTokenExpiresAt();

		const session = await this.prisma.authSession.create({
			data: {
				userId: user.id,
				refreshTokenHash,
				expiresAt: refreshTokenExpiresAt,
				ipAddress: context.ipAddress,
				userAgent: context.userAgent,
			},
		});

		const accessToken = await this.createAccessToken(user, session.id);

		return {
			user: {
				id: user.id,
				email: user.email,
				phoneNumber: user.phoneNumber,
				fullName: user.fullName,
			},
			accessToken,
			refreshToken,
			accessTokenExpiresInSeconds: this.accessTokenExpiresInSeconds,
			refreshTokenExpiresAt,
		};
	}

	async refreshSession(
		refreshToken: string | undefined,
		context: RequestContext,
	): Promise<LoginResult> {
		const session = await this.findSessionByRefreshToken(refreshToken);

		if (!session) {
			await this.writeLoginAudit({
				emailOrMobile: "unknown",
				result: AuthAuditResult.FAILURE,
				context,
				action: AuthAuditAction.REFRESH_TOKEN,
			});
			throw new UnauthorizedException("Session expired. Please log in again.");
		}

		if (session.user.status !== UserStatus.ACTIVE) {
			await this.prisma.authSession.update({
				where: { id: session.id },
				data: { revokedAt: new Date() },
			});
			await this.writeLoginAudit({
				emailOrMobile: session.user.email,
				result: AuthAuditResult.FAILURE,
				context,
				userId: session.userId,
				action: AuthAuditAction.REFRESH_TOKEN,
			});
			throw new UnauthorizedException("Session expired. Please log in again.");
		}

		const nextRefreshToken = randomBytes(64).toString("base64url");
		const refreshTokenHash = await hash(nextRefreshToken, 12);
		const refreshTokenExpiresAt = this.getRefreshTokenExpiresAt();

		await this.prisma.authSession.update({
			where: { id: session.id },
			data: {
				refreshTokenHash,
				expiresAt: refreshTokenExpiresAt,
				ipAddress: context.ipAddress,
				userAgent: context.userAgent,
			},
		});

		await this.writeLoginAudit({
			emailOrMobile: session.user.email,
			result: AuthAuditResult.SUCCESS,
			context,
			userId: session.userId,
			action: AuthAuditAction.REFRESH_TOKEN,
		});

		return {
			user: {
				id: session.user.id,
				email: session.user.email,
				phoneNumber: session.user.phoneNumber,
				fullName: session.user.fullName,
			},
			accessToken: await this.createAccessToken(session.user, session.id),
			refreshToken: nextRefreshToken,
			accessTokenExpiresInSeconds: this.accessTokenExpiresInSeconds,
			refreshTokenExpiresAt,
		};
	}

	async logout(
		accessToken: string | undefined,
		refreshToken?: string,
	): Promise<void> {
		if (!accessToken && !refreshToken) {
			return;
		}

		const sessionId = await this.getSessionIdFromAccessToken(accessToken);
		if (sessionId) {
			await this.prisma.authSession.updateMany({
				where: { id: sessionId, revokedAt: null },
				data: { revokedAt: new Date() },
			});
			return;
		}

		const session = await this.findSessionByRefreshToken(refreshToken);
		if (session) {
			await this.prisma.authSession.updateMany({
				where: { id: session.id, revokedAt: null },
				data: { revokedAt: new Date() },
			});
		}
	}

	async getCurrentUser(accessToken: string | undefined): Promise<CurrentUser> {
		if (!accessToken) {
			throw new UnauthorizedException("Not authenticated.");
		}

		let payload: AccessTokenPayload;
		try {
			payload = await this.jwtService.verifyAsync(accessToken);
		} catch {
			throw new UnauthorizedException("Session expired. Please log in again.");
		}

		if (!payload.sub || !payload.sessionId || payload.type !== "access") {
			throw new UnauthorizedException("Invalid session.");
		}

		const session = await this.prisma.authSession.findFirst({
			where: {
				id: payload.sessionId,
				userId: payload.sub,
				revokedAt: null,
				expiresAt: { gt: new Date() },
			},
			include: { user: true },
		});

		if (!session || session.user.status !== UserStatus.ACTIVE) {
			throw new UnauthorizedException("Invalid session.");
		}

		return {
			id: session.user.id,
			email: session.user.email,
			phoneNumber: session.user.phoneNumber,
			fullName: session.user.fullName,
			avatarUrl: session.user.avatarUrl,
			pendingEmail: session.user.pendingEmail,
			gender: session.user.gender,
			emailVerified: Boolean(session.user.emailVerifiedAt),
			createdAt: session.user.createdAt,
		};
	}

	async updateCurrentUser(
		accessToken: string | undefined,
		updateProfileDto: UpdateProfileDto,
		context: RequestContext,
	): Promise<UpdateProfileResult> {
		const currentUser = await this.getCurrentUser(accessToken);
		const requestedEmail = updateProfileDto.email?.toLowerCase();
		const requestedPhone = updateProfileDto.phoneNumber || null;
		const emailChanged = Boolean(
			requestedEmail &&
				requestedEmail !== currentUser.email &&
				requestedEmail !== currentUser.pendingEmail,
		);

		if (emailChanged && requestedEmail) {
			const existingEmail = await this.prisma.user.findFirst({
				where: {
					id: { not: currentUser.id },
					OR: [{ email: requestedEmail }, { pendingEmail: requestedEmail }],
				},
				select: { id: true },
			});

			if (existingEmail) {
				throw new ConflictException("Email is already registered.");
			}
		}

		if (requestedPhone && requestedPhone !== currentUser.phoneNumber) {
			const existingPhone = await this.prisma.user.findFirst({
				where: {
					id: { not: currentUser.id },
					phoneNumber: requestedPhone,
				},
				select: { id: true },
			});

			if (existingPhone) {
				throw new ConflictException("Phone number is already registered.");
			}
		}

		const updatedUser = await this.prisma.user.update({
			where: { id: currentUser.id },
			data: {
				fullName: updateProfileDto.fullName,
				phoneNumber:
					updateProfileDto.phoneNumber === undefined
						? undefined
						: requestedPhone,
				gender:
					updateProfileDto.gender === undefined
						? undefined
						: updateProfileDto.gender,
				pendingEmail:
					requestedEmail === undefined
						? undefined
						: requestedEmail === currentUser.email
							? null
							: requestedEmail,
			},
		});

		if (emailChanged && requestedEmail) {
			await this.issueVerificationCode(updatedUser, requestedEmail);
		}

		await this.writeLoginAudit({
			emailOrMobile: currentUser.email,
			result: AuthAuditResult.SUCCESS,
			context,
			userId: currentUser.id,
			action: AuthAuditAction.PROFILE_UPDATE,
		});

		return {
			user: {
				id: updatedUser.id,
				email: updatedUser.email,
				phoneNumber: updatedUser.phoneNumber,
				fullName: updatedUser.fullName,
				avatarUrl: updatedUser.avatarUrl,
				pendingEmail: updatedUser.pendingEmail,
				gender: updatedUser.gender,
				emailVerified: Boolean(updatedUser.emailVerifiedAt),
				createdAt: updatedUser.createdAt,
			},
			requiresEmailVerification: Boolean(updatedUser.pendingEmail),
			verificationEmail: updatedUser.pendingEmail,
		};
	}

	async updateCurrentUserAvatar(
		accessToken: string | undefined,
		context: RequestContext,
	): Promise<CurrentUser> {
		const currentUser = await this.getCurrentUser(accessToken);
		const updatedUser = await this.prisma.user.update({
			where: { id: currentUser.id },
			data: { avatarUrl: createDefaultAvatarUrl() },
		});

		await this.writeLoginAudit({
			emailOrMobile: currentUser.email,
			result: AuthAuditResult.SUCCESS,
			context,
			userId: currentUser.id,
			action: AuthAuditAction.PROFILE_UPDATE,
		});

		return {
			id: updatedUser.id,
			email: updatedUser.email,
			phoneNumber: updatedUser.phoneNumber,
			fullName: updatedUser.fullName,
			avatarUrl: updatedUser.avatarUrl,
			pendingEmail: updatedUser.pendingEmail,
			gender: updatedUser.gender,
			emailVerified: Boolean(updatedUser.emailVerifiedAt),
			createdAt: updatedUser.createdAt,
		};
	}

	private createAccessToken(
		user: { id: string; email: string },
		sessionId: string,
	) {
		return this.jwtService.signAsync({
			sub: user.id,
			email: user.email,
			sessionId,
			type: "access",
		});
	}

	private async getSessionIdFromAccessToken(accessToken: string | undefined) {
		if (!accessToken) {
			return undefined;
		}

		try {
			const payload =
				await this.jwtService.verifyAsync<AccessTokenPayload>(accessToken);
			return payload.type === "access" ? payload.sessionId : undefined;
		} catch {
			return undefined;
		}
	}

	private async findSessionByRefreshToken(refreshToken: string | undefined) {
		if (!refreshToken) {
			return null;
		}

		const sessions = await this.prisma.authSession.findMany({
			where: {
				revokedAt: null,
				expiresAt: { gt: new Date() },
			},
			include: { user: true },
		});

		for (const session of sessions) {
			if (await compare(refreshToken, session.refreshTokenHash)) {
				return session;
			}
		}

		return null;
	}

	private getRefreshTokenExpiresAt() {
		const days = Number(
			this.configService.get<string>("JWT_REFRESH_EXPIRES_IN_DAYS", "30"),
		);
		const expiresAt = new Date();
		expiresAt.setDate(expiresAt.getDate() + days);
		return expiresAt;
	}

	private async writeLoginAudit({
		emailOrMobile,
		result,
		context,
		userId,
		action = AuthAuditAction.LOGIN,
	}: {
		emailOrMobile: string;
		result: AuthAuditResult;
		context: RequestContext;
		userId?: string;
		action?: AuthAuditAction;
	}) {
		await this.prisma.authAuditEvent.create({
			data: {
				action,
				result,
				emailOrMobile,
				ipAddress: context.ipAddress,
				userAgent: context.userAgent,
				userId,
			},
		});
	}
}
