import type { AppPermission, PrismaClient } from '../generated/prisma/client.js';

export interface NotificationSummary {
  investments: number;
  concursos: number;
  promotions: number;
  streaming: number;
}

export interface NotificationSummaryService {
  getSummary(permissions: readonly AppPermission[]): Promise<NotificationSummary>;
}

/**
 * Computes lightweight, permission-scoped notification badge counts for the
 * top navigation bar across Investments, Public Exams (Concursos), Promotions,
 * and Streaming. Modules the caller lacks permission for are never queried.
 */
export function createNotificationSummaryService(
  db: PrismaClient,
): NotificationSummaryService {
  return {
    async getSummary(permissions: readonly AppPermission[]): Promise<NotificationSummary> {
      const canSeeInvestments = permissions.includes('INVESTMENTS');
      const canSeeConcursos = permissions.includes('CONCURSOS');
      const canSeePromotions = permissions.includes('PROMOTIONS');
      const canSeeStreaming = permissions.includes('ADMIN');

      const [investments, concursos, promotions, streaming] = await Promise.all([
        canSeeInvestments
          ? db.corporateEvent.count({
              where: { status: 'PENDING' },
            })
          : Promise.resolve(0),
        canSeeConcursos
          ? db.concurso.count({
              where: {
                status: { in: ['OPEN', 'UPCOMING'] },
                isDismissed: false,
                notificationAt: { not: null },
                notificationSeenAt: null,
              },
            })
          : Promise.resolve(0),
        canSeePromotions
          ? db.$queryRaw<Array<{ count: number }>>`
              SELECT COUNT(*)::int AS "count"
              FROM "promotion_watches"
              WHERE "status" = 'ACTIVE'::"PromotionStatus"
                AND "lastFetchStatus" = 'OK'::"PromotionFetchStatus"
                AND "currentPrice" IS NOT NULL
                AND "currentPrice" <= "targetPrice"
            `.then((rows) => rows[0]?.count ?? 0)
          : Promise.resolve(0),
        canSeeStreaming
          ? db.streamingTitle.count({
              where: {
                inWatchlist: true,
                isViewed: false,
                platforms: { isEmpty: false },
                watchlistAvailableAt: { not: null },
                watchlistAvailableSeenAt: null,
              },
            })
          : Promise.resolve(0),
      ]);

      return {
        investments,
        concursos,
        promotions,
        streaming,
      };
    },
  };
}
