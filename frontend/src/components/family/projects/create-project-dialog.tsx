"use client";

import { CheckCircle2Icon, PlusIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { z } from "zod";
import { CommonFormField } from "@/components/common/form/common-form-field";
import type { FamilyDetail } from "@/components/family/dashboard/types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { FieldGroup } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { useZodFormSubmit } from "@/hooks/use-zod-form-submit";
import { createTranslator } from "@/i18n/translate";
import type { ProjectCategory } from "./types";

const t = createTranslator("FamilyProjects");
const tCommon = createTranslator("Common");

// ─── Local types ──────────────────────────────────────────────────────────────

type ContributionStrategy =
  | "equal_shares"
  | "pledges"
  | "monthly"
  | "as_available"
  | "current_balance";

type ProjectFormValues = {
  name: string;
  category: ProjectCategory;
  targetAmount: string;
  startDate: string;
  targetDate: string;
  ownerMemberId: string;
  contributionStrategy: ContributionStrategy;
  expectedContributionAmount: string;
  participantNotes: string;
  description: string;
};

/**
 * Richer project shape needed to pre-fill the edit form.
 * Callers should pass the record returned by the project detail API.
 */
export type ProjectForEdit = {
  id: string;
  name: string;
  category?: ProjectCategory | string | null;
  targetAmountMinorUnits?: number | string | null;
  startDate?: string | null;
  targetDate?: string | null;
  ownerMemberId?: string | null;
  contributionStrategy?: string | null;
  expectedContributionMinorUnits?: number | string | null;
  participantNotes?: string | null;
  description?: string | null;
};

// ─── Static options ───────────────────────────────────────────────────────────

const projectCategoryValues: ProjectCategory[] = [
  "house",
  "vehicle",
  "education",
  "business",
  "event",
  "other",
];

const contributionStrategyValues: ContributionStrategy[] = [
  "equal_shares",
  "pledges",
  "monthly",
  "as_available",
  "current_balance",
];

// ─── Public wrappers ──────────────────────────────────────────────────────────

/**
 * Trigger-based dialog for creating a new project.
 * Drop-in replacement for the original `CreateProjectDialog`.
 */
export function CreateProjectDialog({
  currency,
  family,
  onProjectCreated,
}: {
  currency: string;
  family: FamilyDetail;
  onProjectCreated: () => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <PlusIcon aria-hidden="true" data-icon="inline-start" />
          {t((m) => m.FamilyProjects.newProject)}
        </Button>
      </DialogTrigger>
      <ProjectFormDialogContent
        mode="create"
        onOpenChange={setOpen}
        currency={currency}
        family={family}
        onSuccess={onProjectCreated}
      />
    </Dialog>
  );
}

/**
 * Controlled dialog for editing an existing project.
 * The caller owns `open` / `onOpenChange` — no built-in trigger button.
 */
export function EditProjectDialog({
  open,
  onOpenChange,
  currency,
  family,
  project,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currency: string;
  family: FamilyDetail;
  project: ProjectForEdit;
  onSuccess: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <ProjectFormDialogContent
        mode="edit"
        onOpenChange={onOpenChange}
        currency={currency}
        family={family}
        project={project}
        onSuccess={onSuccess}
      />
    </Dialog>
  );
}

// ─── Shared dialog content ────────────────────────────────────────────────────

function ProjectFormDialogContent({
  mode,
  onOpenChange,
  currency,
  family,
  project,
  onSuccess,
}: {
  mode: "create" | "edit";
  onOpenChange: (open: boolean) => void;
  currency: string;
  family: FamilyDetail;
  project?: ProjectForEdit;
  onSuccess: () => void;
}) {
  const isEdit = mode === "edit";

  return (
    <DialogContent className="max-h-[calc(100dvh-1rem)] max-w-[calc(100%-1rem)] gap-4 overflow-y-auto p-4 sm:max-h-[calc(100dvh-2rem)] sm:max-w-xl sm:gap-6 sm:p-6 md:max-w-2xl">
      <DialogHeader>
        <DialogTitle>
          {isEdit
            ? t((m) => m.FamilyProjects.editProject)
            : t((m) => m.FamilyProjects.createProjectTitle)}
        </DialogTitle>
        <DialogDescription className=" hidden md:block">
          {isEdit
            ? t((m) => m.FamilyProjects.editProjectDesc)
            : t((m) => m.FamilyProjects.createProjectDesc)}
        </DialogDescription>
      </DialogHeader>
      <ProjectForm
        mode={mode}
        currency={currency}
        family={family}
        project={project}
        onSuccess={() => {
          onOpenChange(false);
          onSuccess();
        }}
      />
    </DialogContent>
  );
}

// ─── Shared form ──────────────────────────────────────────────────────────────

function ProjectForm({
  mode,
  currency,
  family,
  project,
  onSuccess,
}: {
  mode: "create" | "edit";
  currency: string;
  family: FamilyDetail;
  project?: ProjectForEdit;
  onSuccess: () => void;
}) {
  const isEdit = mode === "edit";

  const schema = useMemo(() => createProjectSchema(currency), [currency]);

  const memberOptions = useMemo(
    () => [
      { value: "unassigned", label: t((m) => m.FamilyProjects.assignLater) },
      ...family.members.map((member) => ({
        value: member.id,
        label: member.fullName,
      })),
    ],
    [family.members],
  );

  const categoryOptions = useMemo(
    () =>
      projectCategoryValues.map((value) => ({
        value,
        label: t(`categories.${value}`),
      })),
    [],
  );

  const strategyOptions = useMemo(
    () =>
      contributionStrategyValues.map((value) => ({
        value,
        label: t(`strategies.${value}`),
      })),
    [],
  );

  const defaultProjectDates = useMemo(() => getDefaultProjectDates(), []);

  const { form, onSubmit, error, success, isPending } =
    useZodFormSubmit<ProjectFormValues>({
      schema,
      formOptions: {
        defaultValues: {
          name: "",
          category: "house",
          targetAmount: "",
          startDate: defaultProjectDates.startDate,
          targetDate: defaultProjectDates.targetDate,
          ownerMemberId: "unassigned",
          contributionStrategy: "equal_shares",
          expectedContributionAmount: "",
          participantNotes: "",
          description: "",
        },
      },
      request: isEdit
        ? {
            method: "patch",
            url: `/families/${encodeURIComponent(family.id)}/projects/${project?.id}`,
          }
        : {
            method: "post",
            url: `/families/${encodeURIComponent(family.id)}/projects`,
            apiRequest: () => ({ idempotencyKey: crypto.randomUUID() }),
          },
      transform: (values) => ({
        name: values.name.trim(),
        category: values.category,
        targetAmountMinorUnits: parseMoneyToMinorUnits(
          values.targetAmount,
          currency,
        ),
        currency,
        startDate: values.startDate || null,
        targetDate: values.targetDate,
        ownerMemberId:
          values.ownerMemberId === "unassigned" ? null : values.ownerMemberId,
        contributionStrategy: values.contributionStrategy,
        expectedContributionMinorUnits:
          values.contributionStrategy === "current_balance"
            ? null
            : parseMoneyToMinorUnits(
                values.expectedContributionAmount,
                currency,
              ),
        participantNotes: values.participantNotes.trim() || null,
        description: values.description.trim() || null,
      }),
      onSuccessMessage: isEdit
        ? t((m) => m.FamilyProjects.projectUpdated)
        : t((m) => m.FamilyProjects.projectSaved),
      onSuccess: () => {
        if (!isEdit) form.reset();
        onSuccess();
      },
      toastOnError: true,
      toastOnSuccess: true,
    });
  const contributionStrategy = form.watch("contributionStrategy");

  // Pre-fill the form whenever the project record changes (edit mode only)
  useEffect(() => {
    if (!isEdit || !project) return;
    form.reset({
      name: project.name ?? "",
      category: isProjectCategory(project.category)
        ? project.category
        : "other",
      targetAmount: minorUnitsToDisplayString(
        project.targetAmountMinorUnits,
        currency,
      ),
      startDate: project.startDate ?? "",
      targetDate: project.targetDate ?? "",
      ownerMemberId: project.ownerMemberId ?? "unassigned",
      contributionStrategy: isContributionStrategy(project.contributionStrategy)
        ? project.contributionStrategy
        : "equal_shares",
      expectedContributionAmount: minorUnitsToDisplayString(
        project.expectedContributionMinorUnits,
        currency,
      ),
      participantNotes: project.participantNotes ?? "",
      description: project.description ?? "",
    });
  }, [isEdit, project, form, currency]);

  return (
    <form
      className="flex min-w-0 flex-col gap-4 sm:gap-6"
      onSubmit={form.handleSubmit(onSubmit)}
    >
      {error ? (
        <Alert variant="destructive">
          <AlertTitle>{t((m) => m.FamilyProjects.saveProjectError)}</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {success ? (
        <Alert>
          <CheckCircle2Icon aria-hidden="true" />
          <AlertDescription>{success}</AlertDescription>
        </Alert>
      ) : null}

      <FieldGroup className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-6">
        <CommonFormField
          control={form.control}
          name="name"
          label={t((m) => m.FamilyProjects.projectName)}
          placeholder={t((m) => m.FamilyProjects.projectNamePlaceholder)}
          required
        />
        <CommonFormField
          control={form.control}
          name="category"
          label={t((m) => m.FamilyProjects.projectType)}
          fieldType="select"
          selectOptions={categoryOptions}
          required
        />
        <CommonFormField
          control={form.control}
          name="contributionStrategy"
          label={t((m) => m.FamilyProjects.contributionApproach)}
          fieldType="select"
          selectOptions={strategyOptions}
          required
        />
        <CommonFormField
          control={form.control}
          name="targetAmount"
          label={t((m) => m.FamilyProjects.targetAmountLabel, { currency })}
          placeholder={
            getCurrencyFractionDigits(currency) === 0 ? "5000000" : "50000.00"
          }
          required
          fieldType="money"
        />
        {contributionStrategy !== "current_balance" ? (
          <CommonFormField
            control={form.control}
            name="expectedContributionAmount"
            label={t((m) => m.FamilyProjects.expectedContributionLabel, {
              currency,
            })}
            placeholder={
              getCurrencyFractionDigits(currency) === 0 ? "10000" : "100.00"
            }
            description={t((m) => m.FamilyProjects.expectedContributionDesc)}
            inputProps={{
              inputMode: "decimal",
              autoComplete: "off",
            }}
          />
        ) : null}
        <div className="grid min-w-0 grid-cols-1 gap-4 sm:col-span-2 sm:grid-cols-2">
          <CommonFormField
            control={form.control}
            name="startDate"
            label={t((m) => m.FamilyProjects.startDate)}
            fieldType="date"
          />
          <CommonFormField
            control={form.control}
            name="targetDate"
            label={t((m) => m.FamilyProjects.targetDate)}
            fieldType="date"
            required
          />
        </div>
        <CommonFormField
          control={form.control}
          name="ownerMemberId"
          label={t((m) => m.FamilyProjects.responsibleMember)}
          fieldType="select"
          selectOptions={memberOptions}
        />
        <CommonFormField
          control={form.control}
          name="participantNotes"
          label={t((m) => m.FamilyProjects.participantNotesLabel)}
          fieldType="textarea"
          placeholder={t((m) => m.FamilyProjects.participantNotesPlaceholder)}
          textareaProps={{ rows: 3 }}
          fieldClassName="sm:col-span-2"
        />
        <CommonFormField
          control={form.control}
          name="description"
          label={t((m) => m.FamilyProjects.descriptionLabel)}
          fieldType="textarea"
          placeholder={t((m) => m.FamilyProjects.descriptionPlaceholder)}
          textareaProps={{ rows: 4 }}
          fieldClassName="sm:col-span-2"
        />
      </FieldGroup>

      <DialogFooter className="sticky bottom-0 -mx-4 -mb-4 border-t bg-popover/95 px-4 py-3 backdrop-blur sm:static sm:mx-0 sm:mb-0 sm:border-0 sm:bg-transparent sm:p-0">
        <DialogClose asChild>
          <Button type="button" variant="outline" className="w-full sm:w-auto">
            {tCommon((m) => m.Common.cancel)}
          </Button>
        </DialogClose>
        <Button type="submit" disabled={isPending} className="w-full sm:w-auto">
          {isPending ? (
            <>
              <Spinner data-icon="inline-start" />
              {tCommon((m) => m.Common.saving)}
            </>
          ) : isEdit ? (
            tCommon((m) => m.Common.save)
          ) : (
            t((m) => m.FamilyProjects.saveProject)
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}

// ─── Schema ───────────────────────────────────────────────────────────────────

function createProjectSchema(currency: string) {
  return z.object({
    name: z.string().trim().min(2, "Project name is required."),
    category: z.enum([
      "house",
      "vehicle",
      "education",
      "business",
      "event",
      "other",
    ]),
    targetAmount: z
      .string()
      .trim()
      .min(1, "Target amount is required.")
      .refine((value) => parseMoneyToMinorUnits(value, currency) !== null, {
        message: `Enter a valid ${currency} amount.`,
      }),
    startDate: z.string().optional().default(""),
    targetDate: z.string().min(1, "Target date is required."),
    ownerMemberId: z.string().min(1).default("unassigned"),
    contributionStrategy: z.enum([
      "equal_shares",
      "pledges",
      "monthly",
      "as_available",
      "current_balance",
    ]),
    expectedContributionAmount: z
      .string()
      .trim()
      .optional()
      .default("")
      .refine(
        (value) => !value || parseMoneyToMinorUnits(value, currency) !== null,
        {
          message: `Enter a valid ${currency} contribution amount.`,
        },
      ),
    participantNotes: z.string().trim().max(1000).optional().default(""),
    description: z.string().trim().max(1000).optional().default(""),
  });
}

// ─── Money helpers ────────────────────────────────────────────────────────────

function parseMoneyToMinorUnits(value: string, currency: string) {
  const normalized = value.trim().replaceAll(",", "");

  if (!normalized) {
    return null;
  }

  if (!/^\d+(\.\d+)?$/.test(normalized)) {
    return null;
  }

  const fractionDigits = getCurrencyFractionDigits(currency);
  const [major, minor = ""] = normalized.split(".");

  if (minor.length > fractionDigits) {
    return null;
  }

  const paddedMinor = minor.padEnd(fractionDigits, "0");
  const combined = `${major}${paddedMinor}`.replace(/^0+(?=\d)/, "");

  return combined || "0";
}

function getCurrencyFractionDigits(currency: string) {
  try {
    const maximumFractionDigits = new Intl.NumberFormat("en", {
      currency,
      style: "currency",
    }).resolvedOptions().maximumFractionDigits;

    return typeof maximumFractionDigits === "number"
      ? maximumFractionDigits
      : 2;
  } catch {
    return 2;
  }
}

/**
 * Convert a stored minor-unit integer back to a display string for the form
 * input (e.g. 5000000 RWF → "5000000", 5000 USD cents → "50.00").
 */
function minorUnitsToDisplayString(
  value: number | string | null | undefined,
  currency: string,
): string {
  if (value == null || value === "") return "";
  const num = Number(value);
  if (!Number.isFinite(num)) return "";
  const fractionDigits = getCurrencyFractionDigits(currency);
  if (fractionDigits === 0) return String(num);
  const divisor = 10 ** fractionDigits;
  const major = Math.floor(num / divisor);
  const minor = String(num % divisor).padStart(fractionDigits, "0");
  return `${major}.${minor}`;
}

// ─── Enum guards ──────────────────────────────────────────────────────────────

function isProjectCategory(value: unknown): value is ProjectCategory {
  return [
    "house",
    "vehicle",
    "education",
    "business",
    "event",
    "other",
  ].includes(value as string);
}

function isContributionStrategy(value: unknown): value is ContributionStrategy {
  return [
    "equal_shares",
    "pledges",
    "monthly",
    "as_available",
    "current_balance",
  ].includes(value as string);
}

// ─── Date helpers ─────────────────────────────────────────────────────────────

function getDefaultProjectDates() {
  const today = new Date();

  return {
    startDate: formatDateInputValue(addCalendarMonths(today, 1)),
    targetDate: formatDateInputValue(addCalendarMonths(today, 12)),
  };
}

function addCalendarMonths(date: Date, monthOffset: number) {
  const target = new Date(date);
  const dayOfMonth = target.getDate();

  target.setDate(1);
  target.setMonth(target.getMonth() + monthOffset);

  const lastDayOfTargetMonth = new Date(
    target.getFullYear(),
    target.getMonth() + 1,
    0,
  ).getDate();

  target.setDate(Math.min(dayOfMonth, lastDayOfTargetMonth));

  return target;
}

function formatDateInputValue(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}
