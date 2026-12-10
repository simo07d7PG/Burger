import { BALANCE } from '../data';
import { Host } from '../shared/host';
import type { HostEvent } from '../shared/host';
import type { Op, Reply } from '../shared/ops';
import type { Role, SharedState } from '../shared/types';
import { AiTeam } from '../bots/ai';
import type { Transport } from './transport';

/** 혼자 하는 모드: 호스트가 브라우저 안에서 100ms 고정 틱으로 돕니다. */
export class LocalTransport implements Transport {
  readonly host: Host;
  /** 사람이 맡지 않은 포지션을 맡는 규칙 기반 AI 동료 */
  readonly bots: AiTeam;
  speed = 1;
  paused = false;
  private seq = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(readonly playerId: string, opts: { seed?: number; role: Role }) {
    this.host = new Host({ seed: opts.seed ?? Date.now() % 1e9, mode: 'ai' });
    this.host.addPlayer(playerId, '나', opts.role);
    this.bots = new AiTeam(this.host);
    for (const r of ['board', 'fry', 'counter'] as Role[]) this.bots.enabled[r] = r !== opts.role;
  }

  start(): void {
    if (this.timer) return;
    const tickMs = BALANCE.tickMs;
    this.timer = setInterval(() => {
      if (this.paused) return;
      // 배속은 틱 크기를 키우지 않고 틱 횟수를 늘려 규칙이 달라지지 않게 합니다.
      for (let i = 0; i < this.speed; i++) this.step(tickMs / 1000);
    }, tickMs);
  }

  step(dt: number): void {
    this.host.update(dt);
    this.bots.tick(dt);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  state(): SharedState {
    return this.host.state;
  }

  send(op: Op): Promise<Reply> {
    return Promise.resolve(this.host.apply(this.playerId, op, ++this.seq));
  }

  /** 같은 틱 안에서 결과가 바로 필요한 경우(로컬 전용) */
  sendSync(op: Op): Reply {
    return this.host.apply(this.playerId, op, ++this.seq);
  }

  onEvent(fn: (e: HostEvent) => void): void {
    this.host.on(fn);
  }
}
