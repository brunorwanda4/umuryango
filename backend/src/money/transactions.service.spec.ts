import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  CategoryStatus,
  FamilyAuditAction,
  FamilyAuthority,
  FamilyCapability,
  FamilyProjectContributionStrategy,
  IncomePaymentStatus,
  IncomeRecurrence,
  TransactionScope,
  TransactionStatus,
  TransactionType,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TransactionsService } from './transactions.service';

const baseDate = new Date('2026-07-08T12:00:00.000Z');

const managerMembership = {
  id: 'member-1',
  familyId: 'family-1',
  userId: 'user-1',
  authority: FamilyAuthority.ADMIN,
  capabilities: [FamilyCapability.RECORD_INCOME],
};

const plainMembership = {
  ...managerMembership,
  capabilities: [],
};

function makeTransaction(overrides: Record<string, unknown> = {}) {
  return {
    id: 'tx-1',
    familyId: 'family-1',
    categoryId: 'category-rent',
    amountMinorUnits: 200000n,
    currency: 'RWF',
    type: TransactionType.INCOME,
    scope: TransactionScope.FAMILY,
    status: TransactionStatus.PENDING,
    incomeRecurrence: IncomeRecurrence.MONTHLY,
    paymentStatus: IncomePaymentStatus.PARTIAL,
    date: baseDate,
    description: 'July rent',
    paymentMethod: 'BANK_TRANSFER',
    idempotencyKey: 'idem-1',
    createdById: 'user-1',
    approvedById: null,
    approvedAt: null,
    reversedAt: null,
    notes: null,
    receivedFrom: 'Jean Tenant',
    receivedFromContactId: 'contact-1',
    receivedBy: 'Family Treasurer',
    expectedAmountMinorUnits: 300000n,
    dueDate: new Date('2026-07-05T00:00:00.000Z'),
    periodStart: new Date('2026-07-01T00:00:00.000Z'),
    periodEnd: new Date('2026-07-31T00:00:00.000Z'),
    propertyName: 'Kigali house',
    projectId: null,
    createdAt: baseDate,
    updatedAt: baseDate,
    ...overrides,
  };
}

