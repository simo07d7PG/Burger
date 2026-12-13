import { BALANCE } from '../src/data';
import { Host, type HostEvent } from '../src/shared/host';
import { AiTeam } from '../src/bots/ai';
import type { Role } from '../src/shared/types';
import type { ClientMsg, ServerMsg } from '../src/net/protocol';
import { validOp } from '../src/net/validate';

/** 소켓 대신 쓸 수 있는 최소 인터페이스(테스트에서 가짜 소켓을 넣음) */
export interface Conn {
  send(data: string): void;
  close(): void;
}

interface Member {
  id: string;
  name: string;
  conn: Conn | null;
  /** 마지막으로 받은 작업대 상태(끊기면 AI가 이어받음) */
  station: { role: Role; state: unknown } | null;
}

const ROLES: Role[] = ['board', 'fry', 'counter'];

/**
 * 방 하나: 서버에서 도는 호스트(공유 상태의 주인) + 빈 포지션을 채우는 AI.
 * 100ms마다 호스트를 진행하고 공유 상태를 모두에게 보냅니다.
 */
export class Room {
  readonly host: Host;
  readonly bots: AiTeam;
  private members = new Map<string, Member>();
  private nextId = 1;
  private timer: ReturnType<typeof setInterval> | null = null;
  private badOps = new Set<string>();
  lastActive = Date.now();

