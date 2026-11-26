import { runMigrations, DB_FILE } from './index';
import { seedBase } from './seed';

/**
 * Usage:
 *   npm run seed             -> base configuration only (safe on production)
 *   npm run seed -- --demo   -> base configuration + realistic sample plant data
 */
async function main() {
  runMigrations();
  seedBase((m) => console.log(m));
  if (process.argv.includes('--demo')) {
    const { seedDemo } = await import('./seed-demo');
    await seedDemo((m) => console.log(m));
  }
  console.log(`Done. Database: ${DB_FILE}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
