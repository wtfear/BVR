// Integer-paise helpers (Invariant #4, PRD:L66-L73). No floats ever reach a stored amount.

export function assertPaise(name: string, v: number, min = 0): void {
  if (!Number.isSafeInteger(v) || v < min) throw new RangeError(`${name} must be a safe integer >= ${min} (got ${v})`);
}

/** PRD:L70-L72 exact half-up integer division. Inputs must be safe integers; denominator > 0. */
export function roundHalfUp(numerator: number, denominator: number): number {
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || denominator <= 0) {
    throw new RangeError(`roundHalfUp needs safe integers and denominator > 0 (got ${numerator}/${denominator})`);
  }
  const twice = 2 * numerator + denominator;
  if (!Number.isSafeInteger(twice) || !Number.isSafeInteger(2 * denominator)) throw new RangeError('roundHalfUp overflow');
  return Math.floor(twice / (2 * denominator));
}
