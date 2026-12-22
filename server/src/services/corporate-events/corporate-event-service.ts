import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type {
  ApproveCorporateEventInput,
  CorporateEventAppliedAction,
  CorporateEventCheckRunRecord,
  CorporateEventRecord,
  CorporateEventStatus,
} from '../../types/corporate-event.js';
import type { OrderType } from '../../types/order.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../lib/errors.js';
import {
  parseCorporateEventSuggestedAction,
} from '../../validators/corporate-event-validator.js';
import {
  createWeightedAverageCalculator,
  type OrderEntry,
} from '../weighted-average-calculator.js';
import { recoverStaleCorporateEventRuns } from './corporate-event-sync-service.js';

const calculator = createWeightedAverageCalculator();

export class CorporateEventNotFoundError extends NotFoundError {
  constructor(message: string) {
    super(message);
    this.name = 'CorporateEventNotFoundError';
  }
}

export class CorporateEventConflictError extends ConflictError {
  constructor(message: string) {
    super(message);
    this.name = 'CorporateEventConflictError';
  }
}

export class CorporateEventValidationError extends BadRequestError {
  override readonly details: Record<string, string[]>;

  constructor(message: string, details: Record<string, string[]> = {}) {
    super(message, details);
    this.name = 'CorporateEventValidationError';
    this.details = details;
  }
}

function round8(value: number): number {
  return Math.round(value * 1e8) / 1e8;
}

type EventRowWithInvestment = Prisma.CorporateEventGetPayload<{
  include: {
    investment: {
      include: {
        orders: {
          orderBy: [{ orderDate: 'asc' }, { createdAt: 'asc' }];
        };
      };
    };
  };
}>;

const includeInvestmentWithOrders = {
  investment: {
    include: {
      orders: {
        orderBy: [{ orderDate: 'asc' as const }, { createdAt: 'asc' as const }],
      },
    },
  },
};

function toEventRecord(row: EventRowWithInvestment): CorporateEventRecord {
  const entries: OrderEntry[] = row.investment.orders.map((o) => ({
    type: o.type,
    quantity: o.quantity.toNumber(),
    price: o.price.toNumber(),
  }));
  const pos = calculator.computePosition(entries);

  return {
    id: row.id,
    investmentId: row.investmentId,
    fingerprint: row.fingerprint,
    type: row.type,
    status: row.status,
    title: row.title,
    summary: row.summary,
    eventDate: row.eventDate ? row.eventDate.toISOString().slice(0, 10) : null,
    announcedAt: row.announcedAt ? row.announcedAt.toISOString() : null,
    sourceName: row.sourceName,
    sourceUrl: row.sourceUrl,
    aiConfidence: row.aiConfidence,
    suggestedAction: parseCorporateEventSuggestedAction(row.suggestedAction),
    appliedAction: (row.appliedAction as CorporateEventAppliedAction | null) ?? null,
    appliedOrderId: row.appliedOrderId,
    appliedCommentId: row.appliedCommentId,
    notifiedAt: row.notifiedAt ? row.notifiedAt.toISOString() : null,
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    investment: {
      id: row.investment.id,
      ticker: row.investment.ticker,
      sector: row.investment.sector,
      archivedAt: row.investment.archivedAt ? row.investment.archivedAt.toISOString() : null,
      monitorCorporateEvents: row.investment.monitorCorporateEvents,
      position: {
        quantity: pos.quantity.toFixed(8),
        averagePrice: pos.averagePrice.toFixed(8),
      },
      targetBuyPrice: row.investment.targetBuyPrice
        ? row.investment.targetBuyPrice.toString()
        : null,
      targetSellPrice: row.investment.targetSellPrice
        ? row.investment.targetSellPrice.toString()
        : null,
      targetBuyQuantity: row.investment.targetBuyQuantity
        ? row.investment.targetBuyQuantity.toString()
        : null,
      targetSellQuantity: row.investment.targetSellQuantity
        ? row.investment.targetSellQuantity.toString()
        : null,
    },
  };
}

/**
 * Validates that a chronological sequence of orders never causes a SELL order
 * to exceed available quantity.
 */
