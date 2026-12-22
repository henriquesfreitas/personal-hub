import React, { useRef, useState } from 'react';
import { Link } from 'react-router';
import { ArrowLeft, Check, Copy, Loader2, Pencil, Receipt, RotateCw, Trash2 } from 'lucide-react';
import { AppHeader } from '@/components/AppHeader';
import { AddBillForm } from '@/components/AddBillForm';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { EditBillDialog } from '@/components/EditBillDialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  useBillSettlements,
  useBills,
  useCreateBill,
  useDeleteBill,
  useSetBillMonthSettlementPaid,
  useUpdateBillPaid,
} from '@/hooks/useBills';
import type { Bill, BillPayer, BillType, CreateBillData } from '@/types/bill';
import { useAuth } from '@/contexts/auth-context';
import { useLanguage } from '@/contexts/language-context';
import {
  DUPLICATE_PROMPT_TYPES,
  computeMonthSettlement,
  defaultBillMonth,
  groupBillsByMonth,
} from '@/lib/bills-settlement';
import { formatCurrency, formatDateOnly } from '@/lib/format';
import { toast } from 'sonner';
import { billsCopy, type BillsLanguage } from '@/i18n/bills';

function formatBillDate(value: string, language: BillsLanguage): string {
  return formatDateOnly(value, language, { month: 'long', year: 'numeric' });
}

function formatFullBillDate(value: string, language: BillsLanguage): string {
  return formatDateOnly(value, language, { day: 'numeric', month: 'long', year: 'numeric' });
}

function formatAmount(value: string, language: BillsLanguage): string {
  return formatCurrency(Number(value), language);
}

function formatCents(cents: number, language: BillsLanguage): string {
  return formatCurrency(cents / 100, language);
}

function payerName(payer: BillPayer | null): string {
  if (payer === 'HENRIQUE') return 'Henrique';
  if (payer === 'AMANDA') return 'Amanda';
  return '-';
}

function billResponsibilityName(responsibleBy: BillPayer | null, language: BillsLanguage): string {
  const copy = billsCopy[language];
  return responsibleBy ? `${copy.payerNames[responsibleBy]} ${copy.fullBill}` : copy.splitEqually;
}

function billTypeName(type: BillType, language: BillsLanguage): string {
  return billsCopy[language].typeNames[type];
}

