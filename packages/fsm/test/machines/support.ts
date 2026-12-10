import { expect } from 'vitest';
import { resolveTransition, type Actor, type MachineDef, type Resolution } from '../../src/machines/index.js';

export function run<S extends string, C>(m: MachineDef<S, C>, from: S | null, event: string, actor: Actor, ctx: C): Resolution<S> {
  return resolveTransition(m, from, event, actor, ctx);
}
export function expectTo<S extends string>(r: Resolution<S>, to: S): Extract<Resolution<S>, { ok: true }> {
  if (!r.ok) throw new Error(`expected → ${to}, got ${'code' in r ? r.code : r.noop}${'detail' in r && r.detail ? ` (${r.detail})` : ''}`);
  expect(r.to).toBe(to);
  return r;
}
export function expectCode<S extends string>(r: Resolution<S>, code: string): void {
  expect(r.ok).toBe(false);
  if (!r.ok) expect('code' in r ? r.code : r.noop).toBe(code);
}
export const kinds = (r: { effects: readonly { kind: string }[] }) => r.effects.map((e) => e.kind);
export const MIN = 60_000;
