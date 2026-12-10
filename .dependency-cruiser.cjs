// dependency-cruiser config (Slice 0.7): cycles + cross-package forbidden paths, including
// TYPE-ONLY imports (tsPreCompilationDeps). Paths also match the self-test mirror in tools/dag-fixtures/.
const P = (s) => `^(tools/dag-fixtures/)?${s}`;

module.exports = {
  forbidden: [
    { name: 'no-circular', severity: 'error', comment: 'Zero cycles anywhere (blueprint 1.2).', from: {}, to: { circular: true } },
    {
      name: 'contracts-is-a-leaf',
      severity: 'error',
      comment: 'contracts imports zod only (C2:L212).',
      from: { path: P('packages/contracts/') },
      to: { path: P('(packages/(db|fsm)|apps|tools/mock-printer)/') },
    },
    { name: 'db-no-upward', severity: 'error', from: { path: P('packages/db/') }, to: { path: P('(packages/fsm|apps|tools/mock-printer)/') } },
    { name: 'fsm-no-upward', severity: 'error', from: { path: P('packages/fsm/') }, to: { path: P('(apps|tools/mock-printer)/') } },
    {
      name: 'fsm-pure-no-db',
      severity: 'error',
      comment: 'fsm/src/pure/** is persistence-free.',
      from: { path: P('packages/fsm/src/pure/') },
      to: { path: [P('packages/db/'), 'node_modules/(pg|kysely)/'] },
    },
    { name: 'web-contracts-only', severity: 'error', from: { path: P('apps/web/') }, to: { path: P('(packages/(db|fsm)|apps/api|tools/mock-printer)/') } },
    { name: 'api-not-web', severity: 'error', from: { path: P('apps/api/') }, to: { path: P('(apps/web|tools/mock-printer)/') } },
    { name: 'mock-printer-standalone', severity: 'error', from: { path: P('tools/mock-printer/') }, to: { path: P('(packages|apps)/') } },
    {
      name: 'not-to-unresolvable',
      severity: 'error',
      comment: 'Every import in the real tree must resolve (fixtures deliberately import uninstalled libs).',
      from: { pathNot: '^tools/dag-fixtures/' },
      to: { couldNotResolve: true },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)(dist|node_modules|coverage)/' },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['types', 'import', 'default'],
      mainFields: ['types', 'module', 'main'],
      extensions: ['.ts', '.tsx', '.mts', '.js', '.mjs', '.json'],
    },
  },
};
