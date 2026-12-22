import type { PrismaClient } from '../generated/prisma/client.js';
import { isoDateToUtcNoon } from '../lib/date.js';
import {
  ConflictError,
  NotFoundError,
  UnprocessableEntityError,
} from '../lib/errors.js';
import type {
  CreateOrderInput,
  UpdateOrderInput,
  OrderRecord,
  OrderType,
  OrderWithTicker,
  ComputedPosition,
} from '../types/order.js';
import { createWeightedAverageCalculator } from './weighted-average-calculator.js';
import type { OrderEntry } from './weighted-average-calculator.js';

/**
 * Converts a Prisma Order record to the plain OrderRecord shape.
 * Decimal fields are serialised to strings; dates to ISO strings.
 */
function toOrderRecord(record: {
  id: string;
  investmentId: string;
  type: OrderType;
  quantity: { toString(): string };
  price: { toString(): string };
  contractedRate?: { toString(): string } | null;
  code?: string | null;
  maturityDate?: Date | null;
  averagePriceAtSell?: { toString(): string } | null;
  orderDate: Date;
  createdAt: Date;
  updatedAt: Date;
}): OrderRecord {
  return {
    id: record.id,
    investmentId: record.investmentId,
    type: record.type,
    quantity: record.quantity.toString(),
    price: record.price.toString(),
    contractedRate: record.contractedRate ? record.contractedRate.toString() : null,
    code: record.code ?? null,
    maturityDate: record.maturityDate ? record.maturityDate.toISOString().slice(0, 10) : null,
    averagePriceAtSell: record.averagePriceAtSell ? record.averagePriceAtSell.toString() : null,
    // orderDate is stored as date-only; slice to YYYY-MM-DD
    orderDate: record.orderDate.toISOString().slice(0, 10),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

function normalizeOptionalCode(code: string | null | undefined): string | null | undefined {
  if (code === undefined) return undefined;
  if (code === null) return null;
  const trimmed = code.trim();
  return trimmed.length === 0 ? null : trimmed.toUpperCase();
}

function hasNegativePosition(entries: readonly OrderEntry[]): boolean {
  let runningQuantity = 0;
  for (const entry of entries) {
    if (entry.type === 'BUY' || entry.type === 'BONUS') {
      runningQuantity += entry.quantity;
    } else if (entry.type === 'SPLIT') {
      runningQuantity *= entry.quantity;
    } else {
      runningQuantity -= entry.quantity;
      if (runningQuantity < 0) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Order service — all order-related database access goes through here.
 * Multi-step invariants (position integrity + target quantity consumption)
 * execute atomically inside `db.$transaction(...)` with in-memory validation
 * prior to writes (no manual compensating rollbacks).
 */
export function createOrderService(db: PrismaClient) {
  const calculator = createWeightedAverageCalculator();

  return {
    /**
     * Verifies the investment exists and is active, checks SELL does not exceed
     * current position, persists the order and consumes planned target quantity
     * atomically in a transaction, and returns the updated computed position.
     */
    async createOrder(
      investmentId: string,
      input: CreateOrderInput,
    ): Promise<ComputedPosition> {
      return db.$transaction(async (tx) => {
        const investment = await tx.investment.findUnique({ where: { id: investmentId } });
        if (!investment) {
          throw new NotFoundError(`Investment with id "${investmentId}" not found`);
        }
        if (investment.archivedAt !== null) {
          throw new ConflictError(`Investment "${investment.ticker}" is already archived`);
        }

        const existingOrders = await tx.order.findMany({
          where: { investmentId },
          orderBy: [{ orderDate: 'asc' }, { createdAt: 'asc' }],
        });

        const existingEntries: OrderEntry[] = existingOrders.map((o) => ({
          type: o.type as OrderType,
          quantity: o.quantity.toNumber(),
          price: o.price.toNumber(),
        }));

        let averagePriceAtSell: number | null = null;
        if (input.type === 'SELL') {
          const currentPosition = calculator.computePosition(existingEntries);
          if (input.quantity > currentPosition.quantity) {
            throw new UnprocessableEntityError(
              `Sell quantity (${String(input.quantity)}) exceeds available position (${String(currentPosition.quantity)})`,
            );
          }
          // Auto-populate PM snapshot — use caller-supplied value if provided, otherwise computed.
          averagePriceAtSell = input.averagePriceAtSell ?? currentPosition.averagePrice;
        }

        const normalizedCode = normalizeOptionalCode(input.code) ?? null;

        await tx.order.create({
          data: {
            investmentId,
            type: input.type,
            quantity: input.quantity,
            price: input.price,
            contractedRate: input.contractedRate ?? null,
            code: normalizedCode,
            maturityDate: input.maturityDate ? isoDateToUtcNoon(input.maturityDate) : null,
            averagePriceAtSell,
            // Noon UTC avoids timezone drift on @db.Date columns.
            orderDate: isoDateToUtcNoon(input.orderDate),
          },
        });

        if (input.type === 'BUY' && investment.targetBuyQuantity !== null) {
          const remainingTargetBuyQuantity = Math.max(
            0,
            investment.targetBuyQuantity.toNumber() - input.quantity,
          );
          await tx.investment.update({
            where: { id: investmentId },
            data: { targetBuyQuantity: remainingTargetBuyQuantity },
          });
        }

        if (input.type === 'SELL' && investment.targetSellQuantity !== null) {
          const remainingTargetSellQuantity = Math.max(
            0,
            investment.targetSellQuantity.toNumber() - input.quantity,
          );
          await tx.investment.update({
            where: { id: investmentId },
            data: { targetSellQuantity: remainingTargetSellQuantity },
          });
        }

        const allOrders = await tx.order.findMany({
          where: { investmentId },
          orderBy: [{ orderDate: 'asc' }, { createdAt: 'asc' }],
        });

        const updatedPosition = calculator.computePosition(
          allOrders.map((o) => ({
            type: o.type as OrderType,
            quantity: o.quantity.toNumber(),
            price: o.price.toNumber(),
          })),
        );

        return {
          quantity: updatedPosition.quantity.toString(),
          averagePrice: updatedPosition.averagePrice.toString(),
        };
      });
    },

    /**
     * Fetches all orders for an investment, sorted by orderDate DESC then createdAt DESC.
     */
    async listOrders(investmentId: string): Promise<OrderRecord[]> {
      const orders = await db.order.findMany({
        where: { investmentId },
        orderBy: [{ orderDate: 'desc' }, { createdAt: 'desc' }],
      });

      return orders.map(toOrderRecord);
    },

    /**
     * Fetches all orders across all investments, enriched with the display name.
     */
    async listAllOrders(): Promise<OrderWithTicker[]> {
      const orders = await db.order.findMany({
        include: {
          investment: {
            select: {
              ticker: true,
              displayName: true,
              sector: true,
              treasuryProduct: { select: { name: true } },
            },
          },
        },
        orderBy: [{ orderDate: 'desc' }, { createdAt: 'desc' }],
      });

      return orders.map((o) => ({
        ...toOrderRecord(o),
        ticker: o.investment.displayName ?? o.investment.treasuryProduct?.name ?? o.investment.ticker,
        sector: o.investment.sector,
      }));
    },

    /**
     * Updates an existing order inside a transaction, validating chronological SELL
     * integrity in-memory before writing (no compensating rollback).
     */
    async updateOrder(
      investmentId: string,
      orderId: string,
      input: UpdateOrderInput,
    ): Promise<ComputedPosition> {
      return db.$transaction(async (tx) => {
        const order = await tx.order.findUnique({ where: { id: orderId } });
        if (!order || order.investmentId !== investmentId) {
          throw new NotFoundError(`Order with id "${orderId}" not found for this investment`);
        }

        const investment = await tx.investment.findUnique({ where: { id: investmentId } });
        if (!investment) {
          throw new NotFoundError(`Investment with id "${investmentId}" not found`);
        }
        if (investment.archivedAt !== null) {
          throw new ConflictError(`Investment "${investment.ticker}" is already archived`);
        }

        const existingOrders = await tx.order.findMany({
          where: { investmentId },
          orderBy: [{ orderDate: 'asc' }, { createdAt: 'asc' }],
        });

        const nextOrderDateIso = input.orderDate ?? order.orderDate.toISOString().slice(0, 10);
        const simulated = existingOrders
          .map((o) => {
            if (o.id === orderId) {
              return {
                type: (input.type ?? o.type) as OrderType,
                quantity: input.quantity ?? o.quantity.toNumber(),
                price: input.price ?? o.price.toNumber(),
                orderDateIso: nextOrderDateIso,
                createdAtMs: o.createdAt.getTime(),
              };
            }
            return {
              type: o.type as OrderType,
              quantity: o.quantity.toNumber(),
              price: o.price.toNumber(),
              orderDateIso: o.orderDate.toISOString().slice(0, 10),
              createdAtMs: o.createdAt.getTime(),
            };
          })
          .sort((a, b) => {
            if (a.orderDateIso !== b.orderDateIso) {
              return a.orderDateIso.localeCompare(b.orderDateIso);
            }
            return a.createdAtMs - b.createdAtMs;
          });

        if (hasNegativePosition(simulated)) {
          throw new UnprocessableEntityError(
            'This edit would result in a negative position. A SELL order exceeds the available quantity at that point in time.',
          );
        }

        const normalizedCode = normalizeOptionalCode(input.code);

        await tx.order.update({
          where: { id: orderId },
          data: {
            ...(input.type !== undefined && { type: input.type }),
            ...(input.quantity !== undefined && { quantity: input.quantity }),
            ...(input.price !== undefined && { price: input.price }),
            ...(input.contractedRate !== undefined && { contractedRate: input.contractedRate }),
            ...(normalizedCode !== undefined && { code: normalizedCode }),
            ...(input.maturityDate !== undefined && {
              maturityDate: input.maturityDate ? isoDateToUtcNoon(input.maturityDate) : null,
            }),
            ...(input.averagePriceAtSell !== undefined && {
              averagePriceAtSell: input.averagePriceAtSell,
            }),
            ...(input.orderDate !== undefined && {
              orderDate: isoDateToUtcNoon(input.orderDate),
            }),
          },
        });

        const updatedPosition = calculator.computePosition(simulated);
        return {
          quantity: updatedPosition.quantity.toString(),
          averagePrice: updatedPosition.averagePrice.toString(),
        };
      });
    },

    /**
     * Deletes an existing order inside a transaction after confirming remaining
     * orders never produce a negative position.
     */
    async deleteOrder(
      investmentId: string,
      orderId: string,
    ): Promise<ComputedPosition> {
      return db.$transaction(async (tx) => {
        const order = await tx.order.findUnique({ where: { id: orderId } });
        if (!order || order.investmentId !== investmentId) {
          throw new NotFoundError(`Order with id "${orderId}" not found for this investment`);
        }

        const investment = await tx.investment.findUnique({ where: { id: investmentId } });
        if (!investment) {
          throw new NotFoundError(`Investment with id "${investmentId}" not found`);
        }
        if (investment.archivedAt !== null) {
          throw new ConflictError(`Investment "${investment.ticker}" is already archived`);
        }

        const allOrders = await tx.order.findMany({
          where: { investmentId },
          orderBy: [{ orderDate: 'asc' }, { createdAt: 'asc' }],
        });

        const remainingEntries: OrderEntry[] = allOrders
          .filter((o) => o.id !== orderId)
          .map((o) => ({
            type: o.type as OrderType,
            quantity: o.quantity.toNumber(),
            price: o.price.toNumber(),
          }));

        if (hasNegativePosition(remainingEntries)) {
          throw new UnprocessableEntityError(
            'Cannot delete this order: a later SELL order would exceed the available position.',
          );
        }

        await tx.order.delete({ where: { id: orderId } });

        const updatedPosition = calculator.computePosition(remainingEntries);
        return {
          quantity: updatedPosition.quantity.toString(),
          averagePrice: updatedPosition.averagePrice.toString(),
        };
      });
    },
  };
}

export type OrderService = ReturnType<typeof createOrderService>;
