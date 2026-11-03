"use client";

import { PencilIcon, PlusIcon } from "lucide-react";
import type * as React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { CommonFormField } from "@/components/common/form/common-form-field";
import { CreateCategoryForm } from "@/components/family/money/forms/create-category-form";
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
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useZodFormSubmit } from "@/hooks/use-zod-form-submit";
import { createTranslator } from "@/i18n/translate";
import { cn } from "@/lib/utils";

type MoneyFormType = "income" | "expense" | "savings" | "debt";
type MoneyFormScope = "family" | "personal";

const CREATE_CATEGORY_VALUE = "__create_money_category__";

export type MoneyFormCategory = {
  id: string;
  name: string;
  status?: "ACTIVE" | "INACTIVE";
  type: "INCOME" | "EXPENSE";
};

export type MoneyFormValues = {
  account: string;
  amountMinorUnits: number;
  categoryId: string;
  date: string;
  notes: string;
  title: string;
};

interface MoneyFormDialogProps {
  categories?: MoneyFormCategory[];
  currency?: string;
  defaultValues?: Partial<MoneyFormValues>;
  familyId?: string;
  incomeId?: string;
  mode?: "create" | "update";
  onCategoryCreated?: () => void | Promise<void>;
  onOpenChange?: (open: boolean) => void;
  onSuccess?: () => void | Promise<void>;
  open?: boolean;
  trigger?: React.ReactElement | null;
  triggerClassName?: string;
  triggerSize?: React.ComponentProps<typeof Button>["size"];
  scope?: MoneyFormScope;
  type: MoneyFormType;
}

const moneyFormSchema = z.object({
  account: z.string().min(1, "Account is required"),
  amountMinorUnits: z.coerce
    .number()
    .int("Amount must be a whole number")
    .positive("Amount must be greater than zero")
    .max(999_999_999_999_999, "Amount is too large"),
  categoryId: z.string().min(1, "Category is required"),
  date: z.string().min(1, "Date is required"),
  notes: z.string().max(1000, "Notes are too long"),
  title: z
    .string()
    .trim()
    .min(1, "This field is required")
    .max(180, "Must be 180 characters or fewer"),
});

const _formConfig: Record<
  MoneyFormType,
  {
    action: string;
    description: string;
    title: string;
    transactionType?: "INCOME" | "EXPENSE";
    updateAction: string;
    updateDescription: string;
    updateTitle: string;
  }
> = {
  debt: {
    action: "Add debt",
    description: "Track borrowed or lent money.",
    title: "Add Debt",
    updateAction: "Update debt",
    updateDescription: "Update this debt record.",
    updateTitle: "Update Debt",
  },
  expense: {
    action: "Add expense",
    description: "Record money spent from a personal account.",
    title: "Add Expense",
    transactionType: "EXPENSE",
    updateAction: "Update expense",
    updateDescription: "Update this expense record.",
    updateTitle: "Update Expense",
  },
  income: {
    action: "Add income",
    description: "Record money received from a personal source.",
    title: "Add Income",
    transactionType: "INCOME",
    updateAction: "Update income",
    updateDescription: "Update this income record.",
    updateTitle: "Update Income",
  },
  savings: {
    action: "Add goal",
    description: "Create a savings goal and track its progress.",
    title: "Add Savings Goal",
    updateAction: "Update goal",
    updateDescription: "Update this savings goal.",
    updateTitle: "Update Savings Goal",
  },
};

const _accountOptions = [
  { value: "MOBILE_MONEY", label: "Mobile money" },
  { value: "BANK_TRANSFER", label: "Bank account" },
  { value: "CASH", label: "Cash" },
  { value: "SAVINGS_WALLET", label: "Savings wallet" },
];

function defaultFormValues(
  defaultValues: Partial<MoneyFormValues> | undefined,
  categories: MoneyFormCategory[],
): MoneyFormValues {
  return {
    account: defaultValues?.account ?? "MOBILE_MONEY",
    amountMinorUnits: defaultValues?.amountMinorUnits ?? 0,
    categoryId: defaultValues?.categoryId ?? categories[0]?.id ?? "",
    date: defaultValues?.date ?? new Date().toISOString().slice(0, 10),
    notes: defaultValues?.notes ?? "",
    title: defaultValues?.title ?? "",
  };
}

export function getMoneyTransactionEndpoint({
  familyId,
  incomeId,
  isUpdate,
  scope,
}: {
  familyId?: string;
  incomeId?: string;
  isUpdate: boolean;
  scope: MoneyFormScope;
}) {
  const base = `/families/${encodeURIComponent(familyId ?? "")}/money/transactions`;

  return isUpdate
    ? `${base}/${encodeURIComponent(incomeId ?? "")}`
    : `${base}${scope === "personal" ? "/mine" : ""}`;
}

