// Owner 2026-12-15 (BD-08.13): the customer's screens leave the GST split to the printed bill the rider hands over.
// EXCLUSIVE adds GST on top of menu prices, so its line stays: without it the visible lines would not add up to the total.
import type { GstMode } from '../../api/types';

export function customerSeesGstLine(mode: GstMode): boolean {
  return mode === 'EXCLUSIVE';
}
