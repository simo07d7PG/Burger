import type { Op } from '../shared/ops';

export type Sfx = 'place' | 'wrap' | 'error' | 'ding' | 'trash';

export interface StationResult<S> {
  state: S;
  ok: boolean;
  ops: Op[];
  error?: string;
  sfx?: Sfx;
}