export function BillsControlPage(): React.JSX.Element {
  const { data: bills = [], isLoading, isError, refetch } = useBills();
  const { data: settlements = [], isLoading: settlementsLoading } = useBillSettlements();
  const createBill = useCreateBill();
  const updatePaid = useUpdateBillPaid();
  const removeBill = useDeleteBill();
  const setMonthSettlementPaid = useSetBillMonthSettlementPaid();
  const { admin } = useAuth();
  const { language } = useLanguage();
  const copy = billsCopy[language];
  const [amount, setAmount] = useState('');
  const [type, setType] = useState<BillType | ''>('');
  const [detail, setDetail] = useState('');
  const [billMonth, setBillMonth] = useState(defaultBillMonth);
  const [useFullBillDate, setUseFullBillDate] = useState(false);
  const [billDate, setBillDate] = useState(() => `${defaultBillMonth()}-01`);
  const [paidBy, setPaidBy] = useState<BillPayer | ''>('');
  const [responsibleBy, setResponsibleBy] = useState<BillPayer | ''>('');
  const [isPaid, setIsPaid] = useState(true);
  const [formError, setFormError] = useState('');
  const [billToEdit, setBillToEdit] = useState<Bill | null>(null);
  const [billToDelete, setBillToDelete] = useState<Bill | null>(null);
  const [duplicateBillConfirmation, setDuplicateBillConfirmation] = useState<CreateBillData | null>(null);
  const [replicatingBillId, setReplicatingBillId] = useState<string | null>(null);
  const hasFullBillResponsibilityMismatch =
    type !== 'RECEIVED' && responsibleBy !== '' && (!paidBy || paidBy === responsibleBy);
  const addBillFormRef = useRef<HTMLElement | null>(null);
  const monthGroups = groupBillsByMonth(bills, language);
  const settlementPaidByMonth = new Map(
    settlements.map((settlement) => [settlement.month, settlement.settlementPaid]),
  );

  function replicateBill(bill: Bill): void {
    setAmount(String(Number(bill.amount)));
    setType(bill.type);
    setDetail(bill.detail ?? '');
    setBillMonth(defaultBillMonth());
    setUseFullBillDate(false);
    setBillDate(`${defaultBillMonth()}-01`);
    setPaidBy(bill.paidBy ?? '');
    setResponsibleBy(bill.responsibleBy ?? '');
    setIsPaid(bill.isPaid);
    setFormError('');
    setReplicatingBillId(bill.id);
    requestAnimationFrame(() => addBillFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  function confirmDelete(): void {
    if (!billToDelete) return;
    removeBill.mutate(billToDelete.id, {
      onSuccess: () => {
        toast.success(copy.billDeleted);
        setBillToDelete(null);
      },
      onError: () => {
        toast.error(copy.deleteError);
      },
    });
  }

  async function saveBill(data: CreateBillData): Promise<void> {
    try {
      await createBill.mutateAsync(data);
      setAmount('');
      setType('');
      setDetail('');
      setBillMonth(defaultBillMonth());
      setUseFullBillDate(false);
      setBillDate(`${defaultBillMonth()}-01`);
      setPaidBy('');
      setResponsibleBy('');
      setIsPaid(true);
      setReplicatingBillId(null);
    } catch {
      setFormError(copy.saveError);
    }
  }

  async function handleSubmit(event: React.SyntheticEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setFormError('');
    if (hasFullBillResponsibilityMismatch) {
      setFormError(copy.responsibilityError);
      return;
    }
    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setFormError(
        language === 'pt'
          ? 'Informe um valor maior que zero.'
          : 'Enter an amount greater than zero.',
      );
      return;
    }
    if (!type) {
      setFormError(
        language === 'pt' ? 'Selecione o tipo da conta.' : 'Select a bill type.',
      );
      return;
    }
    const selectedMonth = useFullBillDate ? billDate.slice(0, 7) : billMonth;
    const data: CreateBillData = {
      amount: parsedAmount,
      type,
      detail: type === 'OTHER' || type === 'RECEIVED' ? detail.trim() || null : null,
      billMonth: selectedMonth,
      ...(useFullBillDate ? { billDate } : {}),
      paidBy: paidBy || null,
      responsibleBy: type === 'RECEIVED' ? null : responsibleBy || null,
      isPaid,
    };
    const isDuplicate = bills.some(
      (bill) => bill.type === type && bill.billDate.slice(0, 7) === selectedMonth,
    );
    if (DUPLICATE_PROMPT_TYPES.has(type) && isDuplicate) {
      setDuplicateBillConfirmation(data);
      return;
    }
    await saveBill(data);
  }

  function confirmDuplicateAdd(): void {
    if (!duplicateBillConfirmation) return;
    const data = duplicateBillConfirmation;
    setDuplicateBillConfirmation(null);
    void saveBill(data);
  }

  return (
    <div lang={language === 'pt' ? 'pt-BR' : 'en'} className="min-h-screen w-full max-w-full overflow-x-clip bg-background">
      <AppHeader activePage="bills-control" />

      <main className="container mx-auto px-4 py-6 sm:py-8">
        {admin?.permissions.includes('INVESTMENTS') && (
          <Link to="/" className="mb-5 inline-flex items-center gap-2 text-sm font-medium text-primary hover:underline">
            <ArrowLeft className="h-4 w-4" /> {copy.backToInvestments}
          </Link>
        )}

        <AddBillForm
          sectionRef={addBillFormRef}
          language={language}
          replicatingBillId={replicatingBillId}
          isLoading={isLoading}
          isSubmitting={createBill.isPending}
          amount={amount}
          onAmountChange={setAmount}
          type={type}
          onTypeChange={setType}
          detail={detail}
          onDetailChange={setDetail}
          billMonth={billMonth}
          onBillMonthChange={setBillMonth}
          useFullBillDate={useFullBillDate}
          onUseFullBillDateChange={setUseFullBillDate}
          billDate={billDate}
          onBillDateChange={setBillDate}
          paidBy={paidBy}
          onPaidByChange={setPaidBy}
          responsibleBy={responsibleBy}
          onResponsibleByChange={setResponsibleBy}
          isPaid={isPaid}
          onIsPaidChange={setIsPaid}
          hasFullBillResponsibilityMismatch={hasFullBillResponsibilityMismatch}
          formError={formError}
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
        />

        <section className="rounded-xl border bg-card p-4 shadow-sm sm:p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-semibold">{copy.bills}</h2>
              <p className="text-sm text-muted-foreground">
                {bills.length} {bills.length === 1 ? copy.billRecorded : copy.billsRecorded}
              </p>
            </div>
            {isError && (
              <Button type="button" variant="outline" size="sm" onClick={() => { void refetch(); }}>
                <RotateCw className="h-4 w-4" /> {copy.retry}
              </Button>
            )}
          </div>

          {isLoading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" />
              {copy.loadingBills}
            </div>
          ) : isError ? (
            <p role="alert" className="py-8 text-center text-sm text-destructive">
              {copy.loadError}
            </p>
          ) : monthGroups.length === 0 ? (
            <div className="rounded-lg border border-dashed px-4 py-10 text-center">
              <Receipt className="mx-auto mb-2 h-7 w-7 text-muted-foreground" />
              <p className="font-medium">{copy.noBills}</p>
              <p className="mt-1 text-sm text-muted-foreground">{copy.billsWillAppear}</p>
            </div>
          ) : (
            <div className="space-y-6">
              {monthGroups.map((group) => {
                const { settlementTwiceCents, settlementCents, payer } = computeMonthSettlement(group);
                const settlementPaid = settlementPaidByMonth.get(group.key) ?? false;
                let settlementText: string = copy.noPaymentDue;
                if (payer === 'AMANDA') {
                  settlementText =
                    language === 'pt'
                      ? `Amanda paga ${formatCents(settlementCents, language)} a Henrique pelo acerto das contas pagas.`
                      : `Amanda pays Henrique ${formatCents(settlementCents, language)} to balance paid bills.`;
                } else if (payer === 'HENRIQUE') {
                  settlementText =
                    language === 'pt'
                      ? `Henrique paga ${formatCents(settlementCents, language)} a Amanda pelo acerto das contas pagas.`
                      : `Henrique pays Amanda ${formatCents(settlementCents, language)} to balance paid bills.`;
                }

                return (
                  <section
                    key={group.key}
                    className={`overflow-hidden rounded-xl border ${settlementPaid ? 'border-emerald-300 dark:border-emerald-800' : ''}`}
                  >
                    <div
                      className={`border-b p-4 sm:p-5 ${settlementPaid ? 'bg-emerald-50 dark:bg-emerald-950/30' : 'bg-muted/50'}`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-lg font-semibold capitalize">{group.label}</h3>
                        {settlementPaid && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-medium text-emerald-800 dark:bg-emerald-900 dark:text-emerald-100">
                            <Check className="h-3.5 w-3.5" />
                            {copy.settlementPaid}
                          </span>
                        )}
                      </div>
                      <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
                        <SummaryAmount label={copy.monthlyTotal} value={formatCents(group.totalCents, language)} />
                        <SummaryAmount label={copy.paidByHenrique} value={formatCents(group.paidByHenriqueCents, language)} />
                        <SummaryAmount label={copy.paidByAmanda} value={formatCents(group.paidByAmandaCents, language)} />
                        <div
                          className={`rounded-lg border p-3 ${
                            settlementPaid
                              ? 'border-emerald-300 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/40'
                              : 'bg-card'
                          }`}
                        >
                          <p className="text-xs text-muted-foreground">{copy.settlement}</p>
                          <p className="mt-1 text-sm font-semibold">{settlementText}</p>
                          {settlementTwiceCents !== 0 && (
                            <label className="mt-2 flex cursor-pointer items-center gap-2 text-sm">
                              <Checkbox
                                aria-label={`${group.label} ${copy.settlementPaid.toLowerCase()}`}
                                checked={settlementPaid}
                                disabled={settlementsLoading || setMonthSettlementPaid.isPending}
                                onChange={(event) => {
                                  setMonthSettlementPaid.mutate(
                                    { month: group.key, settlementPaid: event.target.checked },
                                    {
                                      onError: () => {
                                        toast.error(copy.settlementError);
                                      },
                                    },
                                  );
                                }}
                              />
                              {copy.settlementPaid}
                            </label>
                          )}
                        </div>
                      </div>
                      <p className="mt-3 text-xs text-muted-foreground">{copy.settlementDescription}</p>
                      {group.paidUnassignedCents > 0 && (
                        <p className="mt-1 text-xs text-amber-700">
                          {formatCents(group.paidUnassignedCents, language)} {copy.payerMissing}
                        </p>
                      )}
                    </div>
                    <div className="grid gap-3 p-3 md:hidden">
                      {group.bills.map((bill) => (
                        <article key={bill.id} className="min-w-0 rounded-lg border p-4">
                          <div className="flex min-w-0 items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="text-lg font-semibold">{formatAmount(bill.amount, language)}</p>
                              <p className="mt-1 text-sm text-muted-foreground">
                                {formatFullBillDate(bill.billDate, language)}
                              </p>
                            </div>
                            <PaidToggle
                              billId={bill.id}
                              isPaid={bill.isPaid}
                              pending={updatePaid.isPending}
                              onChange={(next) => {
                                updatePaid.mutate({ id: bill.id, isPaid: next });
                              }}
                              copy={copy}
                              type={bill.type}
                            />
                          </div>
                          <div className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
                            <p>
                              <span className="text-muted-foreground">{copy.typeLabel}</span>{' '}
                              {billTypeName(bill.type, language)}
                            </p>
                            <p>
                              <span className="text-muted-foreground">
                                {bill.type === 'RECEIVED' ? copy.whoReceivedLabel : copy.paidByLabel}
                              </span>{' '}
                              {payerName(bill.paidBy)}
                            </p>
                            <p>
                              <span className="text-muted-foreground">{copy.responsibilityLabel}</span>{' '}
                              {billResponsibilityName(bill.responsibleBy, language)}
                            </p>
                          </div>
                          {bill.detail && (
                            <p className="mt-1 break-words text-sm">
                              <span className="text-muted-foreground">{copy.detailsLabel}</span> {bill.detail}
                            </p>
                          )}
                          <div className="mt-3 grid grid-cols-3 gap-2 border-t pt-3">
                            <Button type="button" size="sm" variant="outline" className="w-full min-w-0 flex-col gap-1 px-1 py-2 text-xs" onClick={() => { replicateBill(bill); }} aria-label={`${copy.replicate} ${formatAmount(bill.amount, language)}`}>
                              <Copy className="h-4 w-4" />
                              {copy.replicate}
                            </Button>
                            <Button type="button" size="sm" variant="outline" className="w-full min-w-0 flex-col gap-1 px-1 py-2 text-xs" onClick={() => { setBillToEdit(bill); }} aria-label={`${copy.edit} ${formatAmount(bill.amount, language)}`}>
                              <Pencil className="h-4 w-4" />
                              {copy.edit}
                            </Button>
                            <Button type="button" size="sm" variant="destructive" className="w-full min-w-0 flex-col gap-1 px-1 py-2 text-xs" onClick={() => { setBillToDelete(bill); }} aria-label={`${copy.delete} ${formatAmount(bill.amount, language)}`}>
                              <Trash2 className="h-4 w-4" />
                              {copy.delete}
                            </Button>
                          </div>
                        </article>
                      ))}
                    </div>
                    <div className="hidden overflow-x-auto md:block">
                      <table className="w-full min-w-[620px] text-left text-sm">
                        <thead>
                          <tr className="border-b text-muted-foreground">
                            <th className="px-3 py-3 font-medium">{copy.monthColumn}</th>
                            <th className="px-3 py-3 font-medium">{copy.amountColumn}</th>
                            <th className="px-3 py-3 font-medium">{copy.typeColumn}</th>
                            <th className="px-3 py-3 font-medium">{copy.paidByColumn}</th>
                            <th className="px-3 py-3 font-medium">{copy.responsibilityColumn}</th>
                            <th className="px-3 py-3 font-medium">{copy.statusColumn}</th>
                            <th className="px-3 py-3 font-medium">{copy.actionsColumn}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {group.bills.map((bill) => (
                            <tr key={bill.id} className="border-b last:border-0">
                              <td className="px-3 py-3">{formatFullBillDate(bill.billDate, language)}</td>
                              <td className="px-3 py-3 font-semibold">{formatAmount(bill.amount, language)}</td>
                              <td className="px-3 py-3">
                                {billTypeName(bill.type, language)}
                                {bill.detail && <span className="block text-xs text-muted-foreground">{bill.detail}</span>}
                              </td>
                              <td className="px-3 py-3">
                                <span className="sr-only">
                                  {bill.type === 'RECEIVED' ? copy.whoReceivedLabel : copy.paidByLabel}
                                </span>
                                {payerName(bill.paidBy)}
                              </td>
                              <td className="px-3 py-3">{billResponsibilityName(bill.responsibleBy, language)}</td>
                              <td className="px-3 py-3">
                                <PaidToggle
                                  billId={bill.id}
                                  isPaid={bill.isPaid}
                                  pending={updatePaid.isPending}
                                  onChange={(next) => {
                                    updatePaid.mutate({ id: bill.id, isPaid: next });
                                  }}
                                  copy={copy}
                                  type={bill.type}
                                />
                              </td>
                              <td className="px-3 py-3">
                                <div className="flex gap-2">
                                  <Button type="button" size="sm" variant="outline" onClick={() => { replicateBill(bill); }} aria-label={`${copy.replicate} ${formatAmount(bill.amount, language)}`}>
                                    <Copy />
                                  </Button>
                                  <Button type="button" size="sm" variant="outline" onClick={() => { setBillToEdit(bill); }} aria-label={`${copy.edit} ${formatAmount(bill.amount, language)}`}>
                                    <Pencil />
                                  </Button>
                                  <Button type="button" size="sm" variant="destructive" onClick={() => { setBillToDelete(bill); }} aria-label={`${copy.delete} ${formatAmount(bill.amount, language)}`}>
                                    <Trash2 />
                                  </Button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </section>
      </main>
      <EditBillDialog
        bill={billToEdit}
        open={billToEdit !== null}
        language={language}
        onOpenChange={(open) => {
          if (!open) setBillToEdit(null);
        }}
      />
      <ConfirmDialog
        open={duplicateBillConfirmation !== null}
        onOpenChange={(open) => {
          if (!open) setDuplicateBillConfirmation(null);
        }}
        title={copy.duplicateTitle}
        description={
          duplicateBillConfirmation
            ? copy.duplicateMessage(
                billTypeName(duplicateBillConfirmation.type, language),
                formatBillDate(`${duplicateBillConfirmation.billMonth}-01`, language),
              )
            : null
        }
        cancelLabel={copy.duplicateCancel}
        confirmLabel={copy.addAnyway}
        pendingLabel={copy.adding}
        isPending={createBill.isPending}
        onConfirm={confirmDuplicateAdd}
      />
      <ConfirmDialog
        open={billToDelete !== null}
        onOpenChange={(open) => {
          if (!open) setBillToDelete(null);
        }}
        title={copy.deleteTitle}
        description={
          billToDelete
            ? copy.deleteDescription(
                formatAmount(billToDelete.amount, language),
                formatBillDate(billToDelete.billDate, language),
              )
            : null
        }
        cancelLabel={copy.duplicateCancel}
        confirmLabel={copy.deleteBill}
        pendingLabel={copy.deleting}
        isPending={removeBill.isPending}
        destructive
        onConfirm={confirmDelete}
      />
    </div>
  );
}

interface PaidToggleProps {
  billId: string;
  isPaid: boolean;
  pending: boolean;
  onChange: (isPaid: boolean) => void;
  copy: (typeof billsCopy)[BillsLanguage];
  type: BillType;
}

function PaidToggle({ billId, isPaid, pending, onChange, copy, type }: PaidToggleProps): React.JSX.Element {
  const paidLabel = type === 'RECEIVED' ? copy.receivedStatus : copy.paid;
  const unpaidLabel = type === 'RECEIVED' ? copy.notReceivedStatus : copy.unpaid;
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 whitespace-nowrap">
      <Checkbox
        aria-label={`${copy.billsControl} ${billId} ${(isPaid ? paidLabel : unpaidLabel).toLowerCase()}`}
        checked={isPaid}
        disabled={pending}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
      <span className={isPaid ? 'font-medium text-emerald-700' : 'text-muted-foreground'}>
        {isPaid ? paidLabel : unpaidLabel}
      </span>
    </label>
  );
}

function SummaryAmount({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <div className="rounded-lg border bg-card p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 font-semibold">{value}</p>
    </div>
  );
}
