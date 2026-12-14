// BD-93: one frame fixture (test/fixtures/wss-frames.json) is checked by zod here and by the Go print agent
// (apps/print-agent/internal/wss), so the two can never disagree on the C2 §6.3 wire format (C2:L476-489, BD-R18).
// Loaded as a Vite raw import: the contracts DAG rule forbids node builtins even in tests (support.ts).
import { describe, it, expect } from 'vitest';
import fixtureText from './fixtures/wss-frames.json?raw';
import { AgentToServerFrameSchema, ServerToAgentFrameSchema } from '../src/index.js';

const fx = JSON.parse(fixtureText) as {
  serverToAgent: { valid: unknown[]; invalid: { why: string; frame: unknown }[] };
  agentToServer: unknown[];
};

describe('shared WSS frame fixture (BD-93)', () => {
  it('every valid server frame parses unchanged', () => {
    expect(fx.serverToAgent.valid.length).toBeGreaterThanOrEqual(8);
    for (const f of fx.serverToAgent.valid) expect(ServerToAgentFrameSchema.parse(f)).toEqual(f);
  });
  it.each(fx.serverToAgent.invalid.map((c) => [c.why, c.frame] as const))('rejects: %s', (_why, frame) => {
    expect(ServerToAgentFrameSchema.safeParse(frame).success).toBe(false);
  });
  it('the agent frames the Go encoder is tested against are valid agent-to-server frames', () => {
    for (const f of fx.agentToServer) expect(AgentToServerFrameSchema.parse(f)).toEqual(f);
  });
});
