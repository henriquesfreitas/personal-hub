import React from 'react';
import { Loader2, Pencil, Save, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { BudgetItemForm } from '@/features/budgets/BudgetItemForm';
import { budgetsCopy } from '@/i18n/budgets';
import type { AppLanguage } from '@/i18n/language';
import { formatCurrency, formatDateOnly } from '@/lib/format';
import type { Budget, BudgetItem, BudgetWithItems, CreateBudgetItemData } from '@/types/budget';

interface BudgetDetailPanelProps {
  language: AppLanguage;
  selectedBudget: Budget;
  budgetDetails: BudgetWithItems | undefined;
  itemsLoading: boolean;
  itemsError: boolean;
  editingBudgetName: boolean;
  editedBudgetName: string;
  editingItem: BudgetItem | null;
  isUpdatingBudgetName: boolean;
  isDeletingBudget: boolean;
  isSavingItem: boolean;
  isDeletingItem: boolean;
  onStartEditBudgetName: () => void;
  onEditedBudgetNameChange: (value: string) => void;
  onSubmitBudgetName: (event: React.SyntheticEvent<HTMLFormElement>) => void;
  onCancelEditBudgetName: () => void;
  onDeleteBudget: () => void;
  onSelectEditItem: (item: BudgetItem | null) => void;
  onSubmitItem: (data: CreateBudgetItemData) => Promise<void>;
  onDeleteItem: (itemId: string) => void;
}

export function BudgetDetailPanel({
  language,
  selectedBudget,
  budgetDetails,
  itemsLoading,
  itemsError,
  editingBudgetName,
  editedBudgetName,
  editingItem,
  isUpdatingBudgetName,
  isDeletingBudget,
  isSavingItem,
  isDeletingItem,
  onStartEditBudgetName,
  onEditedBudgetNameChange,
  onSubmitBudgetName,
  onCancelEditBudgetName,
  onDeleteBudget,
  onSelectEditItem,
  onSubmitItem,
  onDeleteItem,
}: BudgetDetailPanelProps): React.JSX.Element {
  const strings = budgetsCopy[language];

  const totals = (budgetDetails?.items ?? []).reduce(
    (result, item) => {
      const value = Number(item.value);
      result.total += value;
      if (item.isPaid) result.paid += value;
      else result.unpaid += value;
      return result;
    },
    { total: 0, paid: 0, unpaid: 0 },
  );

  return (
    <section className="grid gap-5 rounded-xl border bg-card p-4 shadow-sm sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {editingBudgetName ? (
          <form
            onSubmit={onSubmitBudgetName}
            className="flex min-w-0 flex-1 flex-wrap items-end gap-2"
          >
            <label className="grid min-w-48 flex-1 gap-1.5 text-sm font-medium">
              {strings.budgetName}
              <Input
                value={editedBudgetName}
                onChange={(event) => {
                  onEditedBudgetNameChange(event.target.value);
                }}
                maxLength={200}
                required
                autoFocus
              />
            </label>
            <Button type="submit" size="sm" disabled={isUpdatingBudgetName}>
              {isUpdatingBudgetName ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Save className="mr-2 h-4 w-4" />
              )}
              {strings.saveName}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={onCancelEditBudgetName}
              disabled={isUpdatingBudgetName}
            >
              {strings.cancel}
            </Button>
          </form>
        ) : (
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="text-xl font-semibold">{selectedBudget.name}</h2>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onStartEditBudgetName}
              aria-label={strings.editBudgetName}
              title={strings.editBudgetName}
            >
              <Pencil className="h-4 w-4" />
            </Button>
            {budgetDetails && !itemsError && budgetDetails.items.length === 0 && (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={onDeleteBudget}
                disabled={isDeletingBudget}
              >
                {isDeletingBudget ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Trash2 className="mr-2 h-4 w-4" />
                )}
                {strings.deleteBudget}
              </Button>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 sm:gap-x-6">
          <p className="text-sm text-muted-foreground">
            {strings.total}
            <span className="ml-2 text-lg font-semibold text-foreground">
              {formatCurrency(totals.total, language)}
            </span>
          </p>
          <p className="text-sm text-muted-foreground">
            {strings.unpaidTotal}
            <span className="ml-2 font-medium text-foreground">
              {formatCurrency(totals.unpaid, language)}
            </span>
          </p>
          <p className="text-sm text-muted-foreground">
            {strings.paidTotal}
            <span className="ml-2 font-medium text-foreground">
              {formatCurrency(totals.paid, language)}
            </span>
          </p>
        </div>
      </div>
      {itemsLoading && (
        <p role="status" className="text-sm text-muted-foreground">
          {strings.loading}
        </p>
      )}
      {itemsError && (
        <p role="alert" className="text-sm text-destructive">
          {strings.loadError}
        </p>
      )}
      <BudgetItemForm
        key={editingItem?.id ?? 'new'}
        language={language}
        item={editingItem}
        isPending={isSavingItem}
        onSubmit={onSubmitItem}
        onCancel={() => {
          onSelectEditItem(null);
        }}
      />
      <div className="grid gap-3">
        <h3 className="text-base font-semibold">
          {strings.items} ({budgetDetails?.items.length ?? 0})
        </h3>
        {!itemsLoading && budgetDetails?.items.length === 0 && (
          <p className="text-sm text-muted-foreground">{strings.noItems}</p>
        )}
        {budgetDetails?.items.map((item) => (
          <article
            key={item.id}
            className="grid gap-3 rounded-lg border p-4 sm:grid-cols-[1fr_auto] sm:items-center"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-semibold">
                  {formatCurrency(Number(item.value), language)}
                </span>
                <time
                  dateTime={item.itemDate.slice(0, 10)}
                  className="text-sm text-muted-foreground"
                >
                  {formatDateOnly(item.itemDate.slice(0, 10), language, { dateStyle: 'medium' })}
                </time>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs ${
                    item.isPaid
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200'
                      : 'bg-muted text-muted-foreground'
                  }`}
                >
                  {item.isPaid ? strings.paid : strings.unpaid}
                </span>
              </div>
              {item.description && (
                <p className="mt-1 break-words text-sm">{item.description}</p>
              )}
              {item.additionalInfo && (
                <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted-foreground">
                  {item.additionalInfo}
                </p>
              )}
            </div>
            <div className="flex gap-2 sm:justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  onSelectEditItem(item);
                }}
                aria-label={`${strings.edit}: ${item.description || formatCurrency(Number(item.value), language)}`}
              >
                <Pencil className="mr-1.5 h-4 w-4" />
                {strings.edit}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  onDeleteItem(item.id);
                }}
                disabled={isDeletingItem}
                aria-label={`${strings.delete}: ${item.description || formatCurrency(Number(item.value), language)}`}
              >
                <Trash2 className="mr-1.5 h-4 w-4" />
                {strings.delete}
              </Button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
