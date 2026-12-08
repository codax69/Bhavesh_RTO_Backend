import { connectDatabase, disconnectDatabase } from '../db/connect.js';
import { retryCustomerDeletionRecovery } from '../modules/customers/service.js';
import { isUuid } from '../utils/uuid.js';

/**
 * Reconciles retained standalone soft-delete, restore, or hard-delete recovery
 * state for a customer ID. Usage:
 *
 *   npm run recover:customer -- <customer-uuid>
 */
async function main(): Promise<void> {
  const customerId = process.argv[2]?.trim() || '';
  if (!isUuid(customerId)) {
    console.error('Usage: npm run recover:customer -- <customer-uuid>');
    process.exit(1);
  }

  await connectDatabase();
  try {
    const recovered = await retryCustomerDeletionRecovery(customerId);
    if (!recovered) {
      console.log(`No pending recovery state found for customer ${customerId}.`);
    } else {
      console.log(`Recovered pending state for customer ${customerId}.`);
    }
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
