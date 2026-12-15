// Owner 2026-12-15 (BD-08.13): customers do not see the GST split; the printed bill the rider hands over carries it.
// One exception keeps the bill honest: in EXCLUSIVE mode GST is added on top of the menu prices, so hiding that line
// would show a total that the visible lines do not add up to (PRD §2 L88-L93).
import { describe, expect, it } from 'vitest';
import { customerSeesGstLine } from '../portals/customer/gstDisplay';

describe('customerSeesGstLine (BD-08.13)', () => {
  it('hides GST when it is already inside the prices or not charged at all', () => {
    for (const mode of ['INCLUSIVE', 'COMPOSITION', 'UNREGISTERED'] as const) expect(customerSeesGstLine(mode)).toBe(false);
  });
  it('shows GST when it is added on top of the menu prices (EXCLUSIVE)', () => {
    expect(customerSeesGstLine('EXCLUSIVE')).toBe(true);
  });
});
