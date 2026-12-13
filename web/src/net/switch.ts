import type { HostEvent } from '../shared/host';
import type { Op, Reply } from '../shared/ops';
import type { SharedState } from '../shared/types';
import type { LocalTransport } from './local';
import type { Transport } from './transport';
import type { WsTransport } from './ws';

/**
 * 작업대 화면이 붙잡는 통신 창구. 혼자(로컬)와 온라인(서버) 사이를 갈아 끼워도
 * 화면 쪽은 그대로 둡니다. 온라인 연결이 아직 준비되지 않았으면 로컬 상태를 보여 줍니다.
 */
export class SwitchTransport implements Transport {
  private inner: Transport;
  private handlers: ((e: HostEvent) => void)[] = [];
  /** 다시 접속하는 동안 보여 줄 마지막 온라인 상태 */
  private lastOnline: SharedState | null = null;

  constructor(readonly local: LocalTransport) {
    this.inner = local;
    local.onEvent((e) => this.emit(local, e));
  }

  get online(): WsTransport | null {
    return this.inner === this.local ? null : (this.inner as WsTransport);
  }

  get playerId(): string {
    return this.inner.playerId || this.local.playerId;
  }

  use(t: LocalTransport | WsTransport): void {
    this.inner = t;
    if (t === this.local) {
      this.lastOnline = null;
      this.local.start();
    } else {
      this.local.stop();
      t.onEvent((e) => this.emit(t, e));
    }
  }

  private emit(from: Transport, e: HostEvent): void {
    if (from !== this.inner) return;
    for (const h of this.handlers) h(e);
  }

  state(): SharedState {
    const ws = this.online;
    if (!ws) return this.local.state();
    if (ws.ready) return (this.lastOnline = ws.state());
    return this.lastOnline ?? this.local.state();
  }

  send(op: Op): Promise<Reply> {
    return this.inner.send(op);
  }

  onEvent(fn: (e: HostEvent) => void): void {
    this.handlers.push(fn);
  }
}
