import { runMigrations, DB_FILE } from './index';
import { seedBase } from './seed';

const result = runMigrations();
seedBase((m) => console.log(m));
console.log(`Database: ${DB_FILE}`);
console.log(`Migrations applied this run: ${result.applied}. Schema version: ${result.current}`);
