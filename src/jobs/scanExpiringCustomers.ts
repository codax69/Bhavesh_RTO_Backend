import { Customer } from '../models/Customer.js';
import { addDaysIso, parseDateOnly, todayIso } from '../utils/dates.js';

export interface ScanResult {
  flagged: number;
  cleared: number;
  days: number;
}

/**
 * Flags customers whose end_date falls within the next `days` days and clears
 * the flag for everyone else. Mirrors scan_expiring_customers.
 */
export async function scanExpiringCustomers(days = 30): Promise<ScanResult> {
  const today = todayIso();
  const windowEnd = addDaysIso(today, days);
  const range = { $gte: parseDateOnly(today), $lte: parseDateOnly(windowEnd) };

  const flaggedResult = await Customer.updateMany(
    { deletedAt: null, endDate: range, needsReminder: false },
    { needsReminder: true },
  );

  const clearedResult = await Customer.updateMany(
    {
      deletedAt: null,
      needsReminder: true,
      $or: [{ endDate: { $lt: range.$gte } }, { endDate: { $gt: range.$lte } }, { endDate: null }],
    },
    { needsReminder: false },
  );

  return {
    flagged: flaggedResult.modifiedCount,
    cleared: clearedResult.modifiedCount,
    days,
  };
}
