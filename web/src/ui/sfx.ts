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
  // 토스터에서 번이 튀어 오름 "툭-띵"
  toast: [[180, 0.04, 'square'], [1175, 0.06, 'triangle', 0.03], [1568, 0.09, 'sine', 0.06]],
  // 배달 기사님 경적 "빵-빵"
  honk: [[349, 0.11, 'square'], [440, 0.11, 'square'], [349, 0.16, 'square', 0.17], [440, 0.16, 'square', 0.17]],
  // 행주 "뽀득"
  squeak: [[1700, 0.03, 'sine'], [2300, 0.04, 'sine', 0.03]],
  // 거름망으로 건짐 "퐁"
  plop: [[330, 0.05, 'sine'], [190, 0.08, 'sine', 0.04]],
  // 음료 컵을 떼면 노즐에서 "똑"
  drip: [[1400, 0.02, 'sine'], [900, 0.03, 'sine', 0.18]],
  // 팀워크 "하이파이브": 짝-짝 + 반짝
  team: [[784, 0.06, 'triangle'], [1047, 0.06, 'triangle', 0.08], [1568, 0.16, 'sine', 0.16], [2093, 0.12, 'sine', 0.24]],
};

/** 배경음(환풍기·웅성·지글)만 끄기. 효과음은 그대로. */
let ambOff = (() => {
  try {
    return localStorage.getItem('bt.amb') === '0';
  } catch {
    return false;
  }
})();
export function isAmbientOff(): boolean {
  return ambOff;
}
export function setAmbientOff(v: boolean): void {
  ambOff = v;
  try {
    localStorage.setItem('bt.amb', v ? '0' : '1');
  } catch {
    /* 무시 */
  }
}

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

/** 휴대폰에서 다른 앱을 다녀오면 브라우저가 오디오를 재워 둡니다(suspended). 다음 소리 때 깨워요. */
function wake(): void {
  if (ctx && ctx.state === 'suspended') void ctx.resume().catch(() => {});
}
if (typeof window !== 'undefined') {
  // 화면을 다시 누르는 순간에도 깨워 둡니다(iOS는 사용자 동작 안에서만 resume 허용)
  window.addEventListener('pointerdown', wake, { capture: true, passive: true });
}

