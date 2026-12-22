import type { Budget, BudgetItem, PrismaClient } from '../generated/prisma/client.js';
import { isoDateToUtcMidnight } from '../lib/date.js';
import { ConflictError, NotFoundError } from '../lib/errors.js';
import type { BudgetItemInput, CreateBudgetInput } from '../validators/budget-validator.js';

export interface BudgetUserSummary {
  id: string;
  username: string;
  budgets: Array<{ id: string; name: string; createdAt: Date }>;
}

export interface BudgetWithItems extends Budget {
  items: BudgetItem[];
}

export interface BudgetService {
  listUsersWithBudgets(): Promise<BudgetUserSummary[]>;
  listBudgets(ownerId: string): Promise<Budget[]>;
  createBudget(ownerId: string, input: CreateBudgetInput): Promise<Budget>;
  getBudget(budgetId: string, ownerId: string, isAdmin: boolean): Promise<BudgetWithItems>;
  updateBudget(
    budgetId: string,
    ownerId: string,
    isAdmin: boolean,
    input: CreateBudgetInput,
  ): Promise<Budget>;
  deleteBudget(budgetId: string, ownerId: string, isAdmin: boolean): Promise<void>;
  createItem(
    budgetId: string,
    ownerId: string,
    isAdmin: boolean,
    input: BudgetItemInput,
  ): Promise<BudgetItem>;
  updateItem(
    budgetId: string,
    itemId: string,
    ownerId: string,
    isAdmin: boolean,
    input: BudgetItemInput,
  ): Promise<BudgetItem>;
  deleteItem(budgetId: string, itemId: string, ownerId: string, isAdmin: boolean): Promise<void>;
}

/**
 * Budgets service encapsulating owner-scoping (non-ADMIN users only see/edit
 * their own budgets) and empty-budget deletion guards.
 */
export function createBudgetService(db: PrismaClient): BudgetService {
  function budgetScope(budgetId: string, ownerId: string, isAdmin: boolean) {
    return { id: budgetId, ...(isAdmin ? {} : { ownerId }) };
  }

  function itemScope(budgetId: string, itemId: string, ownerId: string, isAdmin: boolean) {
    return { id: itemId, budgetId, ...(isAdmin ? {} : { budget: { ownerId } }) };
  }

  return {
    listUsersWithBudgets() {
      return db.adminUser.findMany({
        where: { budgets: { some: {} } },
        select: {
          id: true,
          username: true,
          budgets: {
            orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
            select: { id: true, name: true, createdAt: true },
          },
        },
        orderBy: { username: 'asc' },
      });
    },

    listBudgets(ownerId: string) {
      return db.budget.findMany({
        where: { ownerId },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      });
    },

    createBudget(ownerId: string, input: CreateBudgetInput) {
      return db.budget.create({ data: { ...input, ownerId } });
    },

    async getBudget(budgetId: string, ownerId: string, isAdmin: boolean) {
      const budget = await db.budget.findFirst({
        where: budgetScope(budgetId, ownerId, isAdmin),
        include: { items: { orderBy: [{ itemDate: 'desc' }, { createdAt: 'desc' }] } },
      });
      if (!budget) {
        throw new NotFoundError('Budget not found');
      }
      return budget;
    },

    async updateBudget(
      budgetId: string,
      ownerId: string,
      isAdmin: boolean,
      input: CreateBudgetInput,
    ) {
      const existing = await db.budget.findFirst({
        where: budgetScope(budgetId, ownerId, isAdmin),
        select: { id: true },
      });
      if (!existing) {
        throw new NotFoundError('Budget not found');
      }
      return db.budget.update({ where: { id: budgetId }, data: input });
    },

    async deleteBudget(budgetId: string, ownerId: string, isAdmin: boolean) {
      const where = budgetScope(budgetId, ownerId, isAdmin);
      const existing = await db.budget.findFirst({
        where,
        select: { id: true, _count: { select: { items: true } } },
      });
      if (!existing) {
        throw new NotFoundError('Budget not found');
      }
      if (existing._count.items > 0) {
        throw new ConflictError('Budget must be empty before it can be deleted');
      }
      const deleted = await db.budget.deleteMany({
        where: { ...where, items: { none: {} } },
      });
      if (deleted.count === 0) {
        throw new ConflictError('Budget must be empty before it can be deleted');
      }
    },

    async createItem(
      budgetId: string,
      ownerId: string,
      isAdmin: boolean,
      input: BudgetItemInput,
    ) {
      const budget = await db.budget.findFirst({
        where: budgetScope(budgetId, ownerId, isAdmin),
        select: { id: true },
      });
      if (!budget) {
        throw new NotFoundError('Budget not found');
      }
      return db.budgetItem.create({
        data: {
          budgetId,
          value: input.value,
          itemDate: isoDateToUtcMidnight(input.itemDate),
          description: input.description || null,
          additionalInfo: input.additionalInfo || null,
          isPaid: input.isPaid,
        },
      });
    },

    async updateItem(
      budgetId: string,
      itemId: string,
      ownerId: string,
      isAdmin: boolean,
      input: BudgetItemInput,
    ) {
      const existing = await db.budgetItem.findFirst({
        where: itemScope(budgetId, itemId, ownerId, isAdmin),
        select: { id: true },
      });
      if (!existing) {
        throw new NotFoundError('Budget item not found');
      }
      return db.budgetItem.update({
        where: { id: itemId },
        data: {
          value: input.value,
          itemDate: isoDateToUtcMidnight(input.itemDate),
          description: input.description || null,
          additionalInfo: input.additionalInfo || null,
          isPaid: input.isPaid,
        },
      });
    },

    async deleteItem(budgetId: string, itemId: string, ownerId: string, isAdmin: boolean) {
      const existing = await db.budgetItem.findFirst({
        where: itemScope(budgetId, itemId, ownerId, isAdmin),
        select: { id: true },
      });
      if (!existing) {
        throw new NotFoundError('Budget item not found');
      }
      await db.budgetItem.delete({ where: { id: itemId } });
    },
  };
}
