import type {
  Bill,
  BillMonthSettlement,
  Prisma,
  PrismaClient,
} from '../generated/prisma/client.js';
import { isoDateToUtcMidnight } from '../lib/date.js';
import { NotFoundError } from '../lib/errors.js';
import type { BillMutationInput } from '../validators/bill-validator.js';

function monthForDate(date: Date): string {
  return date.toISOString().slice(0, 7);
}

function lastDayOfBillMonth(month: string): Date {
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7));
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return isoDateToUtcMidnight(`${month}-${String(lastDay).padStart(2, '0')}`);
}

async function resetSettlement(tx: Prisma.TransactionClient, month: string): Promise<void> {
  await tx.billMonthSettlement.updateMany({
    where: { month, settlementPaid: true },
    data: { settlementPaid: false },
  });
}

function buildBillData(input: BillMutationInput) {
  return {
    amount: input.amount,
    type: input.type,
    detail: input.type === 'OTHER' || input.type === 'RECEIVED' ? input.detail || null : null,
    billDate: input.billDate
      ? isoDateToUtcMidnight(input.billDate)
      : lastDayOfBillMonth(input.billMonth),
    paidBy: input.paidBy ?? null,
    responsibleBy: input.type === 'RECEIVED' ? null : (input.responsibleBy ?? null),
    isPaid: input.isPaid,
  };
}

export interface BillService {
  listBills(): Promise<Bill[]>;
  listSettlements(): Promise<BillMonthSettlement[]>;
  upsertSettlement(month: string, settlementPaid: boolean): Promise<BillMonthSettlement>;
  createBill(input: BillMutationInput): Promise<Bill>;
  updateBill(id: string, input: BillMutationInput): Promise<Bill>;
  deleteBill(id: string): Promise<void>;
  updatePaid(id: string, isPaid: boolean): Promise<Bill>;
}

/**
 * Bills Control service. Every mutation that modifies a bill runs atomically
 * with the affected month settlement reset inside `db.$transaction(...)`.
 */
export function createBillService(db: PrismaClient): BillService {
  return {
    listBills() {
      return db.bill.findMany({
        orderBy: [{ billDate: 'desc' }, { createdAt: 'desc' }],
      });
    },

    listSettlements() {
      return db.billMonthSettlement.findMany({
        orderBy: { month: 'desc' },
      });
    },

    upsertSettlement(month: string, settlementPaid: boolean) {
      return db.billMonthSettlement.upsert({
        where: { month },
        create: { month, settlementPaid },
        update: { settlementPaid },
      });
    },

    createBill(input: BillMutationInput) {
      return db.$transaction(async (tx) => {
        const bill = await tx.bill.create({ data: buildBillData(input) });
        await resetSettlement(tx, monthForDate(bill.billDate));
        return bill;
      });
    },

    updateBill(id: string, input: BillMutationInput) {
      return db.$transaction(async (tx) => {
        const existing = await tx.bill.findUnique({ where: { id } });
        if (!existing) {
          throw new NotFoundError('Bill not found');
        }
        const bill = await tx.bill.update({
          where: { id },
          data: buildBillData(input),
        });
        const oldMonth = monthForDate(existing.billDate);
        const newMonth = monthForDate(bill.billDate);
        await resetSettlement(tx, oldMonth);
        if (newMonth !== oldMonth) {
          await resetSettlement(tx, newMonth);
        }
        return bill;
      });
    },

    deleteBill(id: string) {
      return db.$transaction(async (tx) => {
        const existing = await tx.bill.findUnique({ where: { id } });
        if (!existing) {
          throw new NotFoundError('Bill not found');
        }
        await tx.bill.delete({ where: { id } });
        await resetSettlement(tx, monthForDate(existing.billDate));
      });
    },

    updatePaid(id: string, isPaid: boolean) {
      return db.$transaction(async (tx) => {
        const existing = await tx.bill.findUnique({ where: { id } });
        if (!existing) {
          throw new NotFoundError('Bill not found');
        }
        const bill = await tx.bill.update({
          where: { id },
          data: { isPaid },
        });
        await resetSettlement(tx, monthForDate(bill.billDate));
        return bill;
      });
    },
  };
}
