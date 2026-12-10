# DAG self-test fixtures (never imported, never built)

Deliberate import-DAG violations that `pnpm lint:dag:selftest` (`tools/dag-selftest.mjs`) must
detect, proving the ESLint and dependency-cruiser gates are not passing vacuously. Paths mirror the
real workspace so the same rules apply. Excluded from `pnpm lint`, `pnpm lint:dag`, `tsc` and Vitest.
