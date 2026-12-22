import { resolve } from 'node:path';
import type { PrismaClient } from '../generated/prisma/client.js';
import { createPrismaClient } from './create-prisma-client.js';
import { sendJobErrorEmail } from './notifications.js';

export interface CronJobContext {
  printOnly: boolean;
  log: (message: string) => void;
}

export interface RunCronJobOptions {
  /** Human-readable job label used in failure email subject/body. */
  jobName: string;
  /** Short bracketed log prefix, e.g. "concursos". */
  logPrefix: string;
  /** Override stdout-only mode (defaults to `process.argv.includes('--stdout')`). */
  printOnly?: boolean;
  /** Set false when the job sends its own custom failure alert (e.g. Telegram -> Email). */
  sendErrorEmailOnFailure?: boolean;
  /** Optional override for tests. */
  sendErrorEmailImpl?: typeof sendJobErrorEmail;
  /** Job body receiving a lazily instantiated PrismaClient that is disconnected on exit. */
  task: (prisma: PrismaClient, ctx: CronJobContext) => Promise<void>;
}

/** Returns true when the given source file is executed directly as a CLI entrypoint. */
export function isDirectExecution(entryFilename: string): boolean {
  return Boolean(process.argv[1] && resolve(process.argv[1]) === resolve(entryFilename));
}

/**
 * Shared CLI runner for scheduled cron jobs:
 * - Creates `PrismaClient` lazily inside execution (never at module top level).
 * - Always calls `$disconnect()` in `finally`.
 * - Logs unexpected failures and dispatches email notifications unless `printOnly`.
 */
export async function runCronJob(options: RunCronJobOptions): Promise<void> {
  const printOnly = options.printOnly ?? process.argv.includes('--stdout');
  const sendErrorEmailOnFailure = options.sendErrorEmailOnFailure ?? true;
  const sendEmail = options.sendErrorEmailImpl ?? sendJobErrorEmail;
  const prisma = createPrismaClient();

  const log = (message: string): void => {
    if (printOnly) {
      console.error(message);
    } else {
      console.log(message);
    }
  };

  try {
    await options.task(prisma, { printOnly, log });
  } catch (error: unknown) {
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    console.error(`[${options.logPrefix}] Job failed unexpectedly: ${message}`);
    if (sendErrorEmailOnFailure && !printOnly) {
      try {
        await sendEmail(options.jobName, error);
        console.log(`[${options.logPrefix}] Failure email accepted by Resend.`);
      } catch (emailError: unknown) {
        const emailMessage = emailError instanceof Error ? emailError.message : String(emailError);
        console.error(`[${options.logPrefix}] Could not send failure email: ${emailMessage}`);
      }
    }
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}