describe('TransactionsService', () => {
  let service: TransactionsService;
  let prisma: any;

  beforeEach(async () => {
    prisma = {
      familyMember: { findFirst: jest.fn() },
      familyTransactionCategory: { findFirst: jest.fn() },
      familyTransaction: {
        aggregate: jest.fn(),
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      familyContact: { findFirst: jest.fn() },
      familyProject: { findFirst: jest.fn() },
      familyContributionPayment: { aggregate: jest.fn() },
      familyAuditEvent: { create: jest.fn() },
      $transaction: jest.fn((callback) => callback(prisma)),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        TransactionsService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();

    service = moduleRef.get(TransactionsService);
  });

  it('creates monthly rental income with server-computed partial payment status', async () => {
    const created = makeTransaction();
    prisma.familyMember.findFirst.mockResolvedValue(managerMembership);
    prisma.familyTransactionCategory.findFirst.mockResolvedValue({
      id: 'category-rent',
    });
    prisma.familyContact.findFirst.mockResolvedValue({
      id: 'contact-1',
      fullName: 'Jean Tenant',
    });
    prisma.familyTransaction.findUnique.mockResolvedValue(null);
    prisma.familyTransaction.create.mockResolvedValue(created);
    prisma.familyAuditEvent.create.mockResolvedValue({ id: 'audit-1' });

    const result = await service.create('user-1', 'family-1', {
      categoryId: 'category-rent',
      amountMinorUnits: '200000',
      currency: 'RWF',
      type: TransactionType.INCOME,
      date: '2026-07-08T12:00:00.000Z',
      description: 'July rent',
      paymentMethod: 'BANK_TRANSFER',
      idempotencyKey: 'idem-1',
      receivedFrom: 'Jean Tenant',
      receivedFromContactId: 'contact-1',
      receivedBy: 'Family Treasurer',
      incomeRecurrence: IncomeRecurrence.MONTHLY,
      expectedAmountMinorUnits: '300000',
      dueDate: '2026-07-05T00:00:00.000Z',
      periodStart: '2026-07-01T00:00:00.000Z',
      periodEnd: '2026-07-31T00:00:00.000Z',
      propertyName: 'Kigali house',
    });

    expect(result.amountMinorUnits).toBe('200000');
    expect(result.expectedAmountMinorUnits).toBe('300000');
    expect(result.paymentStatus).toBe(IncomePaymentStatus.PARTIAL);
    expect(prisma.familyTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          amountMinorUnits: 200000n,
          expectedAmountMinorUnits: 300000n,
          incomeRecurrence: IncomeRecurrence.MONTHLY,
          paymentStatus: IncomePaymentStatus.PARTIAL,
          dueDate: new Date('2026-07-05T00:00:00.000Z'),
          propertyName: 'Kigali house',
          receivedFromContactId: 'contact-1',
        }),
      }),
    );
    expect(prisma.familyAuditEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: FamilyAuditAction.TRANSACTION_CREATED,
          after: expect.objectContaining({
            expectedAmountMinorUnits: '300000',
            paymentStatus: IncomePaymentStatus.PARTIAL,
            receivedFromContactId: 'contact-1',
          }),
        }),
      }),
    );
  });

  it('records a partial payment against monthly income without changing the source schedule', async () => {
    const source = makeTransaction({
      id: 'source-rent-july',
      amountMinorUnits: 0n,
      expectedAmountMinorUnits: 350000n,
      paymentStatus: IncomePaymentStatus.UNPAID,
      dueDate: new Date('2026-07-20T00:00:00.000Z'),
      periodStart: new Date('2026-07-01T00:00:00.000Z'),
      periodEnd: new Date('2026-07-31T00:00:00.000Z'),
    });
    const created = makeTransaction({
      id: 'payment-rent-july-1',
      amountMinorUnits: 150000n,
      expectedAmountMinorUnits: 350000n,
      paymentStatus: IncomePaymentStatus.PARTIAL,
      date: new Date('2026-07-15T00:00:00.000Z'),
      dueDate: source.dueDate,
      periodStart: source.periodStart,
      periodEnd: source.periodEnd,
    });
    prisma.familyMember.findFirst.mockResolvedValue(managerMembership);
    prisma.familyTransaction.findFirst.mockResolvedValue(source);
    prisma.familyContact.findFirst.mockResolvedValue({
      id: 'contact-2',
      fullName: 'Aline Tenant',
    });
    prisma.familyTransaction.findUnique.mockResolvedValue(null);
    prisma.familyTransaction.create.mockResolvedValue(created);
    prisma.familyAuditEvent.create.mockResolvedValue({ id: 'audit-payment-1' });

    const result = await service.recordIncomePayment(
      'user-1',
      'family-1',
      'source-rent-july',
      {
        amountMinorUnits: '150000',
        date: '2026-07-15T00:00:00.000Z',
        paymentMethod: 'MOBILE_MONEY',
        receivedFromContactId: 'contact-2',
        receivedBy: 'Family Treasurer',
        notes: 'Tenant paid before due date.',
        idempotencyKey: 'rent-july-payment-1',
      },
    );

    expect(result.amountMinorUnits).toBe('150000');
    expect(result.expectedAmountMinorUnits).toBe('350000');
    expect(result.paymentStatus).toBe(IncomePaymentStatus.PARTIAL);
    expect(prisma.familyTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          categoryId: source.categoryId,
          amountMinorUnits: 150000n,
          currency: source.currency,
          type: TransactionType.INCOME,
          description: source.description,
          receivedFrom: 'Aline Tenant',
          receivedFromContactId: 'contact-2',
          incomeRecurrence: IncomeRecurrence.MONTHLY,
          expectedAmountMinorUnits: 350000n,
          dueDate: new Date('2026-07-20T00:00:00.000Z'),
          periodStart: new Date('2026-07-01T00:00:00.000Z'),
          periodEnd: new Date('2026-07-31T00:00:00.000Z'),
          propertyName: source.propertyName,
          paymentStatus: IncomePaymentStatus.PARTIAL,
        }),
      }),
    );
    expect(prisma.familyAuditEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: FamilyAuditAction.TRANSACTION_CREATED,
          after: expect.objectContaining({
            sourceTransactionId: 'source-rent-july',
            amountMinorUnits: '150000',
            expectedAmountMinorUnits: '350000',
          }),
        }),
      }),
    );
  });

  it('blocks income creation without RECORD_INCOME capability', async () => {
    prisma.familyMember.findFirst.mockResolvedValue(plainMembership);

    await expect(
      service.create('user-1', 'family-1', {
        categoryId: 'category-rent',
        amountMinorUnits: '200000',
        currency: 'RWF',
        type: TransactionType.INCOME,
        date: '2026-07-08T12:00:00.000Z',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('creates personal income for a member without family income permission', async () => {
    const created = makeTransaction({
      scope: TransactionScope.PERSONAL,
      status: TransactionStatus.APPROVED,
      incomeRecurrence: IncomeRecurrence.ONE_TIME,
      expectedAmountMinorUnits: null,
      dueDate: null,
      periodStart: null,
      periodEnd: null,
      propertyName: null,
      paymentStatus: IncomePaymentStatus.NOT_EXPECTED,
    });
    prisma.familyMember.findFirst.mockResolvedValue(plainMembership);
    prisma.familyTransactionCategory.findFirst.mockResolvedValue({
      id: 'category-rent',
    });
    prisma.familyTransaction.findUnique.mockResolvedValue(null);
    prisma.familyTransaction.create.mockResolvedValue(created);
    prisma.familyAuditEvent.create.mockResolvedValue({ id: 'audit-personal' });

    const result = await service.createPersonal('user-1', 'family-1', {
      categoryId: 'category-rent',
      amountMinorUnits: '200000',
      currency: 'RWF',
      type: TransactionType.INCOME,
      date: '2026-07-08T12:00:00.000Z',
    });

    expect(result.scope).toBe(TransactionScope.PERSONAL);
    expect(result.status).toBe(TransactionStatus.APPROVED);
    expect(prisma.familyTransactionCategory.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'category-rent',
        familyId: 'family-1',
        type: TransactionType.INCOME,
        status: CategoryStatus.ACTIVE,
        scope: TransactionScope.PERSONAL,
        ownerId: 'user-1',
      },
      select: { id: true },
    });
    expect(prisma.familyTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          createdById: 'user-1',
          scope: TransactionScope.PERSONAL,
          status: TransactionStatus.APPROVED,
        }),
      }),
    );
  });

  it('rejects categories outside the family or transaction type', async () => {
    prisma.familyMember.findFirst.mockResolvedValue(managerMembership);
    prisma.familyTransactionCategory.findFirst.mockResolvedValue(null);

    await expect(
      service.create('user-1', 'family-1', {
        categoryId: 'foreign-category',
        amountMinorUnits: '200000',
        currency: 'RWF',
        type: TransactionType.INCOME,
        date: '2026-07-08T12:00:00.000Z',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('persists a family project link on an expense', async () => {
    const created = makeTransaction({
      id: 'project-expense-1',
      type: TransactionType.EXPENSE,
      incomeRecurrence: IncomeRecurrence.ONE_TIME,
      paymentStatus: IncomePaymentStatus.NOT_EXPECTED,
      projectId: 'project-1',
    });
    prisma.familyMember.findFirst.mockResolvedValue({
      ...managerMembership,
      capabilities: [FamilyCapability.RECORD_EXPENSE],
    });
    prisma.familyTransactionCategory.findFirst.mockResolvedValue({
      id: 'category-school-fees',
    });
    prisma.familyProject.findFirst.mockResolvedValue({
      id: 'project-1',
      currency: 'RWF',
    });
    prisma.familyTransaction.findUnique.mockResolvedValue(null);
    prisma.familyTransaction.create.mockResolvedValue(created);
    prisma.familyAuditEvent.create.mockResolvedValue({ id: 'audit-project-1' });

    await service.create('user-1', 'family-1', {
      categoryId: 'category-school-fees',
      amountMinorUnits: '300000',
      currency: 'RWF',
      type: TransactionType.EXPENSE,
      date: '2026-11-02T00:00:00.000Z',
      projectId: 'project-1',
    });

    expect(prisma.familyTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ projectId: 'project-1' }),
      }),
    );
  });

  it('rejects a current-balance project expense that exceeds available money', async () => {
    const transaction = makeTransaction({
      id: 'project-expense-1',
      type: TransactionType.EXPENSE,
      amountMinorUnits: 900000n,
      projectId: 'project-1',
    });
    prisma.familyMember.findFirst.mockResolvedValue({
      ...managerMembership,
      capabilities: [FamilyCapability.APPROVE_EXPENSE],
    });
    prisma.familyTransaction.findFirst.mockResolvedValue(transaction);
    prisma.familyProject.findFirst.mockResolvedValue({
      contributionStrategy: FamilyProjectContributionStrategy.CURRENT_BALANCE,
    });
    prisma.familyTransaction.aggregate
      .mockResolvedValueOnce({ _sum: { amountMinorUnits: 800000n } })
      .mockResolvedValueOnce({ _sum: { amountMinorUnits: 0n } });
    prisma.familyContributionPayment.aggregate.mockResolvedValue({
      _sum: { amountMinorUnits: 0n },
    });

    await expect(
      service.approve('user-1', 'family-1', 'project-expense-1'),
    ).rejects.toThrow(
      'Current family balance is not enough for this project payment',
    );
    expect(prisma.familyTransaction.update).not.toHaveBeenCalled();
  });

  it('builds a dashboard from only the authenticated user transactions', async () => {
    const approved = makeTransaction({
      amountMinorUnits: 200000n,
      status: TransactionStatus.APPROVED,
      category: { name: 'Salary', icon: null, color: null },
      createdBy: { fullName: 'Current User' },
    });
    const pending = makeTransaction({
      id: 'tx-2',
      amountMinorUnits: 50000n,
      status: TransactionStatus.PENDING,
      category: { name: 'Gift', icon: null, color: null },
      createdBy: { fullName: 'Current User' },
    });
    prisma.familyMember.findFirst.mockResolvedValue(managerMembership);
    prisma.familyTransaction.aggregate.mockResolvedValue({
      _count: { _all: 3 },
      _sum: { amountMinorUnits: 450000n },
    });
    prisma.familyTransaction.findFirst.mockResolvedValue(approved);
    prisma.familyTransaction.findMany.mockResolvedValue([approved, pending]);

    const result = await service.dashboard('user-1', 'family-1', {
      type: TransactionType.INCOME,
      from: '2026-07-01',
      to: '2026-07-31',
    });

    expect(result.summary.allTimeTotalMinorUnits).toBe('450000');
    expect(result.summary.periodTotalMinorUnits).toBe('250000');
    expect(result.summary).toEqual(
      expect.objectContaining({
        largestIncome: {
          amountMinorUnits: '200000',
          category: 'Salary',
          description: 'July rent',
        },
      }),
    );
    expect(result.records).toHaveLength(2);
    expect(prisma.familyTransaction.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          familyId: 'family-1',
          createdById: 'user-1',
          scope: TransactionScope.PERSONAL,
          type: TransactionType.INCOME,
        }),
      }),
    );
  });

  it('builds the personal expense dashboard contract from active expenses', async () => {
    const approved = makeTransaction({
      id: 'expense-approved',
      amountMinorUnits: 75000n,
      type: TransactionType.EXPENSE,
      status: TransactionStatus.APPROVED,
      description: 'Weekly groceries',
      category: { name: 'Food', icon: 'basket', color: null },
      createdBy: { fullName: 'Current User' },
    });
    const pending = makeTransaction({
      id: 'expense-pending',
      amountMinorUnits: 25000n,
      type: TransactionType.EXPENSE,
      status: TransactionStatus.PENDING,
      category: { name: 'Transport', icon: null, color: null },
      createdBy: { fullName: 'Current User' },
    });
    prisma.familyMember.findFirst.mockResolvedValue(managerMembership);
    prisma.familyTransaction.aggregate.mockResolvedValue({
      _count: { _all: 4 },
      _sum: { amountMinorUnits: 300000n },
    });
    prisma.familyTransaction.findFirst.mockResolvedValue(approved);
    prisma.familyTransaction.findMany.mockResolvedValue([approved, pending]);

    const result = await service.dashboard('user-1', 'family-1', {
      type: TransactionType.EXPENSE,
      from: '2026-07-01',
      to: '2026-07-31',
    });

    expect(result).toEqual(
      expect.objectContaining({
        period: { from: '2026-07-01', to: '2026-07-31' },
        summary: {
          allTimeTotalMinorUnits: '300000',
          transactionCount: 4,
          periodTotalMinorUnits: '100000',
          largestExpense: {
            amountMinorUnits: '75000',
            category: 'Food',
            description: 'Weekly groceries',
          },
        },
        byCategory: [
          { category: 'Food', amountMinorUnits: '75000' },
          { category: 'Transport', amountMinorUnits: '25000' },
        ],
        overTime: [{ date: '2026-07-08', amountMinorUnits: '100000' }],
      }),
    );
    expect(result.records.map((record) => record.amountMinorUnits)).toEqual([
      '75000',
      '25000',
    ]);
    expect(prisma.familyTransaction.aggregate).toHaveBeenCalledWith({
      where: {
        familyId: 'family-1',
        createdById: 'user-1',
        scope: TransactionScope.PERSONAL,
        type: TransactionType.EXPENSE,
        status: {
          in: [TransactionStatus.PENDING, TransactionStatus.APPROVED],
        },
      },
      _count: { _all: true },
      _sum: { amountMinorUnits: true },
    });
    expect(prisma.familyTransaction.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          familyId: 'family-1',
          createdById: 'user-1',
          scope: TransactionScope.PERSONAL,
          type: TransactionType.EXPENSE,
          status: { not: TransactionStatus.REVERSED },
          date: {
            gte: new Date('2026-07-01T00:00:00.000Z'),
            lt: new Date('2026-08-01T00:00:00.000Z'),
          },
        },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      }),
    );
  });
});
