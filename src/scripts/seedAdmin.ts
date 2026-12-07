import { env } from '../config/env.js';
import { connectDatabase, disconnectDatabase } from '../db/connect.js';
import { Admin } from '../models/Admin.js';
import { withAdminCapacityReservation } from '../modules/auth/adminCapacity.js';
import { hashPassword, passwordErrors } from '../modules/auth/password.js';

/**
 * Creates a verified admin without going through the signup flow (up to
 * `MAX_ADMIN_ACCOUNTS`, defaulting to 1). Useful for a fresh MongoDB Atlas
 * database (signup sends a verification email, which needs SMTP configured).
 *
 *   npm run seed:admin -- "Bhavesh Solanki" admin@example.com 'strong-password'
 */
async function main(): Promise<void> {
  const [name, email, password] = process.argv.slice(2);

  if (!name || !email || !password) {
    console.error('Usage: npm run seed:admin -- "<name>" <email> "<password>"');
    process.exit(1);
  }

  const problems = passwordErrors(password);
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }

  await connectDatabase();

  const normalizedEmail = email.trim().toLowerCase();
  const duplicate = await Admin.findOne({ email: normalizedEmail });
  if (duplicate) {
    console.log(`An admin with email ${duplicate.email} already exists.`);
    await disconnectDatabase();
    process.exit(1);
  }

  const created = await withAdminCapacityReservation(async () => {
    return Admin.create({
      name,
      email: normalizedEmail,
      password: await hashPassword(password),
      isVerified: true,
      isActive: true,
      isStaff: true,
      isSuperuser: true,
    });
  });
  if (!created) {
    const count = await Admin.countDocuments({});
    console.log(
      `Admin limit reached (${count}/${env.MAX_ADMIN_ACCOUNTS}). Increase MAX_ADMIN_ACCOUNTS in .env to add more.`,
    );
    await disconnectDatabase();
    process.exit(1);
  }

  console.log(`Created verified admin ${created.email} (${created._id}).`);
  await disconnectDatabase();
}

main().catch(async (error) => {
  if ((error as { code?: number })?.code === 11000) {
    console.error('An admin with that email already exists.');
  } else {
    console.error(error);
  }
  await disconnectDatabase().catch(() => undefined);
  process.exit(1);
});
