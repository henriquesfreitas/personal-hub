import type {
  PrismaClient,
  PromotionCouponMatch,
  PromotionCouponSource,
  PromotionWatch,
} from '../../generated/prisma/client.js';
import { getTodaySaoPauloIso } from '../../lib/date.js';
import { ConflictError } from '../../lib/errors.js';
import { toIsoOrNull, toNumberOrNull } from '../../lib/text.js';
import {
  buildCouponFingerprint,
  calculateEstimatedCouponPrice,
  resolveStoreCouponTarget,
} from './promotion-coupon-parsers.js';
import {
  fetchCouponsForStores,
  type FetchCouponsResult,
} from './promotion-coupon-fetcher.js';
import {
  matchCouponsWithGemini,
  type CouponMatchingResult,
  type WatchCouponCandidateGroup,
} from './gemini-promotion-coupon-matcher.js';
import {
  isProbableCouponConfidence,
  PROBABLE_COUPON_CONFIDENCES,
  type CouponSyncSummary,
  type CouponSyncWatchAlert,
  type OnPageCouponInfo,
  type PromotionCouponMatchDto,
  type PromotionCouponWatchInput,
  type StoreCouponTarget,
} from './promotion-coupon-types.js';

export function serializeCouponMatch(row: PromotionCouponMatch): PromotionCouponMatchDto {
  return {
    id: row.id,
    watchId: row.watchId,
    fingerprint: row.fingerprint,
    source: row.source,
    sourceUrl: row.sourceUrl,
    code: row.code,
    title: row.title,
    description: row.description,
    discountType: row.discountType,
    discountValue: toNumberOrNull(row.discountValue),
    minSpend: toNumberOrNull(row.minSpend),
    maxDiscount: toNumberOrNull(row.maxDiscount),
    estimatedPrice: toNumberOrNull(row.estimatedPrice),
    reachesTarget: row.reachesTarget,
    confidence: row.confidence,
    aiReason: row.aiReason,
    expiresAt: toIsoOrNull(row.expiresAt),
    isActive: row.isActive,
    firstSeenAt: row.firstSeenAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    notifiedAt: toIsoOrNull(row.notifiedAt),
  };
}

export class PromotionCouponSyncInProgressError extends ConflictError {
  constructor(message = 'A coupon check is already in progress') {
    super(message);
    this.name = 'PromotionCouponSyncInProgressError';
  }
}

export interface PromotionCouponServiceDeps {
  db: PrismaClient;
  fetchCoupons?: (targets: StoreCouponTarget[]) => Promise<FetchCouponsResult>;
  matchCoupons?: (groups: readonly WatchCouponCandidateGroup[]) => Promise<CouponMatchingResult>;
  now?: () => Date;
}

export interface PromotionCouponService {
  syncCouponsForActiveWatches(): Promise<CouponSyncSummary>;
  markCouponsNotified(matchIds: string[], notifiedAt?: Date): Promise<void>;
  syncOnPageCouponForWatch(
    watch: Pick<PromotionWatch, 'id' | 'url' | 'store' | 'targetPrice'>,
    currentPrice: number | null,
    onPageCoupon: OnPageCouponInfo | null | undefined,
    checkedAt?: Date,
  ): Promise<void>;
}