  constructor(readonly code: string, seed = Date.now() % 1e9) {
    this.host = new Host({ seed, mode: 'online' });
    this.bots = new AiTeam(this.host, 'pro');
    this.host.on((e: HostEvent) => this.broadcast({ t: 'event', event: e }));
    this.syncBots();
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.step(BALANCE.tickMs / 1000), BALANCE.tickMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  step(dt: number): void {
    this.host.update(dt);
    try {
      this.bots.tick(dt);
    } catch (e) {
      // 이어받은 작업대 상태가 깨져 있으면 AI가 매 틱 넘어져요 → 새 작업대로 다시 차리고 계속합니다.
      console.warn(`[${this.code}] AI 오류, 작업대 초기화:`, (e as Error).message);
      for (const r of ROLES) this.bots.workers[r].reset();
    }
    this.broadcastState();
  }

  get humans(): number {
    return [...this.members.values()].filter((m) => m.conn).length;
  }

  /** 입장. 같은 이름의 끊긴 자리가 있으면 그 자리를 돌려받습니다. */
  join(conn: Conn, name: string, pid?: string): string | null {
    this.lastActive = Date.now();
    // 자리 번호를 들고 왔는데 옛 연결이 아직 살아 있는 척하면(휴대폰 잠금 등) 그 연결을 밀어내고 이어서 앉아요.
    const mine = pid ? this.members.get(pid) : undefined;
    if (mine && mine.name === name && mine.conn) {
      const old = mine.conn;
      mine.conn = conn;
      try {
        old.close();
      } catch {
        /* 무시 */
      }
      // 작업대는 AI가 손대지 않았으니 이 기기에 있던 그대로 이어 갑니다(resume 없음).
      this.send(conn, { t: 'welcome', playerId: mine.id, room: this.code, serverTime: this.host.state.time, resume: null });
      this.broadcastState();
      return mine.id;
    }
    const back = (mine && !mine.conn && mine.name === name ? mine : undefined) ?? [...this.members.values()].find((m) => !m.conn && m.name === name);
    if (back) {
      back.conn = conn;
      this.host.setConnected(back.id, true);
      const role = this.host.state.players.find((p) => p.id === back.id)?.role ?? null;
      // AI가 그동안 돌린 작업대를 돌려줍니다.
      const resume = role ? { role, state: this.bots.workers[role].state } : null;
      this.syncBots();
      this.send(conn, { t: 'welcome', playerId: back.id, room: this.code, serverTime: this.host.state.time, resume });
      this.broadcastState();
      return back.id;
    }
    if (this.humans >= 3) {
      this.send(conn, { t: 'error', message: '방이 가득 찼어요(3명)' });
      return null;
    }
    const id = `p${this.nextId++}`;
    this.members.set(id, { id, name, conn, station: null });
    const free = ROLES.find((r) => !this.host.state.players.some((p) => p.role === r && !p.bot)) ?? null;
    this.host.addPlayer(id, name, free);
    this.syncBots();
    this.send(conn, { t: 'welcome', playerId: id, room: this.code, serverTime: this.host.state.time, resume: null });
    this.broadcastState();
    return id;
  }

  /** 끊김: 그 포지션은 마지막 작업대 상태에서 AI가 이어받습니다. */
  leave(id: string, conn?: Conn): void {
    const m = this.members.get(id);
    if (!m) return;
    if (conn && m.conn !== conn) return; // 이미 새 연결이 그 자리를 이어받았어요

    m.conn = null;
    this.host.setConnected(id, false);
    const role = this.host.state.players.find((p) => p.id === id)?.role;
    this.syncBots();
    if (role && m.station?.role === role && m.station.state) {
      try {
        this.bots.workers[role].takeOver(m.station.state);
      } catch {
        this.bots.workers[role].reset();
      }
    }
    // 로비에서 나간 사람은 자리를 비웁니다.
    if (this.host.state.phase === 'lobby') {
      this.members.delete(id);
      this.host.removePlayer(id);
      this.syncBots();
    }
    this.broadcastState();
  }

  handle(id: string, raw: string): void {
    const m = this.members.get(id);
    if (!m?.conn) return;
    this.lastActive = Date.now();
    let msg: ClientMsg;
    try {
      msg = JSON.parse(raw) as ClientMsg;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'op') {
      // 깨진 요청 한 줄이 서버 전체(모든 방)를 끄지 않게: 모양을 확인하고, 처리 중 오류는 이 요청만 실패로 답해요.
      if (typeof msg.seq !== 'number') return;
      if (!validOp(msg.op)) {
        // 플레이테스트 때 정상 요청이 막히는지 찾을 수 있게 종류만 남겨요(방마다 종류별 1번)
        const k = String((msg.op as { type?: unknown } | null)?.type).slice(0, 24);
        if (!this.badOps.has(k)) {
          this.badOps.add(k);
          console.warn(`[${this.code}] 막은 요청: ${k}`);
        }
        this.send(m.conn, { t: 'reply', seq: msg.seq, ok: false, error: 'bad-op' });
        return;
      }
      let r: ReturnType<Host['apply']>;
      try {
        r = this.host.apply(id, msg.op, msg.seq);
      } catch {
        r = { ok: false, error: 'bad op' } as ReturnType<Host['apply']>;
      }
      if (!r) r = { ok: false, error: 'unknown op' } as ReturnType<Host['apply']>;
      if (msg.op.type === 'role.select') this.syncBots();
      this.send(m.conn, { t: 'reply', seq: msg.seq, ok: r.ok, data: r.data, error: r.error });
      this.broadcastState();
    } else if (msg.t === 'station') {
      if (!ROLES.includes(msg.role) || !msg.state || typeof msg.state !== 'object') return;
      m.station = { role: msg.role, state: msg.state };
    } else if (msg.t === 'time') {
      if (typeof msg.t0 !== 'number') return;
      this.send(m.conn, { t: 'time', t0: msg.t0, serverTime: this.host.state.time });
    }
  }

  /** 사람이 맡지 않은 포지션은 AI가 맡습니다. */
  private syncBots(): void {
    for (const r of ROLES) this.bots.enabled[r] = !this.host.state.players.some((p) => p.role === r && !p.bot);
  }

  private send(conn: Conn, msg: ServerMsg): void {
    try {
      conn.send(JSON.stringify(msg));
    } catch {
      /* 닫힌 소켓 무시 */
    }
  }

  private broadcast(msg: ServerMsg): void {
    const data = JSON.stringify(msg);
    for (const m of this.members.values()) if (m.conn) try { m.conn.send(data); } catch { /* 무시 */ }
  }

  private broadcastState(): void {
    this.broadcast({ t: 'state', shared: this.host.state });
  }
}
