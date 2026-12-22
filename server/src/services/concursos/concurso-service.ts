import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { NotFoundError } from '../../lib/errors.js';
import type { ListConcursosQuery, UpdateConcursoInput } from '../../validators/concurso-validator.js';
import { recoverStaleRunningRuns } from './concurso-sync-service.js';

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
}

/**
 * Domain service encapsulating concurso list queries, summary counts,
 * search run history, and status/notes/bookmark updates.
 */
export function createConcursoService(db: PrismaClient): ConcursoService {
  return {
    async listConcursos(query: ListConcursosQuery): Promise<ListConcursosResult> {
      const { status, locationScope, includeDismissed, favoritesOnly, search } = query;

      await recoverStaleRunningRuns(db);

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

      const [items, allCountsRows, activeRun] = await Promise.all([
        db.concurso.findMany({
          where,
          orderBy: [
            { isFavorite: 'desc' },
            { status: 'asc' },
            { registrationEnd: 'asc' },
            { firstSeenAt: 'desc' },
          ],
        }),
        db.concurso.findMany({
          select: { status: true, isFavorite: true, isDismissed: true },
        }),
        db.concursoSearchRun.findFirst({
          where: { status: 'RUNNING' },
          orderBy: { startedAt: 'desc' },
          select: { id: true, status: true, trigger: true, startedAt: true },
        }),
      ]);

      const counts: ConcursoCounts = {
        open: 0,
        upcoming: 0,
        closed: 0,
        favorites: 0,
        dismissed: 0,
        totalActive: 0,
      };

      for (const row of allCountsRows) {
        if (row.isDismissed) {
          counts.dismissed += 1;
          continue;
        }
        counts.totalActive += 1;
        if (row.status === 'OPEN') counts.open += 1;
        else if (row.status === 'UPCOMING') counts.upcoming += 1;
        else counts.closed += 1;
        if (row.isFavorite) counts.favorites += 1;
      }

      return { items, counts, activeRun };
    },

    async listRuns(limit = 10): Promise<unknown[]> {
      await recoverStaleRunningRuns(db);

      return db.concursoSearchRun.findMany({
        orderBy: { startedAt: 'desc' },
        take: limit,
        include: {
          sourceLogs: {
            orderBy: { sourceKey: 'asc' },
          },
        },
      });
    },

    async updateConcurso(id: string, input: UpdateConcursoInput): Promise<unknown> {
      const existing = await db.concurso.findUnique({
        where: { id },
        select: { id: true, status: true, closedAt: true },
      });

      if (!existing) {
        throw new NotFoundError('Concurso not found');
      }

      const data: Prisma.ConcursoUpdateInput = {};
      if (input.isFavorite !== undefined) data.isFavorite = input.isFavorite;
      if (input.isDismissed !== undefined) data.isDismissed = input.isDismissed;
      if (input.notes !== undefined) {
        data.notes = input.notes && input.notes.length > 0 ? input.notes : null;
      }
      if (input.status !== undefined) {
        data.status = input.status;
        if (input.status === 'CLOSED') {
          data.closedAt = existing.closedAt ?? new Date();
        } else {
          data.closedAt = null;
          data.missedFullRunsCount = 0;
        }
      }

      return db.concurso.update({ where: { id }, data });
    },
  };
}
