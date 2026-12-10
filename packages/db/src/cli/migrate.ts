// `pnpm db:migrate` entry: applies pending migrations as app_migrator (MIGRATOR_DATABASE_URL, DX:L122).
import { migrate } from '../migrate.js';

const url = process.env['MIGRATOR_DATABASE_URL'];
if (!url) {
  process.stderr.write('db:migrate: MIGRATOR_DATABASE_URL is not set (copy packages/db/.env.example to packages/db/.env)\n');
  process.exit(1);
}
try {
  const { applied } = await migrate({ connectionString: url, log: (l) => process.stdout.write(`${l}\n`) });
  process.stdout.write(`db:migrate: OK (${applied.length} applied)\n`);
} catch (err) {
  process.stderr.write(`db:migrate: FAIL ${(err as Error).message}\n`);
  process.exit(1);
}
