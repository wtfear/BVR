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

class KdsAudioController {
  private ctx: AudioContext | null = null;
  private armed = false;

  isArmed(): boolean {
    return this.armed;
  }

  async arm(): Promise<boolean> {
    const Ctor = getAudioContextCtor();
    if (!Ctor) {
      this.armed = false;
      return false;
    }
    try {
      if (!this.ctx || this.ctx.state === 'closed') {
        this.ctx = new Ctor();
      }
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      this.armed = this.ctx.state === 'running';
      if (this.armed) {
        this.playToneSequence([
          { freq: 523.25, delay: 0, dur: 0.1, type: 'triangle', gain: 0.18 },
          { freq: 783.99, delay: 0.12, dur: 0.14, type: 'triangle', gain: 0.2 },
        ]);
      }
      return this.armed;
    } catch {
      this.armed = false;
      return false;
    }
  }

  disarm(): void {
    this.armed = false;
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
