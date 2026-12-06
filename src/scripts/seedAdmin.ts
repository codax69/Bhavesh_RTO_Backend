import { connectDatabase, disconnectDatabase } from '../db/connect.js';
import { Admin } from '../models/Admin.js';
import { hashPassword, passwordErrors } from '../modules/auth/password.js';

/**
 * Creates the single verified admin without going through the signup flow.
 * Useful for a fresh MongoDB Atlas database (signup sends a verification
 * email, which needs SMTP configured). Usage:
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
  await Admin.init();

  const existing = await Admin.findOne({});
  if (existing) {
    console.log(`An admin already exists (${existing.email}). This system supports a single admin only.`);
    await disconnectDatabase();
    process.exit(1);
  }

  try {
    const admin = await Admin.create({
      name,
      email: email.trim().toLowerCase(),
      password: await hashPassword(password),
      isVerified: true,
      isActive: true,
      isStaff: true,
      isSuperuser: true,
    });
    console.log(`Created verified admin ${admin.email} (${admin._id}).`);
  } catch (error) {
    if ((error as { code?: number })?.code === 11000) {
      console.error('An admin already exists. This system supports a single admin only.');
      await disconnectDatabase();
      process.exit(1);
    }
    throw error;
  }

  await disconnectDatabase();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