function assertChronologicalSellIntegrity(entries: readonly OrderEntry[]): void {
  let runningQuantity = 0;
  for (const entry of entries) {
    if (entry.type === 'BUY' || entry.type === 'BONUS') {
      runningQuantity = round8(runningQuantity + entry.quantity);
    } else if (entry.type === 'SPLIT') {
      runningQuantity = round8(runningQuantity * entry.quantity);
    } else {
      runningQuantity = round8(runningQuantity - entry.quantity);
      if (runningQuantity < -1e-8) {
        throw new CorporateEventConflictError(
          'Applying this corporate event order would cause a later SELL order to exceed the available position.',
        );
      }
    }
  }
}

export interface ListCorporateEventsResult {
  items: CorporateEventRecord[];
  pendingCount: number;
  counts: {
    pending: number;
    approved: number;
    dismissed: number;
  };
  activeRun: {
    id: string;
    status: string;
    trigger: string;
    startedAt: string;
  } | null;
}

export interface CorporateEventService {
  listEvents(filters?: {
    status?: 'ALL' | CorporateEventStatus;
    investmentId?: string | undefined;
    limit?: number;
  }): Promise<ListCorporateEventsResult>;
  approveEvent(
    eventId: string,
    rawInput: ApproveCorporateEventInput,
  ): Promise<CorporateEventRecord>;
  dismissEvent(eventId: string): Promise<CorporateEventRecord>;
  reopenEvent(eventId: string): Promise<CorporateEventRecord>;
  listRuns(limit?: number): Promise<CorporateEventCheckRunRecord[]>;
}

