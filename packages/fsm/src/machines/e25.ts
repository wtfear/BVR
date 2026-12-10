// E25 cancel plan (C1:L292, L454, L1024) widened by BD-07c: every KOT_SLIP and KOT_REPRINT job of the order,
// on any printer (E26 copies land on COUNTER_BILL). PENDING/FAILED jobs are skipped (→ STALE_SKIPPED); if any
// job already reached the printer (CLAIMED/PRINTED) exactly one KOT_CANCEL_SLIP goes to KITCHEN_KOT.
import type { PrintJobStatus, PrintJobType, PrinterRole } from '@bvr/contracts/types';

export interface KotJobView { id: string; jobType: PrintJobType; printerRole: PrinterRole; status: PrintJobStatus }
export interface KotCancelPlan { skipJobIds: string[]; enqueueCancelSlip: boolean }

const KOT_TYPES: readonly PrintJobType[] = ['KOT_SLIP', 'KOT_REPRINT'];

export function planKotCancel(jobs: readonly KotJobView[]): KotCancelPlan {
  const kot = jobs.filter((j) => KOT_TYPES.includes(j.jobType));
  return {
    skipJobIds: kot.filter((j) => j.status === 'PENDING' || j.status === 'FAILED').map((j) => j.id),
    enqueueCancelSlip: kot.some((j) => j.status === 'CLAIMED' || j.status === 'PRINTED'),
  };
}
