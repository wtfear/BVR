// BD-141 (owner 2026-12-19): the Admin raises or lowers menu prices by a percentage (A-29). One rounding rule for the
// Admin's preview and the server: the new price is the old one × (100 + p)%, rounded to the nearest whole rupee,
// halves up, never below ₹1. Integer maths only (CLAUDE.md §6): paise × (10000 + bps) stays far below 2^53.
// Zod-free, so apps/web imports it from @bvr/contracts/types (BD-33).
export const REPRICE_LIMIT_BPS = 5_000; // ±50% in one step

export function repricePaise(paise: number, percentBps: number): number {
  if (!Number.isSafeInteger(paise) || paise <= 0) throw new RangeError(`bad price ${paise}`);
  if (!Number.isSafeInteger(percentBps) || Math.abs(percentBps) > REPRICE_LIMIT_BPS) throw new RangeError(`bad percentage ${percentBps}`);
  const scaled = paise * (10_000 + percentBps); // paise × 10 000
  const rupees = Math.floor((scaled + 500_000) / 1_000_000); // ÷ (10 000 × 100), halves up
  return Math.max(1, rupees) * 100;
}
