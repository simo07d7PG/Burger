import type { Sfx } from '../stations/types';

let ctx: AudioContext | null = null;
let muted = false;

const TONES: Record<Sfx, [number, number, OscillatorType]> = {
  place: [520, 0.05, 'triangle'],
  wrap: [880, 0.12, 'sine'],
  error: [160, 0.15, 'square'],
  ding: [1200, 0.1, 'sine'],
  trash: [110, 0.2, 'sawtooth'],
};

export function setMuted(m: boolean): void {
  muted = m;
}

export function play(s: Sfx | undefined): void {
  if (!s || muted) return;
  try {
    ctx ??= new AudioContext();
    const [freq, dur, type] = TONES[s];
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.08, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + dur);
  } catch {
    /* 오디오를 못 쓰는 환경은 무시 */
  }
}
