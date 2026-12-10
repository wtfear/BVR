// Customer ETA (PRD §3.4, PRD:L158-L164).
const DEFAULT_PREP_MIN = 15;
const DEFAULT_TRAVEL_MIN = 20;

export interface EtaInput { prepTimesMin: number[]; activeKotCount: number; zoneTravelMin: number | null }

export function computeEta(i: EtaInput): { etaMin: number; rangeLabel: string } {
  const pos = (n: number, min: number) => Number.isSafeInteger(n) && n >= min;
  if (!i.prepTimesMin.every((p) => pos(p, 1)) || !pos(i.activeKotCount, 0) || (i.zoneTravelMin !== null && !pos(i.zoneTravelMin, 1))) {
    throw new RangeError('ETA inputs must be integers (prep/travel > 0, active KOTs >= 0)');
  }
  const prep = i.prepTimesMin.length ? Math.max(...i.prepTimesMin) : DEFAULT_PREP_MIN;
  const etaMin = prep + Math.min(25, i.activeKotCount * 3) + (i.zoneTravelMin ?? DEFAULT_TRAVEL_MIN);
  return { etaMin, rangeLabel: `${etaMin}–${etaMin + 10} mins` };
}
