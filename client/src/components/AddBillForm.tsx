import React from 'react';
import { Check, CircleAlert, Loader2, Receipt } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import type { BillPayer, BillType } from '@/types/bill';
import { billsCopy, type BillsLanguage } from '@/i18n/bills';

export interface AddBillFormProps {
  sectionRef: React.RefObject<HTMLElement | null>;
  language: BillsLanguage;
  replicatingBillId: string | null;
  isLoading: boolean;
  isSubmitting: boolean;
  amount: string;
  onAmountChange: (value: string) => void;
  type: BillType | '';
  onTypeChange: (value: BillType | '') => void;
  detail: string;
  onDetailChange: (value: string) => void;
  billMonth: string;
  onBillMonthChange: (value: string) => void;
  useFullBillDate: boolean;
  onUseFullBillDateChange: (value: boolean) => void;
  billDate: string;
  onBillDateChange: (value: string) => void;
  paidBy: BillPayer | '';
  onPaidByChange: (value: BillPayer | '') => void;
  responsibleBy: BillPayer | '';
  onResponsibleByChange: (value: BillPayer | '') => void;
  isPaid: boolean;
  onIsPaidChange: (value: boolean) => void;
  hasFullBillResponsibilityMismatch: boolean;
  formError: string;
  onSubmit: (event: React.SyntheticEvent<HTMLFormElement>) => void;
}

export function AddBillForm({
  sectionRef,
  language,
  replicatingBillId,
  isLoading,
  isSubmitting,
  amount,
  onAmountChange,
  type,
  onTypeChange,
  detail,
  onDetailChange,
  billMonth,
  onBillMonthChange,
  useFullBillDate,
  onUseFullBillDateChange,
  billDate,
  onBillDateChange,
  paidBy,
  onPaidByChange,
  responsibleBy,
  onResponsibleByChange,
  isPaid,
  onIsPaidChange,
  hasFullBillResponsibilityMismatch,
  formError,
  onSubmit,
}: AddBillFormProps): React.JSX.Element {
  const copy = billsCopy[language];

  return (
    <section
      ref={sectionRef}
      className="mb-6 scroll-mt-4 rounded-xl border bg-card p-4 shadow-sm sm:p-6"
    >
      <div className="mb-5 flex items-center gap-3">
        <span className="rounded-lg bg-primary/10 p-2 text-primary">
          <Receipt className="h-5 w-5" />
        </span>
        <div>
          <h2 className="text-lg font-semibold">{copy.addBill}</h2>
          <p className="text-sm text-muted-foreground">
            {replicatingBillId ? copy.copiedValues : copy.addDescription}
          </p>
        </div>
      </div>
      <form
        onSubmit={onSubmit}
        className="grid grid-cols-1 items-end gap-4 sm:grid-cols-2 lg:grid-cols-6"
      >
        <label className="grid gap-1.5 text-sm font-medium">
          {copy.amount}
          <Input
            type="number"
            min="0.01"
            step="0.01"
            inputMode="decimal"
            placeholder="0.00"
            value={amount}
            onChange={(event) => {
              onAmountChange(event.target.value);
            }}
            required
          />
        </label>
        <label className="grid gap-1.5 text-sm font-medium">
          {copy.type}
          <NativeSelect
            value={type}
            onChange={(event) => {
              const nextType = event.target.value as BillType | '';
              onTypeChange(nextType);
              if (nextType === 'RECEIVED') onResponsibleByChange('');
            }}
            required
          >
            <option value="" disabled>
              {copy.selectType}
            </option>
            <option value="INTERNET">{copy.internet}</option>
            <option value="CLEANING">{copy.cleaning}</option>
            <option value="CONDOMINIO">{copy.condo}</option>
            <option value="ENERGY">{copy.energy}</option>
            <option value="CARD">{copy.card}</option>
            <option value="OTHER">{copy.other}</option>
            <option value="RECEIVED">{copy.received}</option>
          </NativeSelect>
        </label>
        {(type === 'OTHER' || type === 'RECEIVED') && (
          <label className="grid gap-1.5 text-sm font-medium">
            {copy.details}{' '}
            <span className="font-normal text-muted-foreground">{copy.optional}</span>
            <Input
              type="text"
              maxLength={500}
              value={detail}
              onChange={(event) => {
                onDetailChange(event.target.value);
              }}
              placeholder={type === 'RECEIVED' ? copy.receivedDetail : copy.whatFor}
            />
          </label>
        )}
        <label className="grid gap-1.5 text-sm font-medium">
          {copy.month}
          {useFullBillDate ? (
            <Input
              type="date"
              value={billDate}
              onChange={(event) => {
                onBillDateChange(event.target.value);
              }}
              required
            />
          ) : (
            <Input
              type="month"
              value={billMonth}
              onChange={(event) => {
                onBillMonthChange(event.target.value);
                onBillDateChange(`${event.target.value}-01`);
              }}
              required
            />
          )}
        </label>
        <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm font-medium">
          <Checkbox
            checked={useFullBillDate}
            onChange={(event) => {
              onUseFullBillDateChange(event.target.checked);
            }}
          />
          {copy.useFullDate}
        </label>
        <label className="grid gap-1.5 text-sm font-medium">
          {type === 'RECEIVED' ? copy.whoReceived : copy.whoPaid}{' '}
          <span className="font-normal text-muted-foreground">{copy.optional}</span>
          <NativeSelect
            value={paidBy}
            onChange={(event) => {
              onPaidByChange(event.target.value as BillPayer | '');
            }}
          >
            <option value="">{copy.notSpecified}</option>
            <option value="HENRIQUE">Henrique</option>
            <option value="AMANDA">Amanda</option>
          </NativeSelect>
        </label>
        <label className="grid gap-1.5 text-sm font-medium">
          {type === 'RECEIVED' ? copy.receivedResponsibility : copy.responsibility}
          {type === 'RECEIVED' ? (
            <span className="flex h-9 items-center rounded-md border border-input bg-muted px-3 text-sm">
              {copy.splitEqually}
            </span>
          ) : (
            <NativeSelect
              value={responsibleBy}
              onChange={(event) => {
                onResponsibleByChange(event.target.value as BillPayer | '');
              }}
            >
              <option value="">{copy.splitEqually}</option>
              <option value="HENRIQUE">{copy.henriqueFull}</option>
              <option value="AMANDA">{copy.amandaFull}</option>
            </NativeSelect>
          )}
        </label>
        {hasFullBillResponsibilityMismatch && (
          <p role="alert" className="text-sm text-amber-700 sm:col-span-2 lg:col-span-6">
            {copy.responsibilityError}
          </p>
        )}
        <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm font-medium">
          <Checkbox
            checked={isPaid}
            onChange={(event) => {
              onIsPaidChange(event.target.checked);
            }}
          />
          {type === 'RECEIVED' ? copy.amountReceived : copy.billIsPaid}
        </label>
        <Button
          type="submit"
          disabled={isSubmitting || isLoading || hasFullBillResponsibilityMismatch}
          className="w-full"
        >
          {isSubmitting ? <Loader2 className="animate-spin" /> : <Check />}
          {type === 'RECEIVED' ? copy.addReceivedButton : copy.addBillButton}
        </Button>
      </form>
      {formError && (
        <p role="alert" className="mt-3 flex items-center gap-2 text-sm text-destructive">
          <CircleAlert className="h-4 w-4" />
          {formError}
        </p>
      )}
    </section>
  );
}