export function createPromotionCouponService(
  deps: PromotionCouponServiceDeps,
): PromotionCouponService {
  const { db } = deps;
  const nowFn = deps.now ?? (() => new Date());
  const fetchCoupons = deps.fetchCoupons ?? ((targets: StoreCouponTarget[]) => fetchCouponsForStores(targets));
  const matchCoupons =
    deps.matchCoupons ??
    ((groups: readonly WatchCouponCandidateGroup[]) =>
      matchCouponsWithGemini(groups, { todayIso: getTodaySaoPauloIso(nowFn()) }));

  let syncRunning = false;

  return {
    async syncCouponsForActiveWatches(): Promise<CouponSyncSummary> {
      if (syncRunning) {
        throw new PromotionCouponSyncInProgressError();
      }
      syncRunning = true;
      try {
        const checkedAt = nowFn();
        const activeRows = await db.promotionWatch.findMany({
          where: { status: 'ACTIVE' },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });

        if (activeRows.length === 0) {
          return {
            checkedSources: 0,
            couponsFound: 0,
            matchedCount: 0,
            newMatchesCount: 0,
            aiStatus: 'SKIPPED',
            aiModel: null,
            limitations: [],
            sourceLogs: [],
            unnotifiedMatches: [],
          };
        }

        const watchTargets = activeRows.map((row) => ({
          row,
          input: {
            id: row.id,
            name: row.name,
            url: row.url,
            store: row.store,
            targetPrice: toNumberOrNull(row.targetPrice) ?? 0,
            currentPrice: toNumberOrNull(row.currentPrice),
            notes: row.notes,
          } satisfies PromotionCouponWatchInput,
          target: resolveStoreCouponTarget(row.url, row.store),
        }));

        const { coupons, sourceLogs } = await fetchCoupons(watchTargets.map((item) => item.target));

        // Track which external sources succeeded cleanly per store so transient errors don't deactivate valid matches
        const mcSucceeded = sourceLogs.some(
          (log) => log.source === 'MELHORES_CARTOES' && log.status === 'OK',
        );
        const pelandoSucceededStores = new Set(
          sourceLogs
            .filter((log) => log.source === 'PELANDO' && log.status === 'OK' && log.storeKey)
            .map((log) => log.storeKey as string),
        );

        const candidateGroups: WatchCouponCandidateGroup[] = watchTargets.map(({ input, target }) => {
          const storeCoupons = coupons.filter((coupon) => {
            if (coupon.storeKey !== target.storeKey) return false;
            // Pre-filter out coupons whose minimum spend strictly exceeds current price
            if (
              input.currentPrice !== null &&
              coupon.minSpend !== null &&
              input.currentPrice < coupon.minSpend
            ) {
              return false;
            }
            return true;
          });
          return { watch: input, coupons: storeCoupons };
        });

        const aiResult = await matchCoupons(candidateGroups);

        const watchById = new Map(watchTargets.map((entry) => [entry.row.id, entry] as const));
        const seenFingerprintsByWatch = new Map<string, Set<string>>();
        const rejectedFingerprintsByWatch = new Map<string, Set<string>>();
        let matchedCount = 0;
        let newMatchesCount = 0;

        const recordRejected = (watchId: string, fingerprint: string): void => {
          const rejectedSet = rejectedFingerprintsByWatch.get(watchId) ?? new Set<string>();
          rejectedSet.add(fingerprint);
          rejectedFingerprintsByWatch.set(watchId, rejectedSet);
        };

        for (const decision of aiResult.decisions) {
          const watchEntry = watchById.get(decision.watchId);
          if (!watchEntry) continue;

          if (!decision.applicable || !isProbableCouponConfidence(decision.confidence)) {
            recordRejected(decision.watchId, decision.coupon.fingerprint);
            continue;
          }

          const estimate = calculateEstimatedCouponPrice(watchEntry.input.currentPrice, {
            discountType: decision.discountType,
            discountValue: decision.discountValue,
            minSpend: decision.minSpend,
            maxDiscount: decision.maxDiscount,
          });
          // Guard against Gemini refining minSpend above currentPrice
          if (estimate.meetsMinSpend === false) {
            recordRejected(decision.watchId, decision.coupon.fingerprint);
            continue;
          }

          const reachesTarget =
            estimate.estimatedPrice !== null &&
            estimate.estimatedPrice <= watchEntry.input.targetPrice;

          const seenSet = seenFingerprintsByWatch.get(decision.watchId) ?? new Set<string>();
          seenSet.add(decision.coupon.fingerprint);
          seenFingerprintsByWatch.set(decision.watchId, seenSet);

          const existing = await db.promotionCouponMatch.findUnique({
            where: {
              watchId_fingerprint: {
                watchId: decision.watchId,
                fingerprint: decision.coupon.fingerprint,
              },
            },
            select: { id: true },
          });

          if (!existing) {
            newMatchesCount += 1;
          }

          await db.promotionCouponMatch.upsert({
            where: {
              watchId_fingerprint: {
                watchId: decision.watchId,
                fingerprint: decision.coupon.fingerprint,
              },
            },
            create: {
              watchId: decision.watchId,
              fingerprint: decision.coupon.fingerprint,
              source: decision.coupon.source,
              sourceUrl: decision.coupon.sourceUrl,
              code: decision.coupon.code,
              title: decision.coupon.title,
              description: decision.coupon.description,
              discountType: decision.discountType,
              discountValue: decision.discountValue,
              minSpend: decision.minSpend,
              maxDiscount: decision.maxDiscount,
              estimatedPrice: estimate.estimatedPrice,
              reachesTarget,
              confidence: decision.confidence,
              aiReason: decision.aiReason,
              expiresAt: decision.coupon.expiresAt ? new Date(decision.coupon.expiresAt) : null,
              isActive: true,
              firstSeenAt: checkedAt,
              lastSeenAt: checkedAt,
            },
            update: {
              source: decision.coupon.source,
              sourceUrl: decision.coupon.sourceUrl,
              code: decision.coupon.code,
              title: decision.coupon.title,
              description: decision.coupon.description,
              discountType: decision.discountType,
              discountValue: decision.discountValue,
              minSpend: decision.minSpend,
              maxDiscount: decision.maxDiscount,
              estimatedPrice: estimate.estimatedPrice,
              reachesTarget,
              confidence: decision.confidence,
              aiReason: decision.aiReason,
              expiresAt: decision.coupon.expiresAt ? new Date(decision.coupon.expiresAt) : null,
              isActive: true,
              lastSeenAt: checkedAt,
            },
          });

          matchedCount += 1;
        }

        // Deactivate expired matches or matches missing from clean source fetches
        for (const { row, target } of watchTargets) {
          const cleanSources: PromotionCouponSource[] = [];
          if (mcSucceeded) cleanSources.push('MELHORES_CARTOES');
          if (pelandoSucceededStores.has(target.storeKey)) cleanSources.push('PELANDO');

          const seenFingerprints = Array.from(seenFingerprintsByWatch.get(row.id) ?? []);
          const rejectedFingerprints = Array.from(rejectedFingerprintsByWatch.get(row.id) ?? []).filter(
            (fingerprint) => !seenFingerprintsByWatch.get(row.id)?.has(fingerprint),
          );

          if (cleanSources.length > 0) {
            await db.promotionCouponMatch.updateMany({
              where: {
                watchId: row.id,
                isActive: true,
                source: { in: cleanSources },
                ...(seenFingerprints.length > 0
                  ? { fingerprint: { notIn: seenFingerprints } }
                  : {}),
              },
              data: { isActive: false },
            });
          }

          if (rejectedFingerprints.length > 0) {
            await db.promotionCouponMatch.updateMany({
              where: {
                watchId: row.id,
                isActive: true,
                fingerprint: { in: rejectedFingerprints },
              },
              data: { isActive: false },
            });
          }

          await db.promotionCouponMatch.updateMany({
            where: {
              watchId: row.id,
              isActive: true,
              confidence: { notIn: [...PROBABLE_COUPON_CONFIDENCES] },
            },
            data: { isActive: false },
          });

          await db.promotionCouponMatch.updateMany({
            where: {
              watchId: row.id,
              isActive: true,
              expiresAt: { lt: checkedAt },
            },
            data: { isActive: false },
          });
        }

        // Gather all active, probable, unnotified coupon matches across active watches for alerting
        const unnotifiedRows = await db.promotionCouponMatch.findMany({
          where: {
            watchId: { in: activeRows.map((row) => row.id) },
            isActive: true,
            confidence: { in: [...PROBABLE_COUPON_CONFIDENCES] },
            notifiedAt: null,
          },
          orderBy: [{ reachesTarget: 'desc' }, { estimatedPrice: 'asc' }, { lastSeenAt: 'desc' }],
        });

        const unnotifiedMatches: CouponSyncWatchAlert[] = unnotifiedRows.flatMap((matchRow) => {
          const watchEntry = watchById.get(matchRow.watchId);
          if (!watchEntry) return [];
          return [
            {
              watchId: watchEntry.input.id,
              watchName: watchEntry.input.name,
              watchStore: watchEntry.input.store,
              watchUrl: watchEntry.input.url,
              watchCurrentPrice: watchEntry.input.currentPrice,
              watchTargetPrice: watchEntry.input.targetPrice,
              coupon: serializeCouponMatch(matchRow),
            },
          ];
        });

        return {
          checkedSources: sourceLogs.length,
          couponsFound: coupons.length,
          matchedCount,
          newMatchesCount,
          aiStatus: aiResult.aiStatus,
          aiModel: aiResult.modelUsed,
          limitations: aiResult.limitations,
          sourceLogs,
          unnotifiedMatches,
        };
      } finally {
        syncRunning = false;
      }
    },

    async markCouponsNotified(
      matchIds: string[],
      notifiedAt: Date = nowFn(),
    ): Promise<void> {
      if (matchIds.length === 0) return;
      await db.promotionCouponMatch.updateMany({
        where: { id: { in: matchIds } },
        data: { notifiedAt },
      });
    },

    async syncOnPageCouponForWatch(
      watch: Pick<PromotionWatch, 'id' | 'url' | 'store' | 'targetPrice'>,
      currentPrice: number | null,
      onPageCoupon: OnPageCouponInfo | null | undefined,
      checkedAt: Date = nowFn(),
    ): Promise<void> {
      // Only touch STORE_PAGE records when the caller explicitly ran a page fetch
      if (onPageCoupon === undefined) return;
      if (typeof (db as { promotionCouponMatch?: unknown }).promotionCouponMatch === 'undefined') {
        return;
      }

      if (!onPageCoupon) {
        await db.promotionCouponMatch.updateMany({
          where: { watchId: watch.id, source: 'STORE_PAGE', isActive: true },
          data: { isActive: false },
        });
        return;
      }

      const target = resolveStoreCouponTarget(watch.url, watch.store);
      const targetPrice = toNumberOrNull(watch.targetPrice) ?? 0;
      const estimate = calculateEstimatedCouponPrice(currentPrice, {
        discountType: onPageCoupon.discountType,
        discountValue: onPageCoupon.discountValue,
        minSpend: onPageCoupon.minSpend,
        maxDiscount: onPageCoupon.maxDiscount,
      });
      if (estimate.meetsMinSpend === false) {
        await db.promotionCouponMatch.updateMany({
          where: { watchId: watch.id, source: 'STORE_PAGE', isActive: true },
          data: { isActive: false },
        });
        return;
      }
      const reachesTarget =
        estimate.estimatedPrice !== null && estimate.estimatedPrice <= targetPrice;

      const keyPart = `${onPageCoupon.discountType}-${String(onPageCoupon.discountValue ?? 0)}`;
      const fingerprint = buildCouponFingerprint(target.storeKey, 'STORE_PAGE', null, keyPart);

      await db.promotionCouponMatch.upsert({
        where: {
          watchId_fingerprint: {
            watchId: watch.id,
            fingerprint,
          },
        },
        create: {
          watchId: watch.id,
          fingerprint,
          source: 'STORE_PAGE',
          sourceUrl: watch.url.slice(0, 1000),
          code: null,
          title: onPageCoupon.text.slice(0, 300),
          description: 'Cupom exibido na própria página do produto (ative na página antes de finalizar).',
          discountType: onPageCoupon.discountType,
          discountValue: onPageCoupon.discountValue,
          minSpend: onPageCoupon.minSpend,
          maxDiscount: onPageCoupon.maxDiscount,
          estimatedPrice: estimate.estimatedPrice,
          reachesTarget,
          confidence: 'ON_PAGE',
          aiReason: 'Cupom detectado diretamente na página do produto (ativar na loja).',
          isActive: true,
          firstSeenAt: checkedAt,
          lastSeenAt: checkedAt,
        },
        update: {
          sourceUrl: watch.url.slice(0, 1000),
          title: onPageCoupon.text.slice(0, 300),
          discountType: onPageCoupon.discountType,
          discountValue: onPageCoupon.discountValue,
          minSpend: onPageCoupon.minSpend,
          maxDiscount: onPageCoupon.maxDiscount,
          estimatedPrice: estimate.estimatedPrice,
          reachesTarget,
          isActive: true,
          lastSeenAt: checkedAt,
        },
      });

      await db.promotionCouponMatch.updateMany({
        where: {
          watchId: watch.id,
          source: 'STORE_PAGE',
          isActive: true,
          fingerprint: { not: fingerprint },
        },
        data: { isActive: false },
      });
    },
  };
}