export function MoneyFormDialog({
  categories = [],
  currency = "RWF",
  defaultValues,
  familyId,
  incomeId,
  mode = "create",
  onCategoryCreated,
  onOpenChange,
  onSuccess,
  open: controlledOpen,
  trigger,
  triggerClassName,
  triggerSize = "sm",
  scope = "personal",
  type,
}: MoneyFormDialogProps) {
  const t = createTranslator("PersonalMoney.moneyForm");

  const config = useMemo(() => {
    const configs: Record<
      MoneyFormType,
      {
        action: string;
        description: string;
        title: string;
        transactionType?: "INCOME" | "EXPENSE";
        updateAction: string;
        updateDescription: string;
        updateTitle: string;
      }
    > = {
      debt: {
        action: t((m) => m.PersonalMoney.moneyForm.actions.addDebt),
        description: t((m) => m.PersonalMoney.moneyForm.descriptions.addDebt),
        title: t((m) => m.PersonalMoney.moneyForm.titles.addDebt),
        updateAction: t((m) => m.PersonalMoney.moneyForm.actions.updateDebt),
        updateDescription: t(
          (m) => m.PersonalMoney.moneyForm.descriptions.updateDebt,
        ),
        updateTitle: t((m) => m.PersonalMoney.moneyForm.titles.updateDebt),
      },
      expense: {
        action: t((m) => m.PersonalMoney.moneyForm.actions.addExpense),
        description: t(
          (m) => m.PersonalMoney.moneyForm.descriptions.addExpense,
        ),
        title: t((m) => m.PersonalMoney.moneyForm.titles.addExpense),
        transactionType: "EXPENSE",
        updateAction: t((m) => m.PersonalMoney.moneyForm.actions.updateExpense),
        updateDescription: t(
          (m) => m.PersonalMoney.moneyForm.descriptions.updateExpense,
        ),
        updateTitle: t((m) => m.PersonalMoney.moneyForm.titles.updateExpense),
      },
      income: {
        action: t((m) => m.PersonalMoney.moneyForm.actions.addIncome),
        description: t((m) => m.PersonalMoney.moneyForm.descriptions.addIncome),
        title: t((m) => m.PersonalMoney.moneyForm.titles.addIncome),
        transactionType: "INCOME",
        updateAction: t((m) => m.PersonalMoney.moneyForm.actions.updateIncome),
        updateDescription: t(
          (m) => m.PersonalMoney.moneyForm.descriptions.updateIncome,
        ),
        updateTitle: t((m) => m.PersonalMoney.moneyForm.titles.updateIncome),
      },
      savings: {
        action: t((m) => m.PersonalMoney.moneyForm.actions.addSavings),
        description: t(
          (m) => m.PersonalMoney.moneyForm.descriptions.addSavings,
        ),
        title: t((m) => m.PersonalMoney.moneyForm.titles.addSavings),
        updateAction: t((m) => m.PersonalMoney.moneyForm.actions.updateSavings),
        updateDescription: t(
          (m) => m.PersonalMoney.moneyForm.descriptions.updateSavings,
        ),
        updateTitle: t((m) => m.PersonalMoney.moneyForm.titles.updateSavings),
      },
    };
    return configs[type];
  }, [t, type]);

  const accountOptions = useMemo(
    () => [
      {
        value: "MOBILE_MONEY",
        label: t((m) => m.PersonalMoney.moneyForm.accounts.mobileMoney),
      },
      {
        value: "BANK_TRANSFER",
        label: t((m) => m.PersonalMoney.moneyForm.accounts.bankTransfer),
      },
      {
        value: "CASH",
        label: t((m) => m.PersonalMoney.moneyForm.accounts.cash),
      },
      {
        value: "SAVINGS_WALLET",
        label: t((m) => m.PersonalMoney.moneyForm.accounts.savingsWallet),
      },
    ],
    [t],
  );

  const isUpdate = mode === "update";
  const [internalOpen, setInternalOpen] = useState(false);
  const [openCreateCategory, setOpenCreateCategory] = useState(false);
  const [createdCategory, setCreatedCategory] =
    useState<MoneyFormCategory | null>(null);
  const open = controlledOpen ?? internalOpen;
  const setOpen = onOpenChange ?? setInternalOpen;
  const idempotencyKeyRef = useRef<string | undefined>(undefined);
  const wasOpenRef = useRef(false);
  const availableCategories = useMemo(() => {
    if (
      !createdCategory ||
      categories.some((category) => category.id === createdCategory.id)
    ) {
      return categories;
    }

    return [...categories, createdCategory];
  }, [categories, createdCategory]);
  const activeCategories = useMemo(
    () =>
      availableCategories.filter(
        (category) =>
          category.type === config.transactionType &&
          category.status !== "INACTIVE",
      ),
    [availableCategories, config.transactionType],
  );
  const canCreateCategoryInline = Boolean(familyId && config.transactionType);
  const categoryTypeLabel = config.transactionType?.toLowerCase();
  const entryLabel =
    config.transactionType === "EXPENSE"
      ? t((m) => m.PersonalMoney.moneyForm.fields.expense)
      : t((m) => m.PersonalMoney.moneyForm.fields.source);
  const entryLabelLower = entryLabel.toLowerCase();
  const titleField =
    config.transactionType === "EXPENSE"
      ? {
          label: t((m) => m.PersonalMoney.moneyForm.fields.expense),
          placeholder: t(
            (m) => m.PersonalMoney.moneyForm.fields.expensePlaceholder,
          ),
        }
      : {
          label: t((m) => m.PersonalMoney.moneyForm.fields.source),
          placeholder: t(
            (m) => m.PersonalMoney.moneyForm.fields.sourcePlaceholder,
          ),
        };
  const categoryOptions = [
    ...activeCategories.map((category) => ({
      value: category.id,
      label: category.name,
    })),
    ...(canCreateCategoryInline
      ? [
          {
            value: CREATE_CATEGORY_VALUE,
            label: activeCategories.length
              ? t(
                  (m) => m.PersonalMoney.moneyForm.fields.createAnotherCategory,
                  {
                    type: categoryTypeLabel ?? "",
                  },
                )
              : t((m) => m.PersonalMoney.moneyForm.fields.createCategory, {
                  type: categoryTypeLabel ?? "",
                }),
          },
        ]
      : []),
  ];
  const endpoint = getMoneyTransactionEndpoint({
    familyId,
    incomeId,
    isUpdate,
    scope,
  });

  const { form, onSubmit, isPending, error, resetMessages } = useZodFormSubmit<
    MoneyFormValues,
    unknown
  >({
    schema: moneyFormSchema,
    formOptions: {
      defaultValues: defaultFormValues(defaultValues, activeCategories),
    },
    request: { method: isUpdate ? "patch" : "post", url: endpoint },
    transform: (values) => {
      if (!idempotencyKeyRef.current) {
        idempotencyKeyRef.current = crypto.randomUUID();
      }

      return {
        amountMinorUnits: Math.trunc(values.amountMinorUnits).toString(),
        categoryId: values.categoryId,
        currency,
        date: values.date,
        description: values.title,
        notes: values.notes || undefined,
        paymentMethod: values.account,
        type: config.transactionType,
        ...(config.transactionType === "INCOME"
          ? { incomeRecurrence: "ONE_TIME" }
          : {}),
        ...(isUpdate ? {} : { idempotencyKey: idempotencyKeyRef.current }),
      };
    },
    onSuccessMessage: t((m) => m.PersonalMoney.moneyForm.savedToast, {
      type: entryLabel,
      mode: isUpdate
        ? t((m) => m.PersonalMoney.moneyForm.updatedMode)
        : t((m) => m.PersonalMoney.moneyForm.recordedMode),
    }),
    toastOnSuccess: true,
    onSuccess: async () => {
      idempotencyKeyRef.current = undefined;
      setOpenCreateCategory(false);
      setOpen(false);
      form.reset(defaultFormValues(undefined, activeCategories));
      await onSuccess?.();
    },
  });

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      form.reset(defaultFormValues(defaultValues, activeCategories));
    }

    wasOpenRef.current = open;
  }, [activeCategories, defaultValues, form, open]);

  const canSubmit = Boolean(
    familyId &&
      config.transactionType &&
      activeCategories.length &&
      (!isUpdate || incomeId),
  );

  return (
    <Dialog
      syncWithSearchParams={false}
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) resetMessages();
      }}
    >
      {trigger !== null && (
        <DialogTrigger asChild>
          {trigger ?? (
            <Button size={triggerSize} className={cn(triggerClassName)}>
              {isUpdate ? (
                <PencilIcon data-icon="inline-start" />
              ) : (
                <PlusIcon data-icon="inline-start" />
              )}
              {isUpdate ? config.updateAction : config.action}
            </Button>
          )}
        </DialogTrigger>
      )}
      <DialogContent className="max-h-[95vh] overflow-y-auto lg:max-h-[calc(100vh-3rem)] lg:max-w-4xl lg:overflow-y-visible">
        <DialogHeader>
          <DialogTitle>
            {isUpdate ? config.updateTitle : config.title}
          </DialogTitle>
          <DialogDescription className=" hidden md:block">
            {isUpdate ? config.updateDescription : config.description}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-6"
          onSubmit={form.handleSubmit(onSubmit)}
        >
          {error ? (
            <Alert variant="destructive">
              <AlertTitle>
                {t((m) => m.PersonalMoney.moneyForm.notSavedToast, {
                  type: entryLabel,
                })}
              </AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <FieldGroup className="lg:grid lg:grid-cols-2 lg:gap-x-6">
            <CommonFormField
              control={form.control}
              name="title"
              label={titleField.label}
              placeholder={titleField.placeholder}
              required
            />
            <CommonFormField
              control={form.control}
              name="amountMinorUnits"
              label={t((m) => m.PersonalMoney.moneyForm.fields.amount)}
              fieldType="money"
              currency={currency}
              placeholder="0"
              required
            />
            <FieldGroup className="grid grid-cols-2 gap-3 lg:contents">
              <CommonFormField
                control={form.control}
                name="categoryId"
                label={t((m) => m.PersonalMoney.moneyForm.fields.category)}
                fieldType="custom"
                disabled={!activeCategories.length && !canCreateCategoryInline}
                placeholder={t(
                  (m) => m.PersonalMoney.moneyForm.fields.selectCategory,
                )}
                required
                render={({ field, id, invalid, disabled }) => (
                  <>
                    <Select
                      value={field.value?.toString() ?? ""}
                      onValueChange={(value) => {
                        if (value === CREATE_CATEGORY_VALUE) {
                          setOpenCreateCategory(true);
                          field.onChange("");
                          return;
                        }

                        field.onChange(value);
                      }}
                      disabled={disabled}
                      name={field.name}
                    >
                      <SelectTrigger
                        id={id}
                        className="w-full"
                        aria-invalid={invalid}
                        onBlur={field.onBlur}
                        ref={field.ref}
                      >
                        <SelectValue
                          placeholder={t(
                            (m) =>
                              m.PersonalMoney.moneyForm.fields.selectCategory,
                          )}
                        />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {categoryOptions.map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>

                    {canCreateCategoryInline &&
                    familyId &&
                    config.transactionType ? (
                      <CreateCategoryForm
                        defaultType={config.transactionType}
                        existingCategories={availableCategories}
                        familyId={familyId}
                        personal={scope === "personal"}
                        open={openCreateCategory}
                        onOpenChange={setOpenCreateCategory}
                        onSuccess={async (category) => {
                          if (
                            category &&
                            category.type === config.transactionType
                          ) {
                            setCreatedCategory(category);
                            field.onChange(category.id);
                          }

                          await onCategoryCreated?.();
                        }}
                        trigger={null}
                      />
                    ) : null}
                  </>
                )}
              />
              <CommonFormField
                control={form.control}
                name="account"
                label={t((m) => m.PersonalMoney.moneyForm.fields.account)}
                fieldType="select"
                placeholder={t(
                  (m) => m.PersonalMoney.moneyForm.fields.selectAccount,
                )}
                required
                selectOptions={accountOptions}
              />
            </FieldGroup>
            <CommonFormField
              control={form.control}
              name="date"
              label={t((m) => m.PersonalMoney.moneyForm.fields.date)}
              fieldType="date"
              required
            />
            <div className="lg:col-span-2">
              <CommonFormField
                control={form.control}
                name="notes"
                label={t((m) => m.PersonalMoney.moneyForm.fields.notes)}
                fieldType="textarea"
                placeholder={t(
                  (m) => m.PersonalMoney.moneyForm.fields.notesPlaceholder,
                  {
                    type: entryLabelLower,
                  },
                )}
              />
            </div>
          </FieldGroup>
          {!activeCategories.length ? (
            <p className="text-sm text-muted-foreground">
              {t((m) => m.PersonalMoney.moneyForm.fields.addCategoryWarning, {
                type: entryLabelLower,
              })}
            </p>
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t((m) => m.PersonalMoney.moneyForm.fields.cancel)}
              </Button>
            </DialogClose>
            <Button disabled={!canSubmit || isPending} type="submit">
              {isPending ? <Spinner data-icon="inline-start" /> : null}
              {isUpdate
                ? t((m) => m.PersonalMoney.moneyForm.fields.saveChanges)
                : t((m) => m.PersonalMoney.moneyForm.fields.saveEntry)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
