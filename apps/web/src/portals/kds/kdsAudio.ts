/**
 * Synthesized Web Audio API alerts for KDS (ST-A18 kiosk speakers, zero external MP3/WAV fetches).
 */

type AudioContextCtor = new () => AudioContext;

function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/**
 * RT-12 (C2:L632, UX:L174): what the Kitchen screen shows about audio.
 * - armed: the AudioContext is running; chimes and the cancel siren play.
 * - needs-gesture: the browser suspended audio (cold boot without autoplay, screen off, tab hidden): full-screen
 *   TAP SCREEN TO ARM overlay.
 * - muted: the cook turned alerts off on purpose; the banner offers to re-arm, no overlay.
 * - unsupported: no Web Audio in this WebView.
 */
export type KdsAudioStatus = 'armed' | 'needs-gesture' | 'muted' | 'unsupported';

/** resume() without a user gesture can stay pending forever (Chrome); never wait on it longer than this. */
const RESUME_WAIT_MS = 400;

class KdsAudioController {
  private ctx: AudioContext | null = null;
  private armed = false;
  private mutedByUser = false;
  private listeners = new Set<(s: KdsAudioStatus) => void>();

  isArmed(): boolean {
    return this.armed;
  }

  getStatus(): KdsAudioStatus {
    if (this.armed) return 'armed';
    if (this.mutedByUser) return 'muted';
    if (!getAudioContextCtor()) return 'unsupported';
    return 'needs-gesture';
  }

  onStatusChange(listener: (s: KdsAudioStatus) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const s = this.getStatus();
    for (const l of this.listeners) l(s);
  }

  /** The browser changed the context's state by itself (suspend on screen-off, resume on unlock). */
  private readonly syncFromContext = (): void => {
    const running = this.ctx?.state === 'running';
    const next = running && !this.mutedByUser;
    if (next === this.armed) return;
    this.armed = next;
    this.notify();
  };

  /** Called on cold boot (kiosk autoplay may allow it) and on every tap of the banner or overlay. */
  async arm(): Promise<boolean> {
    const Ctor = getAudioContextCtor();
    if (!Ctor) {
      this.armed = false;
      this.notify();
      return false;
    }
    this.mutedByUser = false;
    try {
      if (!this.ctx || this.ctx.state === 'closed') {
        this.ctx = new Ctor();
        this.ctx.onstatechange = this.syncFromContext;
      }
      if (this.ctx.state !== 'running') {
        await Promise.race([this.ctx.resume(), new Promise((r) => setTimeout(r, RESUME_WAIT_MS))]);
      }
      this.armed = this.ctx.state === 'running';
      if (this.armed) {
        this.playToneSequence([
          { freq: 523.25, delay: 0, dur: 0.1, type: 'triangle', gain: 0.18 },
          { freq: 783.99, delay: 0.12, dur: 0.14, type: 'triangle', gain: 0.2 },
        ]);
      }
    } catch {
      this.armed = false;
    }
    this.notify();
    return this.armed;
  }

  disarm(): void {
    this.mutedByUser = true;
    this.armed = false;
    this.notify();
  }

  playNewOrderChime(): void {
    if (!this.armed) return;
    this.playToneSequence([
      { freq: 587.33, delay: 0, dur: 0.14, type: 'triangle', gain: 0.28 },
      { freq: 880.0, delay: 0.16, dur: 0.22, type: 'triangle', gain: 0.32 },
    ]);
  }

  playCancelSiren(): void {
    if (!this.armed) return;
    this.playToneSequence([
      { freq: 880.0, delay: 0, dur: 0.16, type: 'sawtooth', gain: 0.26 },
      { freq: 622.25, delay: 0.18, dur: 0.16, type: 'sawtooth', gain: 0.26 },
      { freq: 880.0, delay: 0.36, dur: 0.18, type: 'sawtooth', gain: 0.3 },
    ]);
  }

  dispose(): void {
    this.armed = false;
    this.listeners.clear();
    if (this.ctx) this.ctx.onstatechange = null;
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
  }

  private playToneSequence(
    notes: ReadonlyArray<{
      freq: number;
      delay: number;
      dur: number;
      type: OscillatorType;
      gain: number;
    }>,
  ): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    try {
      const baseTime = this.ctx.currentTime;
      for (const n of notes) {
        const osc = this.ctx.createOscillator();
        const gainNode = this.ctx.createGain();
        osc.type = n.type;
        osc.frequency.setValueAtTime(n.freq, baseTime + n.delay);

        gainNode.gain.setValueAtTime(0.001, baseTime + n.delay);
        gainNode.gain.exponentialRampToValueAtTime(n.gain, baseTime + n.delay + 0.015);
        gainNode.gain.exponentialRampToValueAtTime(0.001, baseTime + n.delay + n.dur);

        osc.connect(gainNode);
        gainNode.connect(this.ctx.destination);

        osc.start(baseTime + n.delay);
        osc.stop(baseTime + n.delay + n.dur + 0.02);
      }
    } catch {
      // Ignore Web Audio scheduling errors in restricted WebViews.
    }
  }
}

export function createKdsAudio(): KdsAudioController {
  return new KdsAudioController();
}
