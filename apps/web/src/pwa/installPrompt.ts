// BD-131: Chromium fires `beforeinstallprompt` once, when it likes, often before the lazy portal code has loaded. The
// entry keeps the event so the install button on a staff sign-in page can use it. The customer page is left alone.
import { staffAppFor } from './staffApps';

interface InstallPromptEvent extends Event {
  prompt: () => Promise<unknown>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let pending: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();

function setPending(e: InstallPromptEvent | null): void {
  pending = e;
  listeners.forEach((l) => l());
}

export function captureInstallPrompt(): void {
  window.addEventListener('beforeinstallprompt', (e) => {
    if (!staffAppFor(window.location.pathname)) return;
    e.preventDefault();
    setPending(e as InstallPromptEvent);
  });
  window.addEventListener('appinstalled', () => setPending(null));
}

export function subscribeInstallPrompt(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const installPromptReady = (): boolean => pending !== null;

export const dropInstallPrompt = (): void => setPending(null);

/** Opens the browser's own install dialog. The event works only once. */
export async function openInstallPrompt(): Promise<'accepted' | 'dismissed'> {
  const e = pending;
  setPending(null);
  if (!e) return 'dismissed';
  await e.prompt();
  return (await e.userChoice).outcome;
}
