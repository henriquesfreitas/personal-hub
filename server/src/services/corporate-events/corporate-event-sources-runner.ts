import type { PrismaClient } from '../../generated/prisma/client.js';
import type {
  CorporateEventSourceFetchResult,
  MonitoredInvestmentTarget,
} from '../../types/corporate-event.js';
import { createWeightedAverageCalculator } from '../weighted-average-calculator.js';
import { isMonitoredInvestmentEligible } from './event-prefilter.js';
import { fetchYahooSplitCandidates } from './sources/yahoo-splits-source.js';
import { fetchB3SupplementCandidates } from './sources/b3-supplement-source.js';
import { fetchCvmIpeCandidates } from './sources/cvm-ipe-source.js';
import { fetchB3FnetCandidates } from './sources/b3-fnet-source.js';

const calculator = createWeightedAverageCalculator();

/** Loads active STOCK investments eligible for corporate events monitoring. */
export async function loadMonitoredInvestmentTargets(
  db: PrismaClient,
): Promise<MonitoredInvestmentTarget[]> {
  const rows = await db.investment.findMany({
    where: { archivedAt: null, type: 'STOCK' },
    include: {
      orders: {
        orderBy: [{ orderDate: 'asc' }, { createdAt: 'asc' }],
      },
    },
    orderBy: { ticker: 'asc' },
  });

  const targets: MonitoredInvestmentTarget[] = [];
  for (const row of rows) {
    const orderEntries = row.orders.map((o) => ({
      type: o.type,
      quantity: o.quantity.toNumber(),
      price: o.price.toNumber(),
    }));
    const position = calculator.computePosition(orderEntries);
    const targetBuyQuantity = row.targetBuyQuantity ? row.targetBuyQuantity.toNumber() : null;

    if (
      !isMonitoredInvestmentEligible({
        type: row.type,
        archivedAt: row.archivedAt,
        positionQuantity: position.quantity,
        targetBuyQuantity,
        monitorCorporateEvents: row.monitorCorporateEvents,
      })
    ) {
      continue;
    }

    targets.push({
      id: row.id,
      ticker: row.ticker,
      sector: row.sector,
      cvmCode: row.cvmCode,
      cnpj: row.cnpj,
      monitorCorporateEvents: row.monitorCorporateEvents,
      positionQuantity: position.quantity,
      positionAveragePrice: position.averagePrice,
      targetBuyPrice: row.targetBuyPrice ? row.targetBuyPrice.toNumber() : null,
      targetSellPrice: row.targetSellPrice ? row.targetSellPrice.toNumber() : null,
      targetBuyQuantity,
      targetSellQuantity: row.targetSellQuantity ? row.targetSellQuantity.toNumber() : null,
      existingOrders: row.orders.map((o) => ({
        id: o.id,
        type: o.type,
        quantity: o.quantity.toNumber(),
        price: o.price.toNumber(),
        orderDate: o.orderDate.toISOString().slice(0, 10),
      })),
    });
  }

  return targets;
}

/**
 * Fetches all 4 corporate-event sources in two stages:
 * 1) Yahoo splits + B3 Supplement (to discover and cache cvmCode/cnpj/tradingName)
 * 2) CVM IPE + B3 FNET (enriched with updated issuer metadata)
 */
export async function fetchAllCorporateEventSources(
  db: PrismaClient,
  targets: MonitoredInvestmentTarget[],
  options: { lookbackDays: number; todayIso: string; fetchImpl?: typeof fetch },
): Promise<CorporateEventSourceFetchResult[]> {
  const [yahooResult, b3Result] = await Promise.all([
    fetchYahooSplitCandidates(targets, { lookbackDays: Math.max(options.lookbackDays, 30) }),
    fetchB3SupplementCandidates(targets, {
      lookbackDays: Math.max(options.lookbackDays, 30),
      todayIso: options.todayIso,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    }),
  ]);

  const targetById = new Map(targets.map((t) => [t.id, t]));
  const applyMetadataUpdates = async (
    updates: readonly {
      investmentId: string;
      cvmCode?: string | null;
      cnpj?: string | null;
      tradingName?: string | null;
    }[],
  ): Promise<void> => {
    const metadataByInvestment = new Map<
      string,
      { cvmCode?: string; cnpj?: string; tradingName?: string }
    >();
    for (const update of updates) {
      const current = metadataByInvestment.get(update.investmentId) ?? {};
      if (update.cvmCode) current.cvmCode = update.cvmCode;
      if (update.cnpj) current.cnpj = update.cnpj;
      if (update.tradingName) current.tradingName = update.tradingName;
      metadataByInvestment.set(update.investmentId, current);
    }

    for (const [investmentId, meta] of metadataByInvestment.entries()) {
      const target = targetById.get(investmentId);
      if (target) {
        if (meta.cvmCode) target.cvmCode = meta.cvmCode;
        if (meta.cnpj) target.cnpj = meta.cnpj;
        if (meta.tradingName) target.tradingName = meta.tradingName;
      }
      if (meta.cvmCode || meta.cnpj) {
        await db.investment
          .update({
            where: { id: investmentId },
            data: {
              ...(meta.cvmCode ? { cvmCode: meta.cvmCode } : {}),
              ...(meta.cnpj ? { cnpj: meta.cnpj } : {}),
            },
          })
          .catch(() => {
            // Metadata cache update is best-effort; never abort the check run.
          });
      }
    }
  };

  await applyMetadataUpdates(b3Result.metadataUpdates);

  const [cvmResult, fnetResult] = await Promise.all([
    fetchCvmIpeCandidates(targets, {
      lookbackDays: options.lookbackDays,
      todayIso: options.todayIso,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    }),
    fetchB3FnetCandidates(targets, {
      lookbackDays: options.lookbackDays,
      todayIso: options.todayIso,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    }),
  ]);

  await applyMetadataUpdates(fnetResult.metadataUpdates);

  return [yahooResult, b3Result, cvmResult, fnetResult];
}
