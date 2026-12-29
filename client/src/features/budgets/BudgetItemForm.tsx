import React, { useState } from 'react';
import { Check, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { budgetsCopy } from '@/i18n/budgets';
import type { AppLanguage } from '@/i18n/language';
import type { BudgetItem, CreateBudgetItemData } from '@/types/budget';

function localToday(): string {
  const now = new Date();
  return `${String(now.getFullYear())}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

interface BudgetItemFormProps {
  language: AppLanguage;
  item: BudgetItem | null;
  isPending: boolean;
  onSubmit: (data: CreateBudgetItemData) => Promise<void>;
  onCancel: () => void;
}

export function BudgetItemForm({
  language,
  item,
  isPending,
  onSubmit,
  onCancel,
}: BudgetItemFormProps): React.JSX.Element {
  const strings = budgetsCopy[language];
  const [value, setValue] = useState(item?.value ?? '');
  const [itemDate, setItemDate] = useState(item?.itemDate.slice(0, 10) ?? localToday());
  const [description, setDescription] = useState(item?.description ?? '');
  const [additionalInfo, setAdditionalInfo] = useState(item?.additionalInfo ?? '');
  const [isPaid, setIsPaid] = useState(item?.isPaid ?? false);

  async function submit(event: React.SyntheticEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const parsedValue = Number(value);
    if (!Number.isFinite(parsedValue)) return;
    await onSubmit({
      value: parsedValue,
      itemDate,
      description: description.trim() || null,
      additionalInfo: additionalInfo.trim() || null,
      isPaid,
    });
    if (!item) {
      setValue('');
      setItemDate(localToday());
      setDescription('');
      setAdditionalInfo('');
      setIsPaid(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        void submit(event);
      }}
      className="grid gap-4 rounded-lg border bg-muted/20 p-4 sm:grid-cols-2 lg:grid-cols-3"
    >
      <h3 className="text-base font-semibold sm:col-span-2 lg:col-span-3">
        {item ? strings.editItem : strings.addItem}
      </h3>
      <label className="grid gap-1.5 text-sm font-medium">
        {strings.value}
        <Input
          type="number"
          step="0.01"
          inputMode="decimal"
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
          }}
          required
        />
      </label>
      <label className="grid gap-1.5 text-sm font-medium">
        {strings.date}
        <Input
          type="date"
          value={itemDate}
          onChange={(event) => {
            setItemDate(event.target.value);
          }}
          required
        />
      </label>
      <label className="grid gap-1.5 text-sm font-medium">
        {strings.description}
        <Input
          value={description}
          onChange={(event) => {
            setDescription(event.target.value);
          }}
          maxLength={500}
        />
      </label>
      <label className="grid gap-1.5 text-sm font-medium sm:col-span-2">
        {strings.additionalInfo}
        <Textarea
          value={additionalInfo}
          onChange={(event) => {
            setAdditionalInfo(event.target.value);
          }}
          maxLength={2000}
          rows={3}
        />
      </label>
      <label className="flex items-center gap-2 self-center text-sm font-medium">
        <Checkbox
          checked={isPaid}
          onChange={(event) => {
            setIsPaid(event.target.checked);
          }}
        />
        {strings.paid}
      </label>
      <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-3">
        <Button type="submit" disabled={isPending}>
          {isPending ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <Check className="mr-2 h-4 w-4" />
          )}
          {isPending ? strings.saving : item ? strings.saveItem : strings.addItemButton}
        </Button>
        {item && (
          <Button type="button" variant="outline" onClick={onCancel} disabled={isPending}>
            {strings.cancel}
          </Button>
        )}
      </div>
    </form>
  );
}
