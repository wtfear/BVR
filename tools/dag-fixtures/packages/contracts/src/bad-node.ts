// VIOLATION: contracts is shared with the browser; no Node built-ins.
import { readFileSync } from 'node:fs';
export const r = readFileSync;
