import type { AppLanguage } from '@/i18n/language';
import { formatDateOnly } from '@/lib/format';
import type { Bill, BillType } from '@/types/bill';

export const DUPLICATE_PROMPT_TYPES = new Set<BillType>(['INTERNET', 'CONDOMINIO', 'ENERGY']);

export interface BillMonthGroup {
  key: string;
  label: string;
  bills: Bill[];
  totalCents: number;
  paidByHenriqueCents: number;
  paidByAmandaCents: number;
  equalSplitPaidByHenriqueCents: number;
  equalSplitPaidByAmandaCents: number;
  fullReimbursementBalanceCents: number;
  paidUnassignedCents: number;
}

export interface MonthSettlementSummary {
  splitDifferenceCents: number;
  settlementTwiceCents: number;
  settlementCents: number;
  payer: 'HENRIQUE' | 'AMANDA' | null;
}

/**
 * Returns the default bill month (`YYYY-MM`). During the first 10 days of a
 * month, defaults to the previous month because monthly bills are usually logged
 * after the billing period closes.
 */
export function defaultBillMonth(now: Date = new Date()): string {
  const target = new Date(now.getTime());
  if (target.getDate() <= 10) target.setMonth(target.getMonth() - 1);
  const year = target.getFullYear();
  const month = String(target.getMonth() + 1).padStart(2, '0');
  return `${String(year)}-${month}`;
}

/**
 * Groups bills by `YYYY-MM` (newest month first) and computes paid totals,
 * equal-split pools, and full-reimbursement balances in integer cents.
 */
export function groupBillsByMonth(bills: readonly Bill[], language: AppLanguage): BillMonthGroup[] {
  const groups = new Map<string, BillMonthGroup>();
  for (const bill of bills) {
    const key = bill.billDate.slice(0, 7);
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        label: formatDateOnly(`${key}-01`, language, { month: 'long', year: 'numeric' }),
        bills: [],
        totalCents: 0,
        paidByHenriqueCents: 0,
        paidByAmandaCents: 0,
        equalSplitPaidByHenriqueCents: 0,
        equalSplitPaidByAmandaCents: 0,
        fullReimbursementBalanceCents: 0,
        paidUnassignedCents: 0,
      };
      groups.set(key, group);
    }

    const amountCents = Math.round(Number(bill.amount) * 100);
    group.bills.push(bill);
    if (bill.type !== 'RECEIVED') group.totalCents += amountCents;

    if (bill.isPaid && bill.type === 'RECEIVED' && bill.paidBy === 'HENRIQUE') {
      group.equalSplitPaidByHenriqueCents -= amountCents;
    } else if (bill.isPaid && bill.type === 'RECEIVED' && bill.paidBy === 'AMANDA') {
      group.equalSplitPaidByAmandaCents -= amountCents;
    } else if (bill.isPaid && bill.type === 'RECEIVED') {
      group.paidUnassignedCents += amountCents;
    } else if (bill.isPaid && bill.paidBy === 'HENRIQUE') {
      group.paidByHenriqueCents += amountCents;
      if (bill.responsibleBy === null) group.equalSplitPaidByHenriqueCents += amountCents;
      else if (bill.responsibleBy === 'AMANDA') group.fullReimbursementBalanceCents += amountCents;
    } else if (bill.isPaid && bill.paidBy === 'AMANDA') {
      group.paidByAmandaCents += amountCents;
      if (bill.responsibleBy === null) group.equalSplitPaidByAmandaCents += amountCents;
      else if (bill.responsibleBy === 'HENRIQUE') group.fullReimbursementBalanceCents -= amountCents;
    } else if (bill.isPaid) {
      group.paidUnassignedCents += amountCents;
    }
  }

  return [...groups.values()].sort((a, b) => b.key.localeCompare(a.key));
}

/**
 * Computes the net settlement transfer between Henrique and Amanda for a month group.
 * Positive balance means Amanda pays Henrique; negative means Henrique pays Amanda.
 */
export function computeMonthSettlement(group: BillMonthGroup): MonthSettlementSummary {
  const splitDifferenceCents =
    group.equalSplitPaidByHenriqueCents - group.equalSplitPaidByAmandaCents;
  const settlementTwiceCents = splitDifferenceCents + group.fullReimbursementBalanceCents * 2;
  const settlementCents = Math.round(Math.abs(settlementTwiceCents) / 2);
  const payer = settlementTwiceCents > 0 ? 'AMANDA' : settlementTwiceCents < 0 ? 'HENRIQUE' : null;
  return { splitDifferenceCents, settlementTwiceCents, settlementCents, payer };
}
