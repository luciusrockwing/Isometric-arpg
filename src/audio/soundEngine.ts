export class SoundEngine {
  private ctx: AudioContext | null = null;
  private enabled = true;
  private volume = 0.75;

  public setConfig(enabled: boolean, volume: number): void {
    this.enabled = enabled;
    this.volume = Math.max(0, Math.min(1, volume));
  }

  private ensureContext(): AudioContext | null {
    if (!this.enabled || this.volume <= 0.01) return null;
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        try {
          this.ctx = new AudioCtx();
        } catch {
          return null;
        }
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public unlock(): void {
    this.ensureContext();
  }

  public playTone(
    freqStart: number,
    freqEnd: number,
    duration: number,
    type: OscillatorType,
    gainPeak: number,
  ): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    const jitter = 0.94 + Math.random() * 0.12;
    osc.frequency.setValueAtTime(freqStart * jitter, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd * jitter), now + duration);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainPeak * this.volume, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  public playSwing(heavy: boolean): void {
    this.playTone(heavy ? 180 : 280, heavy ? 55 : 95, heavy ? 0.22 : 0.13, 'triangle', heavy ? 0.18 : 0.12);
  }

  public playHit(heavy: boolean): void {
    this.playTone(heavy ? 150 : 220, 42, heavy ? 0.24 : 0.14, 'sawtooth', heavy ? 0.24 : 0.16);
  }

  public playParry(): void {
    this.playTone(920, 1480, 0.26, 'sine', 0.22);
    this.playTone(620, 410, 0.2, 'triangle', 0.15);
  }

  public playBlock(): void {
    this.playTone(140, 62, 0.14, 'square', 0.16);
  }

  public playHeal(): void {
    this.playTone(440, 660, 0.28, 'sine', 0.14);
  }

  public playShrineRest(): void {
    this.playTone(330, 495, 0.45, 'sine', 0.16);
    this.playTone(495, 660, 0.5, 'triangle', 0.12);
  }

  public playBoltFire(isSunBolt = false): void {
    this.playTone(isSunBolt ? 540 : 390, isSunBolt ? 160 : 110, isSunBolt ? 0.16 : 0.09, 'sawtooth', isSunBolt ? 0.16 : 0.09);
  }

  public playExplosion(isSunBlast = false): void {
    this.playTone(isSunBlast ? 210 : 135, 34, isSunBlast ? 0.34 : 0.28, 'sawtooth', isSunBlast ? 0.22 : 0.18);
    this.playTone(95, 28, 0.36, 'triangle', 0.18);
  }

  public dispose(): void {
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
