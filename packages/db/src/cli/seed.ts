// `pnpm db:seed` (DX §5.2–5.3) and `pnpm --filter @bvr/db seed:menu --file <menu.json>` (PRD:L175). Both write as
// app_migrator (MIGRATOR_DATABASE_URL, DX:L122) and refuse any non-loopback target or NODE_ENV=production (BD-51).
import { createKysely } from '../pools.js';
import { importMenu, readMenuTemplate } from '../menu-import.js';
import { assertSeedTarget, seedDev } from '../seed.js';

const args = process.argv.slice(2);
const menuMode = args[0] === 'menu';
const fileAt = args.indexOf('--file');
const name = menuMode ? 'seed:menu' : 'db:seed';
const url = process.env['MIGRATOR_DATABASE_URL'];
if (!url) {
  process.stderr.write(`${name}: MIGRATOR_DATABASE_URL is not set (copy packages/db/.env.example to packages/db/.env)\n`);
  process.exit(1);
}
if (menuMode && (fileAt < 0 || !args[fileAt + 1])) {
  process.stderr.write(`${name}: usage: seed:menu --file <menu.json>\n`);
  process.exit(1);
}
try {
  assertSeedTarget(url, process.env); // before any pool exists: a refused target is never connected to
} catch (err) {
  process.stderr.write(`${name}: FAIL ${(err as Error).message}\n`);
  process.exit(1);
}
const db = createKysely('migrator', url);
try {
  if (menuMode) {
    const r = await importMenu(db, readMenuTemplate(args[fileAt + 1]!));
    process.stdout.write(`${name}: OK (${r.categories} categories, ${r.items} items, ${r.variants} variants)\n`);
  } else {
    await seedDev(db);
    process.stdout.write(`${name}: OK (zone, 14 schedules, kitchen mode, 5 staff, 2 customers, menu template)\n`);
  }
} catch (err) {
  process.stderr.write(`${name}: FAIL ${(err as Error).message}\n`);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
