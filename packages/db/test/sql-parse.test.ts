// N-27 static parse gate (plan A1/BD-29): every migration must parse with the PostgreSQL 16 grammar
// (libpg-query@16.8.3), so PG17+ syntax can never reach a migration (CLAUDE.md §5).
import { describe, it, expect } from 'vitest';
import { parse } from 'libpg-query';
import { readMigrationFiles } from '../src/migrate.js';

describe('PG16 grammar gate', () => {
  it('uses the PG16 parser', async () => {
    const r = await parse('SELECT 1');
    expect(Math.floor(r.version / 10000)).toBe(16);
  });

  it.each(readMigrationFiles().map((f) => [f.version, f.sql] as const))('%s parses under PG16', async (_v, sql) => {
    const r = await parse(sql);
    expect(r.stmts.length).toBeGreaterThan(0);
  });

  it.each([
    ['MERGE … RETURNING (PG17)', 'MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE RETURNING t.id'],
    ['JSON_TABLE … COLUMNS (PG17)', "SELECT * FROM JSON_TABLE('[]'::jsonb, '$[*]' COLUMNS (a int PATH '$.a')) AS jt"],
  ])('rejects %s', async (_name, sql) => {
    await expect(parse(sql)).rejects.toThrow(/syntax error/);
  });
});
