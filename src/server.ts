import cron from 'node-cron';
import { app } from './app.js';
import { BUSINESS_TIMEZONE } from './config/constants.js';
import { env } from './config/env.js';
import { connectDatabase, disconnectDatabase } from './db/connect.js';
import { scanExpiringCustomers } from './jobs/scanExpiringCustomers.js';

async function main(): Promise<void> {
  await connectDatabase();

  const server = app.listen(env.PORT, () => {
    console.log(`[server] listening on http://localhost:${env.PORT} (${env.NODE_ENV})`);
    console.log(`[server] CORS origins: ${env.CORS_ALLOW_ALL ? 'any (development)' : env.FRONTEND_ORIGIN}`);
  });

  // Daily expiry scan at 07:00 Asia/Kolkata, matching django-crontab's
  // `0 7 * * *` schedule. A manual run is available via `npm run scan-expiring`.
  const task = cron.schedule(
    '0 7 * * *',
    async () => {
      try {
        const result = await scanExpiringCustomers(30);
        console.log(
          `[cron] expiry scan: flagged ${result.flagged}, cleared ${result.cleared} (window ${result.days} days)`,
        );
      } catch (error) {
        console.error('[cron] expiry scan failed', error);
      }
    },
    { timezone: BUSINESS_TIMEZONE },
  );

  const shutdown = async (signal: string) => {
    console.log(`[server] ${signal} received, shutting down`);
    task.stop();
    server.close(async () => {
      await disconnectDatabase();
      process.exit(0);
    });
    // Do not let a hung connection keep the process alive forever.
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

process.on('unhandledRejection', (reason) => {
  console.error('[server] unhandled rejection', reason);
});

main().catch((error) => {
  console.error('[server] failed to start', error);
  process.exit(1);
});
