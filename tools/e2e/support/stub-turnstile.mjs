// Preloaded (--import) into the built API by tools/verify-slice3.mjs, for the E2E run only: answers Cloudflare's
// siteverify call locally, so the suite needs no internet and cannot flake on it. Only the stand-in widget's token
// passes, as a real token would; every other outbound request is untouched.
import { createRequire } from 'node:module';

const { Agent, MockAgent } = createRequire(new URL('../../../apps/api/package.json', import.meta.url))('undici');
const ORIGIN = 'https://challenges.cloudflare.com';
const real = Agent.prototype.dispatch;
const inner = new Agent();
inner.dispatch = real.bind(inner); // MockAgent dispatches through an Agent itself: keep that one out of the patch below
const mock = new MockAgent({ agent: inner });
mock.disableNetConnect();
mock.get(ORIGIN).intercept({ path: '/turnstile/v0/siteverify', method: 'POST' })
  .reply(200, ({ body }) => ({ success: JSON.parse(String(body)).response === 'e2e-turnstile-token' }), { headers: { 'content-type': 'application/json' } })
  .persist();
Agent.prototype.dispatch = function dispatch(opts, handler) {
  return String(opts.origin) === ORIGIN ? mock.dispatch(opts, handler) : real.call(this, opts, handler);
};
