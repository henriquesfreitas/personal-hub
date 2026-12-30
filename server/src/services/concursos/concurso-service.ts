import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { NotFoundError } from '../../lib/errors.js';
import { isRunStale, resolveActiveRunWithLazyRecovery } from '../../lib/sync-run.js';
import type { ListConcursosQuery, UpdateConcursoInput } from '../../validators/concurso-validator.js';
import {
  CONCURSO_STALE_RUNNING_RUN_MS,
  recoverStaleRunningRuns,
} from './concurso-sync-service.js';

export interface ConcursoCounts {
  open: number;
  upcoming: number;
  closed: number;
  favorites: number;
  dismissed: number;
  totalActive: number;
}

export interface ListConcursosResult {
  items: unknown[];
  counts: ConcursoCounts;
  unreadNotifications: unknown[];
  activeRun: {
    id: string;
    status: string;
    trigger: string;
    startedAt: Date;
  } | null;
}

export interface ConcursoService {
  listConcursos(query: ListConcursosQuery): Promise<ListConcursosResult>;
  listRuns(limit?: number): Promise<unknown[]>;
  updateConcurso(id: string, input: UpdateConcursoInput): Promise<unknown>;
  dismissNotifications(ids?: string[]): Promise<{ dismissedCount: number }>;
}

/**
 * Domain service encapsulating concurso list queries, summary counts,
 * search run history, and status/notes/bookmark updates.
 */
export function createConcursoService(db: PrismaClient): ConcursoService {
  return {
    async listConcursos(query: ListConcursosQuery): Promise<ListConcursosResult> {
      const { status, locationScope, includeDismissed, favoritesOnly, search } = query;

      const where: Prisma.ConcursoWhereInput = {};
      if (!includeDismissed) {
        where.isDismissed = false;
      }
      if (status === 'ACTIVE') {
        where.status = { in: ['OPEN', 'UPCOMING'] };
      } else if (status !== 'ALL') {
        where.status = status;
      }
      if (locationScope !== 'ALL') {
        where.locationScope = locationScope;
      }
      if (favoritesOnly) {
        where.isFavorite = true;
      }
      if (search) {
        where.OR = [
          { title: { contains: search, mode: 'insensitive' } },
          { organization: { contains: search, mode: 'insensitive' } },
          { city: { contains: search, mode: 'insensitive' } },
          { banca: { contains: search, mode: 'insensitive' } },
          { notes: { contains: search, mode: 'insensitive' } },
          { aiSummary: { contains: search, mode: 'insensitive' } },
        ];
      }

      const [items, groupedCounts, unreadNotifications, rawActiveRun] = await Promise.all([
        db.concurso.findMany({
          where,
          orderBy: [
            { isFavorite: 'desc' },
            { status: 'asc' },
            { registrationEnd: 'asc' },
            { firstSeenAt: 'desc' },
          ],
        }),
        db.concurso.groupBy({
          by: ['status', 'isFavorite', 'isDismissed'],
          _count: { _all: true },
        }),
        db.concurso.findMany({
          where: {
            status: { in: ['OPEN', 'UPCOMING'] },
            isDismissed: false,
            notificationAt: { not: null },
            notificationSeenAt: null,
          },
          orderBy: [{ notificationAt: 'desc' }, { firstSeenAt: 'desc' }],
          take: 50,
        }),
        db.concursoSearchRun.findFirst({
          where: { status: 'RUNNING' },
          orderBy: { startedAt: 'desc' },
          select: { id: true, status: true, trigger: true, startedAt: true },
        }),
      ]);

      const activeRun = await resolveActiveRunWithLazyRecovery(
        db.concursoSearchRun,
        rawActiveRun,
        CONCURSO_STALE_RUNNING_RUN_MS,
      );

      const counts: ConcursoCounts = {
        open: 0,
        upcoming: 0,
        closed: 0,
        favorites: 0,
        dismissed: 0,
        totalActive: 0,
      };

      for (const group of groupedCounts) {
        const count = group._count._all;
        if (group.isDismissed) {
          counts.dismissed += count;
          continue;
        }
        counts.totalActive += count;
        if (group.status === 'OPEN') counts.open += count;
        else if (group.status === 'UPCOMING') counts.upcoming += count;
        else counts.closed += count;
        if (group.isFavorite) counts.favorites += count;
      }

      return { items, counts, unreadNotifications, activeRun };
    },

    async listRuns(limit = 10): Promise<unknown[]> {
      const queryRuns = () =>
        db.concursoSearchRun.findMany({
          orderBy: { startedAt: 'desc' },
          take: limit,
          include: {
            sourceLogs: {
              orderBy: { sourceKey: 'asc' },
            },
          },
        });

      const runs = await queryRuns();
      const hasStaleRun = runs.some(
        (run) =>
          run.status === 'RUNNING' &&
          run.startedAt instanceof Date &&
          isRunStale(run.startedAt, CONCURSO_STALE_RUNNING_RUN_MS),
      );
      if (hasStaleRun) {
        await recoverStaleRunningRuns(db);
        return queryRuns();
      }
      return runs;
    },

    async updateConcurso(id: string, input: UpdateConcursoInput): Promise<unknown> {
      const existing = await db.concurso.findUnique({
        where: { id },
        select: { id: true, status: true, closedAt: true, notificationSeenAt: true },
      });

      if (!existing) {
        throw new NotFoundError('Concurso not found');
      }

      const now = new Date();
      const data: Prisma.ConcursoUpdateInput = {};
      if (input.isFavorite !== undefined) data.isFavorite = input.isFavorite;
      if (input.isDismissed !== undefined) {
        data.isDismissed = input.isDismissed;
        if (input.isDismissed && !existing.notificationSeenAt) {
          data.notificationSeenAt = now;
        }
      }
      if (input.notes !== undefined) {
        data.notes = input.notes && input.notes.length > 0 ? input.notes : null;
      }
      if (input.status !== undefined) {
        data.status = input.status;
        if (input.status === 'CLOSED') {
          data.closedAt = existing.closedAt ?? now;
          if (!existing.notificationSeenAt) {
            data.notificationSeenAt = now;
          }
        } else {
          data.closedAt = null;
          data.missedFullRunsCount = 0;
        }
      }

      return db.concurso.update({ where: { id }, data });
    },

    async dismissNotifications(ids?: string[]): Promise<{ dismissedCount: number }> {
      const now = new Date();
      const where: Prisma.ConcursoWhereInput = {
        status: { in: ['OPEN', 'UPCOMING'] },
        isDismissed: false,
        notificationAt: { not: null },
        notificationSeenAt: null,
        ...(ids && ids.length > 0 ? { id: { in: ids } } : {}),
      };

      const result = await db.concurso.updateMany({
        where,
        data: { notificationSeenAt: now },
      });

      return { dismissedCount: result.count };
    },
  };
}
