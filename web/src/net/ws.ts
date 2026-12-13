import type { HostEvent } from '../shared/host';
import type { Op, Reply } from '../shared/ops';
import type { Role, SharedState } from '../shared/types';
import type { ClientMsg, ServerMsg } from './protocol';
import type { Transport } from './transport';

/**
 * 온라인 통신. 공유 상태는 서버 호스트가 주인이고, 여기서는 받은 상태를 보여 주고 요청을 보냅니다.
 * 작업대는 각자 화면에서 바로 돌기 때문에(낙관적 적용) 조작이 지연 없이 반응합니다.
 */
const STALE_MS = 8000;

export class WsTransport implements Transport {
  playerId = '';
  room = '';
  status: 'connecting' | 'open' | 'closed' = 'connecting';
  error = '';
  /** 서버가 입장을 거절함(없는 방, 가득 찬 방) */
  rejected = false;
  resume: { role: Role; state: unknown } | null = null;
  private ws: WebSocket;
  private shared: SharedState | null = null;
  private baseTime = 0;
  private recvAt = 0;
  private seq = 0;
  private waiting = new Map<number, (r: Reply) => void>();
  private handlers: ((e: HostEvent) => void)[] = [];
  private welcomeCb: (() => void) | null = null;
  /** 서버 시각 − 내 시각(초) */
  private offset = 0;
  /** 마지막으로 서버 메시지를 받은 때(ms). 서버는 틱마다 상태를 보내니 오래 조용하면 죽은 연결이에요. */
  private lastMsgAt = performance.now();

  constructor(url: string, room: string, name: string, pid?: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener('open', () => {
      this.status = 'open';
      this.raw({ t: 'join', room, name, ...(pid ? { pid } : {}) });
      this.raw({ t: 'time', t0: performance.now() / 1000 });
    });
    this.ws.addEventListener('message', (ev) => this.onMessage(JSON.parse(String(ev.data)) as ServerMsg));
    this.ws.addEventListener('close', () => {
      this.status = 'closed';
      for (const fn of this.waiting.values()) fn({ ok: false, error: 'closed' });
      this.waiting.clear();
    });
    this.ws.addEventListener('error', () => {
      this.error = '서버에 연결하지 못했어요';
    });
  }

  onWelcome(fn: () => void): void {
    this.welcomeCb = fn;
  }

  get ready(): boolean {
    return !!this.shared && !!this.playerId;
  }

  private raw(msg: ClientMsg): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  /** 열린 척하는 죽은 연결(휴대폰 잠금 뒤 등)을 끊고 'closed'로 바꿔 다시 접속하게 합니다. */
  watchdog(now = performance.now()): void {
    if (this.status !== 'open' || !this.playerId || now - this.lastMsgAt < STALE_MS) return;
    this.status = 'closed';
    for (const fn of this.waiting.values()) fn({ ok: false, error: 'closed' });
    this.waiting.clear();
    try {
      this.ws.close();
    } catch {
      /* 무시 */
    }
  }

  private onMessage(msg: ServerMsg): void {
    this.lastMsgAt = performance.now();
    switch (msg.t) {
      case 'welcome':
        this.playerId = msg.playerId;
        this.room = msg.room;
        this.resume = msg.resume;
        this.welcomeCb?.();
        break;
      case 'state':
        this.shared = msg.shared;
        this.baseTime = msg.shared.time;
        this.recvAt = performance.now() / 1000;
        break;
      case 'reply': {
        const fn = this.waiting.get(msg.seq);
        this.waiting.delete(msg.seq);
        fn?.({ ok: msg.ok, data: msg.data, error: msg.error });
        break;
      }
      case 'event':
        for (const h of this.handlers) h(msg.event);
        break;
      case 'time': {
        const now = performance.now() / 1000;
        const rtt = now - msg.t0;
        this.offset = msg.serverTime + rtt / 2 - now;
        break;
      }
      case 'error':
        this.error = msg.message;
        if (!this.playerId) this.rejected = true;
        break;
    }
  }

  /** 받은 상태의 시각을 다음 상태가 올 때까지 앞으로 보간합니다(최대 0.3초). */
  state(): SharedState {
    const s = this.shared!;
    if (!s) return s;
    const live = s.phase === 'prep' || s.phase === 'open' || s.phase === 'closing';
    if (live) {
      const dt = Math.min(0.3, performance.now() / 1000 - this.recvAt);
      const t = this.baseTime + dt;
      if (t > s.time) {
        s.clock += t - s.time;
        s.time = t;
      }
    }
    void this.offset;
    return s;
  }

  send(op: Op): Promise<Reply> {
    if (this.ws.readyState !== WebSocket.OPEN) return Promise.resolve({ ok: false, error: 'closed' });
    const seq = ++this.seq;
    return new Promise((resolve) => {
      this.waiting.set(seq, resolve);
      this.raw({ t: 'op', seq, op });
    });
  }

  /** 1초마다 내 작업대 상태를 서버에 맡겨 둡니다(끊기면 AI가 이어받음). */
  reportStation(role: Role, state: unknown): void {
    this.raw({ t: 'station', role, state });
  }

  onEvent(fn: (e: HostEvent) => void): void {
    this.handlers.push(fn);
  }

  close(): void {
    this.ws.close();
  }
}
