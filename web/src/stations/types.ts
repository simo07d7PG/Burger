import type { Op } from '../shared/ops';

export type Sfx = 'place' | 'wrap' | 'error' | 'ding' | 'trash' | 'register' | 'fanfare' | 'sizzle' | 'sweep' | 'alert' | 'beep' | 'clink' | 'stamp' | 'bell' | 'team' | 'ticket' | 'honk' | 'toast' | 'squeak' | 'plop' | 'drip';

export interface StationResult<S> {
  state: S;
  ok: boolean;
  ops: Op[];
  error?: string;
  sfx?: Sfx;
  /** 재료가 아래층에서 너무 벗어나 떨어졌음(재료 손실) */
  spilled?: boolean;
  /** 모든 층이 반듯하게 쌓였음(연출용) */
  perfect?: boolean;
}
