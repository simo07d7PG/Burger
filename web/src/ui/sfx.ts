import type { Sfx } from '../stations/types';

let ctx: AudioContext | null = null;
let muted = (() => {
  try {
    return localStorage.getItem('bt.mute') === '1';
  } catch {
    return false;
  }
})();

/** 음 하나: [주파수, 길이(초), 파형, 시작 지연(초)] */
type Note = [number, number, OscillatorType, number?];

const SOUNDS: Record<Sfx, Note[]> = {
  place: [[520, 0.05, 'triangle']],
  wrap: [[660, 0.08, 'sine'], [990, 0.12, 'sine', 0.07]],
  error: [[160, 0.15, 'square']],
  ding: [[1200, 0.1, 'sine']],
  trash: [[110, 0.2, 'sawtooth']],
  // 결제: 금전등록기 "철컥-띵"
  register: [[300, 0.04, 'square'], [1568, 0.09, 'sine', 0.05], [2093, 0.14, 'sine', 0.11]],
  // 손님에게 건넴: 짧은 팡파르(도-미-솔)
  fanfare: [[523, 0.09, 'triangle'], [659, 0.09, 'triangle', 0.09], [784, 0.2, 'triangle', 0.18]],
  // 기름에 담금: 낮게 지글
  sizzle: [[90, 0.25, 'sawtooth'], [140, 0.2, 'sawtooth', 0.05]],
  // 쓸어 담기 한 개(음높이는 playSweep이 올림)
  sweep: [[600, 0.05, 'triangle']],
  // 솔로: 다른 자리가 급함 "띠-딩"
  // 프라이어 완료 "삐삐"
  // 얼음 컵 "짤랑"
  clink: [[2637, 0.04, 'triangle'], [3136, 0.05, 'triangle', 0.05], [2349, 0.06, 'triangle', 0.1]],
  beep: [[1760, 0.07, 'square'], [1760, 0.07, 'square', 0.13]],
  // 라스트 오더·마감 종 "딩-동"
  bell: [[1318, 0.35, 'sine'], [988, 0.5, 'sine', 0.32]],
  // 영수증 도장 "쿵"
  stamp: [[70, 0.12, 'square'], [140, 0.06, 'triangle', 0.02]],
  alert: [[880, 0.07, 'square'], [1320, 0.12, 'square', 0.09]],
  // 새 주문표 "띵-동"(주방 모니터)
  ticket: [[880, 0.06, 'sine'], [1175, 0.11, 'sine', 0.08]],
  // 배달 기사님 경적 "빵-빵"
  honk: [[349, 0.11, 'square'], [440, 0.11, 'square'], [349, 0.16, 'square', 0.17], [440, 0.16, 'square', 0.17]],
  // 팀워크 "하이파이브": 짝-짝 + 반짝
  team: [[784, 0.06, 'triangle'], [1047, 0.06, 'triangle', 0.08], [1568, 0.16, 'sine', 0.16], [2093, 0.12, 'sine', 0.24]],
};

export function isMuted(): boolean {
  return muted;
}

export function setMuted(m: boolean): void {
  muted = m;
  try {
    localStorage.setItem('bt.mute', m ? '1' : '0');
  } catch {
    /* 무시 */
  }
}

function tone(freq: number, dur: number, type: OscillatorType, delay = 0, vol = 0.08): void {
  ctx ??= new AudioContext();
  const t = ctx.currentTime + delay;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.value = freq;
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(ctx.destination);
  o.start(t);
  o.stop(t + dur);
}

export function play(s: Sfx | undefined): void {
  if (!s || muted) return;
  try {
    for (const [f, d, type, delay] of SOUNDS[s]) tone(f, d, type, delay ?? 0);
  } catch {
    /* 오디오를 못 쓰는 환경은 무시 */
  }
}

/** 쓸어 담을 때 n번째 집기마다 음이 반음씩 올라갑니다(도레미 느낌). */
export function playSweep(n: number): void {
  if (muted) return;
  try {
    tone(523 * Math.pow(2, Math.min(n, 12) / 12 * 2), 0.06, 'triangle');
  } catch {
    /* 무시 */
  }
}

/** 재료마다 다른 '올림' 소리: 패티는 묵직하게, 채소는 아삭, 소스는 철퍽 */
const LAYER: [RegExp, Note[]][] = [
  [/^patty/, [[95, 0.12, 'sawtooth'], [65, 0.14, 'sine', 0.02]]],
  [/^(lettuce|onion|pickle|tomato)$/, [[1900, 0.03, 'square'], [2500, 0.03, 'square', 0.035]]],
  [/^(ketchup|mayo|bbq|bulgogi)$/, [[190, 0.08, 'sine'], [130, 0.1, 'sine', 0.05]]],
  [/^cheese$/, [[330, 0.07, 'sine']]],
  [/^bacon$/, [[210, 0.07, 'sawtooth'], [260, 0.05, 'sawtooth', 0.04]]],
  [/^egg$/, [[520, 0.09, 'sine']]],
  [/^ice$/, [[2637, 0.04, 'triangle'], [3136, 0.05, 'triangle', 0.05]]],
  [/^bun/, [[440, 0.05, 'triangle']]],
];
export function playLayer(ing: string): void {
  if (muted) return;
  const notes = LAYER.find(([re]) => re.test(ing))?.[1] ?? SOUNDS.place;
  try {
    for (const [f, d, type, delay] of notes) tone(f, d, type, delay ?? 0);
  } catch {
    /* 무시 */
  }
}
