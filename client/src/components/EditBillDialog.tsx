import React, { useState } from 'react';
import { Loader2, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { useEditBill } from '@/hooks/useBills';
import type { Bill, BillPayer, BillType } from '@/types/bill';
import { billsCopy, type BillsLanguage } from '@/i18n/bills';

interface EditBillDialogProps {
  bill: Bill | null;
  open: boolean;
  language: BillsLanguage;
  onOpenChange: (open: boolean) => void;
}

function getInitialUseFullBillDate(billDate: string): boolean {
  const parts = billDate.slice(0, 10).split('-');
  const lastDay = new Date(Number(parts[0]), Number(parts[1]), 0).getDate();
  return Number(parts[2]) !== lastDay;
}

function EditBillForm({
  bill,
  language,
  onClose,
}: {
  bill: Bill;
  language: BillsLanguage;
  onClose: () => void;
}): React.JSX.Element {
  const copy = billsCopy[language];
  const editBill = useEditBill();
  const [amount, setAmount] = useState(String(Number(bill.amount)));
  const [type, setType] = useState<BillType>(bill.type);
  const [detail, setDetail] = useState(bill.detail ?? '');
  const [billMonth, setBillMonth] = useState(bill.billDate.slice(0, 7));
  const [useFullBillDate, setUseFullBillDate] = useState(() =>
    getInitialUseFullBillDate(bill.billDate),
  );
  const [billDate, setBillDate] = useState(bill.billDate.slice(0, 10));
  const [paidBy, setPaidBy] = useState<BillPayer | ''>(bill.paidBy ?? '');
  const [responsibleBy, setResponsibleBy] = useState<BillPayer | ''>(bill.responsibleBy ?? '');
  const [isPaid, setIsPaid] = useState(bill.isPaid);
  const [error, setError] = useState('');

  const hasFullBillResponsibilityMismatch =
    type !== 'RECEIVED' && responsibleBy !== '' && (!paidBy || paidBy === responsibleBy);

  async function handleSubmit(event: React.SyntheticEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (hasFullBillResponsibilityMismatch) {
      setError(copy.responsibilityError);
      return;
    }
    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError(
        language === 'pt'
          ? 'Informe um valor maior que zero.'
          : 'Enter an amount greater than zero.',
      );
      return;
    }
    setError('');
    try {
      await editBill.mutateAsync({
        id: bill.id,
        data: {
          amount: parsedAmount,
          type,
          detail: type === 'OTHER' || type === 'RECEIVED' ? detail.trim() || null : null,
          billMonth: useFullBillDate ? billDate.slice(0, 7) : billMonth,
          ...(useFullBillDate ? { billDate } : {}),
          paidBy: paidBy || null,
          responsibleBy: type === 'RECEIVED' ? null : responsibleBy || null,
          isPaid,
        },
      });
      onClose();
    } catch {
      setError(copy.updateError);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        void handleSubmit(event);
      }}
      className="grid gap-4"
    >
      <label className="grid gap-1.5 text-sm font-medium">
        {copy.amount}
        <Input
          type="number"
          min="0.01"
          step="0.01"
          inputMode="decimal"
          value={amount}
          onChange={(event) => {
            setAmount(event.target.value);
          }}
          required
        />
      </label>
      <label className="grid gap-1.5 text-sm font-medium">
        {copy.type}
        <NativeSelect
          value={type}
          onChange={(event) => {
            setType(event.target.value as BillType);
          }}
          required
        >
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
              setDetail(event.target.value);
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
              setBillDate(event.target.value);
            }}
            required
          />
        ) : (
          <Input
            type="month"
            value={billMonth}
            onChange={(event) => {
              setBillMonth(event.target.value);
              setBillDate(`${event.target.value}-01`);
            }}
            required
          />
        )}
      </label>
      <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
        <Checkbox
          checked={useFullBillDate}
          onChange={(event) => {
            setUseFullBillDate(event.target.checked);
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
            setPaidBy(event.target.value as BillPayer | '');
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
              setResponsibleBy(event.target.value as BillPayer | '');
            }}
          >
            <option value="">{copy.splitEqually}</option>
            <option value="HENRIQUE">{copy.henriqueFull}</option>
            <option value="AMANDA">{copy.amandaFull}</option>
          </NativeSelect>
        )}
      </label>
      {hasFullBillResponsibilityMismatch && (
        <p role="alert" className="text-sm text-amber-700">
          {copy.responsibilityError}
        </p>
      )}
      <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
        <Checkbox
          checked={isPaid}
          onChange={(event) => {
            setIsPaid(event.target.checked);
          }}
        />
        {type === 'RECEIVED' ? copy.amountReceived : copy.billIsPaid}
      </label>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={editBill.isPending}>
          {copy.cancel}
        </Button>
        <Button type="submit" disabled={editBill.isPending || hasFullBillResponsibilityMismatch}>
          {editBill.isPending ? <Loader2 className="animate-spin" /> : <Save />}
          {copy.saveChanges}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function EditBillDialog({
  bill,
  open,
  language,
  onOpenChange,
}: EditBillDialogProps): React.JSX.Element {
  const copy = billsCopy[language];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{copy.editBill}</DialogTitle>
          <DialogDescription>{copy.editDescription}</DialogDescription>
        </DialogHeader>
        {open && bill && (
          <EditBillForm
            key={bill.id}
            bill={bill}
            language={language}
            onClose={() => {
              onOpenChange(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
