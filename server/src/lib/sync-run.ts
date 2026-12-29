import { isPrismaErrorCode } from './errors.js';

export interface SyncRunDelegate {
  updateMany(args: {
    where: { status: 'RUNNING'; startedAt: { lt: Date } };
    data: { status: 'FAILED'; finishedAt: Date; errorMessage: string };
  }): Promise<unknown>;
  findFirst(args: {
    where: { status: 'RUNNING' };
    select: { id: true };
  }): Promise<{ id: string } | null>;
  create(args: {
    data: Record<string, unknown>;
    select: { id: true; startedAt: true };
  }): Promise<{ id: string; startedAt: Date }>;
}

/** Returns true when a RUNNING row has exceeded `staleMs`. */
export function isRunStale(
  startedAt: Date,
  staleMs: number,
  now: Date = new Date(),
): boolean {
  return now.getTime() - startedAt.getTime() > staleMs;
}

/**
 * Resolves an active RUNNING row returned by a read query, triggering
 * `recoverStaleRuns` only if the row has actually exceeded `staleMs`.
 * Avoids unnecessary write amplification on normal GET requests.
 */
export async function resolveActiveRunWithLazyRecovery<
  TRun extends { startedAt: Date },
>(
  delegate: Pick<SyncRunDelegate, 'updateMany'>,
  activeRun: TRun | null,
  staleMs: number,
  now: Date = new Date(),
): Promise<TRun | null> {
  if (!activeRun) {
    return null;
  }
  if (isRunStale(activeRun.startedAt, staleMs, now)) {
    await recoverStaleRuns(delegate, staleMs, now);
    return null;
  }
  return activeRun;
}

/** Marks any RUNNING sync row older than `staleMs` as FAILED (crash/restart recovery). */
export async function recoverStaleRuns(
  delegate: Pick<SyncRunDelegate, 'updateMany'>,
  staleMs: number,
  now: Date = new Date(),
): Promise<void> {
  const cutoff = new Date(now.getTime() - staleMs);
  await delegate.updateMany({
    where: {
      status: 'RUNNING',
      startedAt: { lt: cutoff },
    },
    data: {
      status: 'FAILED',
      finishedAt: now,
      errorMessage: 'Run exceeded maximum execution window and was marked failed.',
    },
  });
}

/**
 * Reserves a single active `RUNNING` run row, guarded both by stale-run recovery
 * and by the PostgreSQL partial unique index (`WHERE status = 'RUNNING'`).
 * Handles concurrent race collisions (`P2002`) by returning the active run error.
 */
export async function reserveSingleActiveRun(
  delegate: SyncRunDelegate,
  options: {
    staleMs: number;
    data: Record<string, unknown>;
    now?: Date;
    createAlreadyRunningError: (activeRunId: string) => Error;
  },
): Promise<{ id: string; startedAt: Date }> {
  const now = options.now ?? new Date();
  await recoverStaleRuns(delegate, options.staleMs, now);

  const active = await delegate.findFirst({
    where: { status: 'RUNNING' },
    select: { id: true },
  });
  if (active) {
    throw options.createAlreadyRunningError(active.id);
  }

  try {
    return await delegate.create({
      data: options.data,
      select: { id: true, startedAt: true },
    });
  } catch (error: unknown) {
    if (isPrismaErrorCode(error, 'P2002')) {
      const concurrent = await delegate.findFirst({
        where: { status: 'RUNNING' },
        select: { id: true },
      });
      throw options.createAlreadyRunningError(concurrent?.id ?? 'unknown');
    }
    throw error;
  }
}