export function createCorporateEventService(db: PrismaClient): CorporateEventService {
  return {
    async listEvents(filters: {
      status?: 'ALL' | CorporateEventStatus;
      investmentId?: string | undefined;
      limit?: number;
    } = {}): Promise<ListCorporateEventsResult> {
      await recoverStaleCorporateEventRuns(db);

      const where: Prisma.CorporateEventWhereInput = {};
      if (filters.status && filters.status !== 'ALL') {
        where.status = filters.status;
      }
      if (filters.investmentId) {
        where.investmentId = filters.investmentId;
      }

      const [rows, statusRows, activeRun] = await Promise.all([
        db.corporateEvent.findMany({
          where,
          include: includeInvestmentWithOrders,
          orderBy: [{ createdAt: 'desc' }],
          take: filters.limit ?? 100,
        }),
        db.corporateEvent.findMany({
          select: { status: true },
        }),
        db.corporateEventCheckRun.findFirst({
          where: { status: 'RUNNING' },
          orderBy: { startedAt: 'desc' },
          select: { id: true, status: true, trigger: true, startedAt: true },
        }),
      ]);

      const counts = { pending: 0, approved: 0, dismissed: 0 };
      for (const row of statusRows) {
        if (row.status === 'PENDING') counts.pending += 1;
        else if (row.status === 'APPROVED') counts.approved += 1;
        else counts.dismissed += 1;
      }

      return {
        items: rows.map(toEventRecord),
        pendingCount: counts.pending,
        counts,
        activeRun: activeRun
          ? {
              id: activeRun.id,
              status: activeRun.status,
              trigger: activeRun.trigger,
              startedAt: activeRun.startedAt.toISOString(),
            }
          : null,
      };
    },

    /**
     * Atomically approves a PENDING corporate event inside a single Prisma transaction:
     * optionally creates a SPLIT/BONUS order, scales target prices/quantities,
     * renames Investment.ticker in-place (rejecting collisions with 409 Conflict),
     * saves a ticker comment, and marks the event APPROVED.
     */
    async approveEvent(
      eventId: string,
      input: ApproveCorporateEventInput,
    ): Promise<CorporateEventRecord> {
      // Domain safety check: BONUS orders always require a positive IRPF attributed unit cost.
      if (input.applyOrder && input.orderType === 'BONUS' && (input.orderPrice == null || input.orderPrice <= 0)) {
        throw new CorporateEventValidationError(
          'orderPrice must be greater than 0 for BONUS orders (IRPF attributed unit cost)',
          { orderPrice: ['orderPrice must be greater than 0 for BONUS orders (IRPF attributed unit cost)'] },
        );
      }

      const updatedId = await db.$transaction(async (tx) => {
        const event = await tx.corporateEvent.findUnique({
          where: { id: eventId },
          include: includeInvestmentWithOrders,
        });

        if (!event) {
          throw new CorporateEventNotFoundError(`Corporate event "${eventId}" not found`);
        }

        if (event.status !== 'PENDING') {
          throw new CorporateEventConflictError(
            `Corporate event "${eventId}" is already ${event.status.toLowerCase()}`,
          );
        }

        const investment = event.investment;
        if (investment.archivedAt !== null) {
          throw new CorporateEventConflictError(
            `Investment "${investment.ticker}" is archived and cannot be modified`,
          );
        }

        let appliedOrderId: string | null = null;
        if (input.applyOrder && input.orderType && input.orderQuantity && input.orderDate) {
          const orderPrice = input.orderType === 'SPLIT' ? 0 : (input.orderPrice ?? 0);
          const orderDateUtc = new Date(`${input.orderDate}T12:00:00.000Z`);
          const nowTs = Date.now();

          const simulatedOrders = [
            ...investment.orders.map((o) => ({
              type: o.type,
              quantity: o.quantity.toNumber(),
              price: o.price.toNumber(),
              orderDateIso: o.orderDate.toISOString().slice(0, 10),
              createdAtMs: o.createdAt.getTime(),
            })),
            {
              type: input.orderType as OrderType,
              quantity: input.orderQuantity,
              price: orderPrice,
              orderDateIso: input.orderDate,
              createdAtMs: nowTs,
            },
          ].sort((a, b) => {
            if (a.orderDateIso !== b.orderDateIso) {
              return a.orderDateIso.localeCompare(b.orderDateIso);
            }
            return a.createdAtMs - b.createdAtMs;
          });

          assertChronologicalSellIntegrity(simulatedOrders);

          const createdOrder = await tx.order.create({
            data: {
              investmentId: investment.id,
              type: input.orderType,
              quantity: input.orderQuantity,
              price: orderPrice,
              orderDate: orderDateUtc,
            },
          });
          appliedOrderId = createdOrder.id;
        }

        const investmentUpdate: Prisma.InvestmentUpdateInput = {};
        let shouldUpdateInvestment = false;

        if (input.adjustTargets && input.targetFactor && input.targetFactor > 0) {
          const factor = input.targetFactor;
          if (investment.targetBuyPrice !== null) {
            investmentUpdate.targetBuyPrice = round8(
              investment.targetBuyPrice.toNumber() / factor,
            );
            shouldUpdateInvestment = true;
          }
          if (investment.targetSellPrice !== null) {
            investmentUpdate.targetSellPrice = round8(
              investment.targetSellPrice.toNumber() / factor,
            );
            shouldUpdateInvestment = true;
          }
          if (investment.targetBuyQuantity !== null) {
            investmentUpdate.targetBuyQuantity = round8(
              investment.targetBuyQuantity.toNumber() * factor,
            );
            shouldUpdateInvestment = true;
          }
          if (investment.targetSellQuantity !== null) {
            investmentUpdate.targetSellQuantity = round8(
              investment.targetSellQuantity.toNumber() * factor,
            );
            shouldUpdateInvestment = true;
          }
        }

        let previousTicker: string | null = null;
        let appliedNewTicker: string | null = null;

        if (input.renameTicker && input.newTicker) {
          const nextTicker = input.newTicker.trim().toUpperCase();
          if (nextTicker !== investment.ticker) {
            const collision = await tx.investment.findUnique({
              where: { ticker: nextTicker },
              select: { id: true, ticker: true },
            });
            if (collision && collision.id !== investment.id) {
              throw new CorporateEventConflictError(
                `Ticker "${nextTicker}" already exists in your portfolio. Approve this event as comment-only and reconcile both tickers manually to avoid merging separate order histories.`,
              );
            }
            previousTicker = investment.ticker;
            appliedNewTicker = nextTicker;
            investmentUpdate.ticker = nextTicker;
            shouldUpdateInvestment = true;
          }
        }

        if (shouldUpdateInvestment) {
          await tx.investment.update({
            where: { id: investment.id },
            data: investmentUpdate,
          });
        }

        let appliedCommentId: string | null = null;
        if (input.addComment && input.commentContent) {
          const createdComment = await tx.comment.create({
            data: {
              investmentId: investment.id,
              content: input.commentContent,
            },
          });
          appliedCommentId = createdComment.id;
        }

        const appliedAction: CorporateEventAppliedAction = {
          applyOrder: Boolean(appliedOrderId),
          orderType: appliedOrderId ? (input.orderType ?? null) : null,
          orderQuantity: appliedOrderId ? (input.orderQuantity ?? null) : null,
          orderPrice: appliedOrderId
            ? input.orderType === 'SPLIT'
              ? 0
              : (input.orderPrice ?? null)
            : null,
          orderDate: appliedOrderId ? (input.orderDate ?? null) : null,
          adjustTargets: Boolean(input.adjustTargets && input.targetFactor),
          targetFactor: input.adjustTargets ? (input.targetFactor ?? null) : null,
          renameTicker: Boolean(appliedNewTicker),
          previousTicker,
          newTicker: appliedNewTicker,
          addComment: Boolean(appliedCommentId),
          commentContent: appliedCommentId ? (input.commentContent ?? null) : null,
        };

        await tx.corporateEvent.update({
          where: { id: event.id },
          data: {
            status: 'APPROVED',
            appliedAction: appliedAction as unknown as Prisma.InputJsonValue,
            appliedOrderId,
            appliedCommentId,
            resolvedAt: new Date(),
          },
        });

        return event.id;
      });

      const refreshed = await db.corporateEvent.findUniqueOrThrow({
        where: { id: updatedId },
        include: includeInvestmentWithOrders,
      });

      return toEventRecord(refreshed);
    },

    async dismissEvent(eventId: string): Promise<CorporateEventRecord> {
      const existing = await db.corporateEvent.findUnique({
        where: { id: eventId },
        select: { id: true, status: true },
      });
      if (!existing) {
        throw new CorporateEventNotFoundError(`Corporate event "${eventId}" not found`);
      }
      if (existing.status === 'APPROVED') {
        throw new CorporateEventConflictError('Approved corporate events cannot be dismissed');
      }

      const updated = await db.corporateEvent.update({
        where: { id: eventId },
        data: { status: 'DISMISSED', resolvedAt: new Date() },
        include: includeInvestmentWithOrders,
      });
      return toEventRecord(updated);
    },

    async reopenEvent(eventId: string): Promise<CorporateEventRecord> {
      const existing = await db.corporateEvent.findUnique({
        where: { id: eventId },
        select: { id: true, status: true },
      });
      if (!existing) {
        throw new CorporateEventNotFoundError(`Corporate event "${eventId}" not found`);
      }
      if (existing.status !== 'DISMISSED') {
        throw new CorporateEventConflictError(
          'Only dismissed corporate events can be reopened to pending',
        );
      }

      const updated = await db.corporateEvent.update({
        where: { id: eventId },
        data: { status: 'PENDING', resolvedAt: null },
        include: includeInvestmentWithOrders,
      });
      return toEventRecord(updated);
    },

    async listRuns(limit = 10): Promise<CorporateEventCheckRunRecord[]> {
      await recoverStaleCorporateEventRuns(db);

      const runs = await db.corporateEventCheckRun.findMany({
        orderBy: { startedAt: 'desc' },
        take: Math.min(Math.max(1, limit), 50),
        include: {
          sourceLogs: {
            orderBy: { sourceKey: 'asc' },
          },
        },
      });

      return runs.map((run) => ({
        id: run.id,
        trigger: run.trigger,
        status: run.status,
        startedAt: run.startedAt.toISOString(),
        finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
        tickersCheckedCount: run.tickersCheckedCount,
        sourcesCheckedCount: run.sourcesCheckedCount,
        sourcesSucceededCount: run.sourcesSucceededCount,
        rawEventsFetchedCount: run.rawEventsFetchedCount,
        newAlertsCount: run.newAlertsCount,
        aiProvider: run.aiProvider,
        aiModel: run.aiModel,
        aiStatus: run.aiStatus,
        aiErrorMessage: run.aiErrorMessage,
        limitations: run.limitations,
        errorMessage: run.errorMessage,
        telegramNotified: run.telegramNotified,
        telegramError: run.telegramError,
        createdAt: run.createdAt.toISOString(),
        updatedAt: run.updatedAt.toISOString(),
        sourceLogs: run.sourceLogs.map((log) => ({
          id: log.id,
          runId: log.runId,
          sourceKey: log.sourceKey,
          sourceName: log.sourceName,
          status: log.status,
          httpStatus: log.httpStatus,
          itemsFetched: log.itemsFetched,
          eventsMatched: log.eventsMatched,
          durationMs: log.durationMs,
          warningMessage: log.warningMessage,
          errorMessage: log.errorMessage,
          createdAt: log.createdAt.toISOString(),
        })),
      }));
    },
  };
}
