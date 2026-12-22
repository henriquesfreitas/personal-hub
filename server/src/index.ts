import 'dotenv/config';
import { createApp } from './app';
import { prisma } from './lib/prisma-client.js';

const PORT = process.env['PORT'] ? parseInt(process.env['PORT'], 10) : 3000;
const SHUTDOWN_TIMEOUT_MS = 10_000;

const app = createApp();
const server = app.listen(PORT, () => {
  console.log(JSON.stringify({ level: 'info', message: 'Server started', port: PORT }));
});

let shuttingDown = false;

function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;

  console.log(JSON.stringify({ level: 'info', message: `Received ${signal}, shutting down` }));

  const forceTimer = setTimeout(() => {
    console.error(
      JSON.stringify({ level: 'error', message: 'Graceful shutdown timed out; exiting' }),
    );
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceTimer.unref();

  server.close((closeErr) => {
    if (closeErr) {
      console.error(
        JSON.stringify({
          level: 'error',
          message: 'Error closing HTTP server',
          err: { name: closeErr.name, message: closeErr.message },
        }),
      );
    }

    prisma
      .$disconnect()
      .then(() => {
        clearTimeout(forceTimer);
        process.exit(closeErr ? 1 : 0);
      })
      .catch((disconnectErr: unknown) => {
        clearTimeout(forceTimer);
        console.error(
          JSON.stringify({
            level: 'error',
            message: 'Error disconnecting Prisma client',
            err:
              disconnectErr instanceof Error
                ? { name: disconnectErr.name, message: disconnectErr.message }
                : { value: String(disconnectErr) },
          }),
        );
        process.exit(1);
      });
  });
}

process.on('SIGTERM', () => {
  shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  shutdown('SIGINT');
});
