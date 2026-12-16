// What a staff screen may say about the ST-13 printers: only what the print agent reported, and only while it reports.
import type { BvrSseClient } from './sse';
import type { SsePayload } from './types';

/** Three missed reports (the agent sends one every 15 s, C2 §6.3). */
const SILENT_AFTER_MS = 45_000;

/** Calls `onHealth` for every report and `onSilent` when they stop. Screens start as OFFLINE. Returns the unsubscribe. */
export function watchPrinters(
  client: Pick<BvrSseClient, 'subscribe'>,
  onHealth: (health: SsePayload<'PRINTER_HEALTH'>) => void,
  onSilent: () => void,
): () => void {
  let timer: number | undefined;
  const unsubscribe = client.subscribe('PRINTER_HEALTH', (health) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(onSilent, SILENT_AFTER_MS);
    onHealth(health);
  });
  return () => {
    window.clearTimeout(timer);
    unsubscribe();
  };
}
