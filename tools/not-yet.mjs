#!/usr/bin/env node
// Placeholder for scripts whose implementation lands in a later slice. Always fails loudly so a
// stub can never be mistaken for a passing gate (CLAUDE.md Rule 5).
const [name = 'script', slice = 'a later slice'] = process.argv.slice(2);
console.error(`${name}: not implemented yet - lands in ${slice} (see docs/SESSION_STATE.md).`);
process.exit(1);
