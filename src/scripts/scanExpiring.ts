import { connectDatabase, disconnectDatabase } from '../db/connect.js';
import { scanExpiringCustomers } from '../jobs/scanExpiringCustomers.js';

/**
 * CLI entry point for the daily expiry scan. Usage:
 *   npm run scan-expiring          # 30-day window
 *   npm run scan-expiring -- 15    # custom window
 */
async function main(): Promise<void> {
  const rawDays = process.argv[2];
  const days = rawDays === undefined ? 30 : Number(rawDays);

  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    console.error('days must be an integer between 1 and 3650.');
    process.exit(1);
  }

  await connectDatabase();
  const result = await scanExpiringCustomers(days);
  console.log(
    `Expiry scan complete: flagged ${result.flagged} customer(s) as needing a reminder, cleared ${result.cleared}.`,
  );
  await disconnectDatabase();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