function tone(freq: number, dur: number, type: OscillatorType, delay = 0, vol = 0.08): void {
  ctx ??= new AudioContext();
  wake();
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

/** 휴대폰(터치)에서는 몇몇 순간에 짧게 진동해 손맛을 더해요. 소리를 끄면 진동도 꺼져요. 지원 안 하는 기기는 무시. */
const BUZZ: Partial<Record<Sfx, number | number[]>> = { error: [30, 40, 30], ding: 15, team: [12, 30, 12], trash: 25, fanfare: [20, 40, 20, 40, 40] };
const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
/** 짧은 진동(딩)이 연달아 울리면 손이 웅웅거리기만 해요 → 180ms 안의 짧은 진동은 건너뛰어요(실수·팀워크·팡파르는 항상). */
let lastBuzz = -1e9;
function buzz(s: Sfx): void {
  const v = BUZZ[s];
  if (v === undefined || !coarse) return;
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (typeof v === 'number' && now - lastBuzz < 180) return;
  lastBuzz = now;
  try {
    navigator.vibrate?.(v);
  } catch {
    /* 무시 */
  }
}

export function play(s: Sfx | undefined): void {
  if (!s || muted) return;
  buzz(s);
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

/** 영업 중 주방 분위기: 낮은 환풍기 웅웅 + 손님 웅성(줄이 길수록 조금 커짐). 아주 작게, 음소거면 꺼짐. */
let amb: { hum: GainNode; crowd: GainNode; fry: GainNode; rain: GainNode; srcs: AudioScheduledSourceNode[] } | null = null;
/** level: 손님 웅성(0~1, 음수면 환풍기만, null이면 끔). fry: 튀김기 지글(0~1). rain: 비 오는 날 창밖 빗소리 */
export function ambient(level: number | null, fry = 0, rain = false): void {
  const on = level !== null && !muted && !ambOff;
  try {
    if (!on) {
      if (amb && ctx) {
        const t = ctx.currentTime;
        amb.hum.gain.setTargetAtTime(0, t, 0.3);
        amb.crowd.gain.setTargetAtTime(0, t, 0.3);
        amb.fry.gain.setTargetAtTime(0, t, 0.3);
        amb.rain.gain.setTargetAtTime(0, t, 0.3);
        const old = amb;
        amb = null;
        setTimeout(() => old.srcs.forEach((s) => s.stop()), 1500);
      }
      return;
    }
    if (!ctx) return; // 첫 클릭 전에는 소리를 만들지 않아요
    wake();
    if (!amb) {
      const len = ctx.sampleRate * 2;
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      const noise = (): AudioBufferSourceNode => {
        const n = ctx!.createBufferSource();
        n.buffer = buf;
        n.loop = true;
        return n;
      };
      // 환풍기: 저역 잡음 + 60Hz 근처 웅
      const n1 = noise();
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 180;
      const hum = ctx.createGain();
      hum.gain.value = 0;
      n1.connect(lp).connect(hum).connect(ctx.destination);
      // 손님 웅성: 말소리 대역 잡음이 천천히 출렁
      const n2 = noise();
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 420;
      bp.Q.value = 0.8;
      const crowd = ctx.createGain();
      crowd.gain.value = 0;
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 0.35;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 60;
      lfo.connect(lfoGain).connect(bp.frequency);
      n2.connect(bp).connect(crowd).connect(ctx.destination);
      // 튀김기: 고역 잡음이 빠르게 들쭉날쭉(기름 튀는 소리)
      const n3 = noise();
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 2800;
      const fry = ctx.createGain();
      fry.gain.value = 0;
      const pop = ctx.createGain();
      pop.gain.value = 0.6;
      const crackle = ctx.createOscillator();
      crackle.type = 'sawtooth';
      crackle.frequency.value = 11;
      const crackleDepth = ctx.createGain();
      crackleDepth.gain.value = 0.4;
      crackle.connect(crackleDepth).connect(pop.gain);
      n3.connect(hp).connect(pop).connect(fry).connect(ctx.destination);
      // 빗소리: 600Hz~6kHz 넓은 잡음(쏴아-)
      const n4 = noise();
      const rhp = ctx.createBiquadFilter();
      rhp.type = 'highpass';
      rhp.frequency.value = 600;
      const rlp = ctx.createBiquadFilter();
      rlp.type = 'lowpass';
      rlp.frequency.value = 6000;
      const rainG = ctx.createGain();
      rainG.gain.value = 0;
      n4.connect(rhp).connect(rlp).connect(rainG).connect(ctx.destination);
      n1.start();
      n2.start();
      n3.start();
      n4.start(0, 0.7);
      lfo.start();
      crackle.start();
      amb = { hum, crowd, fry, rain: rainG, srcs: [n1, n2, n3, n4, lfo, crackle] };
    }
    const t = ctx.currentTime;
    // 크기(OfflineAudioContext로 잰 RMS): 효과음 −25dB, 환풍기 약 −42dB, 웅성 −46dB(한산)~−38dB(줄 6명+)
    amb.hum.gain.setTargetAtTime(0.115, t, 0.5);
    // level < 0: 준비·마감(손님 없음) → 환풍기만
    amb.crowd.gain.setTargetAtTime(level! < 0 ? 0 : 0.045 + Math.min(1, level!) * 0.065, t, 0.8);
    amb.fry.gain.setTargetAtTime(Math.min(1, fry) * 0.022, t, 0.4);
    amb.rain.gain.setTargetAtTime(rain ? 0.02 : 0, t, 1.2); // 약 −44dB(계산값) // 바스켓 2개 이상이면 약 −42dB
  } catch {
    /* 오디오를 못 쓰는 환경은 무시 */
  }
}

/** 따르는 소리: 음료는 '쏴-' 하고 컵이 찰수록 음이 올라가요(물 붓는 소리처럼), 소프트아이스크림은 낮고 부드럽게. */
let pourNode: { src: AudioBufferSourceNode; bp: BiquadFilterNode; g: GainNode; kind: string } | null = null;
export function stream(kind: 'soda' | 'soft' | null, fill = 0): void {
  try {
    if (!kind || muted || !ctx) {
      if (pourNode && ctx) {
        const old = pourNode;
        pourNode = null;
        old.g.gain.setTargetAtTime(0, ctx.currentTime, 0.04);
        setTimeout(() => old.src.stop(), 300);
      }
      return;
    }
    if (pourNode && pourNode.kind !== kind) stream(null);
    if (!pourNode) {
      const len = ctx.sampleRate;
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = kind === 'soda' ? 'bandpass' : 'lowpass';
      bp.Q.value = kind === 'soda' ? 1.6 : 0.7;
      const g = ctx.createGain();
      g.gain.value = 0;
      src.connect(bp).connect(g).connect(ctx.destination);
      src.start();
      pourNode = { src, bp, g, kind };
    }
    const t = ctx.currentTime;
    pourNode.bp.frequency.setTargetAtTime(kind === 'soda' ? 900 + Math.min(1.2, fill) * 900 : 380, t, 0.05);
    pourNode.g.gain.setTargetAtTime(kind === 'soda' ? 0.2 : 0.25, t, 0.03); // 약 −33dB / −35dB (효과음 −25dB)
  } catch {
    /* 무시 */
  }
}
