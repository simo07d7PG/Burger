import type { HostEvent } from '../shared/host';
import type { Op } from '../shared/ops';
import type { Role, SharedState } from '../shared/types';

/** 온라인 메시지(PLAN 8.7절). 모두 JSON. */
export type ClientMsg =
  | { t: 'join'; room: string; name: string; pid?: string }
  | { t: 'op'; seq: number; op: Op }
  | { t: 'station'; role: Role; state: unknown }
  | { t: 'time'; t0: number };

export type ServerMsg =
  | { t: 'welcome'; playerId: string; room: string; serverTime: number; resume: { role: Role; state: unknown } | null }
  | { t: 'state'; shared: SharedState }
  | { t: 'reply'; seq: number; ok: boolean; data?: unknown; error?: string }
  | { t: 'event'; event: HostEvent }
  | { t: 'time'; t0: number; serverTime: number }
  | { t: 'error'; message: string };
