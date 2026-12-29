import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../generated/prisma/client.js';

const mockDisconnect = vi.fn().mockResolvedValue(undefined);
const mockCreatePrismaClient = vi.fn(() => ({ $disconnect: mockDisconnect }) as unknown as PrismaClient);

vi.mock('../lib/create-prisma-client.js', () => ({
  createPrismaClient: () => mockCreatePrismaClient(),
}));

import { isDirectExecution, runCronJob } from '../lib/cron-runner.js';

afterEach(() => {
  vi.restoreAllMocks();
  mockDisconnect.mockClear();
  mockCreatePrismaClient.mockClear();
  process.exitCode = undefined;
});

describe('isDirectExecution', () => {
  it('returns true when process.argv[1] resolves to the same path and false otherwise', () => {
    const currentEntry = process.argv[1];
    if (currentEntry) {
      expect(isDirectExecution(currentEntry)).toBe(true);
    }
    expect(isDirectExecution('/definitely/not/the/running/script.ts')).toBe(false);
  });
});

describe('runCronJob', () => {
  it('creates PrismaClient, logs to stdout in normal mode, and disconnects on success', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const task = vi.fn().mockImplementation(async (_prisma, ctx) => {
      expect(ctx.printOnly).toBe(false);
      ctx.log('hello stdout');
    });

    await runCronJob({
      jobName: 'demo job',
      logPrefix: 'demo',
      printOnly: false,
      task,
    });

    expect(mockCreatePrismaClient).toHaveBeenCalledTimes(1);
    expect(task).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith('hello stdout');
    expect(mockDisconnect).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBeUndefined();
  });

  it('logs diagnostic messages to stderr and suppresses failure emails in printOnly mode', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sendEmail = vi.fn().mockResolvedValue(undefined);

    await runCronJob({
      jobName: 'demo job',
      logPrefix: 'demo',
      printOnly: true,
      sendErrorEmailImpl: sendEmail,
      async task(_prisma, ctx) {
        ctx.log('diagnostic line');
        throw new Error('boom');
      },
    });

    expect(errSpy).toHaveBeenCalledWith('diagnostic line');
    expect(sendEmail).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(mockDisconnect).toHaveBeenCalledTimes(1);
  });

  it('sends failure email on unexpected error and sets exitCode = 1', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const sendEmail = vi.fn().mockResolvedValue(undefined);
    const boom = new Error('db timeout');

    await runCronJob({
      jobName: 'nightly sync',
      logPrefix: 'sync',
      printOnly: false,
      sendErrorEmailImpl: sendEmail,
      async task() {
        throw boom;
      },
    });

    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('[sync] Job failed unexpectedly:'));
    expect(sendEmail).toHaveBeenCalledWith('nightly sync', boom);
    expect(logSpy).toHaveBeenCalledWith('[sync] Failure email accepted by Resend.');
    expect(process.exitCode).toBe(1);
    expect(mockDisconnect).toHaveBeenCalledTimes(1);
  });

  it('handles failure email errors gracefully and still disconnects Prisma', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sendEmail = vi.fn().mockRejectedValue(new Error('Resend 500'));

    await runCronJob({
      jobName: 'nightly sync',
      logPrefix: 'sync',
      printOnly: false,
      sendErrorEmailImpl: sendEmail,
      task() {
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        return Promise.reject('non-error failure');
      },
    });

    expect(errSpy).toHaveBeenCalledWith('[sync] Could not send failure email: Resend 500');
    expect(process.exitCode).toBe(1);
    expect(mockDisconnect).toHaveBeenCalledTimes(1);
  });

  it('skips error email when sendErrorEmailOnFailure is false', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const sendEmail = vi.fn().mockResolvedValue(undefined);

    await runCronJob({
      jobName: 'custom job',
      logPrefix: 'custom',
      printOnly: false,
      sendErrorEmailOnFailure: false,
      sendErrorEmailImpl: sendEmail,
      async task() {
        throw new Error('handled internally');
      },
    });

    expect(sendEmail).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(mockDisconnect).toHaveBeenCalledTimes(1);
  });
});
