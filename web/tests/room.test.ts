import { describe, expect, it } from 'vitest';
import { Room, type Conn } from '../server/room';
import type { ServerMsg } from '../src/net/protocol';

class FakeConn implements Conn {
  msgs: ServerMsg[] = [];
  send(data: string): void {
    this.msgs.push(JSON.parse(data) as ServerMsg);
  }
  close(): void {}
  last<T extends ServerMsg['t']>(t: T): Extract<ServerMsg, { t: T }> | undefined {
    return [...this.msgs].reverse().find((m) => m.t === t) as Extract<ServerMsg, { t: T }> | undefined;
  }
}

const op = (room: Room, id: string, seq: number, o: unknown) => room.handle(id, JSON.stringify({ t: 'op', seq, op: o }));

describe('온라인 방', () => {
  it('입장하면 빈 포지션을 차례로 받고 나머지는 AI가 맡는다', () => {
    const room = new Room('TEST', 1);
    const a = new FakeConn();
    const b = new FakeConn();
    const ida = room.join(a, '가')!;
    expect(room.join(b, '나')).toBeTruthy();
    expect(a.last('welcome')?.playerId).toBe(ida);
    const roles = room.host.state.players.map((p) => p.role);
    expect(roles).toEqual(['board', 'fry']);
    expect(room.bots.enabled).toEqual({ board: false, fry: false, counter: true });
    expect(b.last('state')?.shared.players.length).toBe(2);
  });

  it('4번째 사람은 거절된다', () => {
    const room = new Room('FULL', 1);
    for (const n of ['a', 'b', 'c']) expect(room.join(new FakeConn(), n)).toBeTruthy();
    const d = new FakeConn();
    expect(room.join(d, 'd')).toBeNull();
    expect(d.last('error')).toBeTruthy();
  });

  it('요청에 seq로 답하고, 이미 사람이 맡은 포지션은 고를 수 없다', () => {
    const room = new Room('ROLE', 1);
    const a = new FakeConn();
    const b = new FakeConn();
    const ida = room.join(a, '가')!;
    const idb = room.join(b, '나')!;
    op(room, idb, 7, { type: 'role.select', role: 'board' });
    expect(b.last('reply')).toMatchObject({ seq: 7, ok: false, error: 'taken' });
    op(room, idb, 8, { type: 'role.select', role: 'counter' });
    expect(b.last('reply')).toMatchObject({ seq: 8, ok: true });
    expect(room.bots.enabled).toEqual({ board: false, fry: true, counter: false });
    void ida;
  });

  it('모두 준비하면 하루가 시작되고, 시간이 흐른다', () => {
    const room = new Room('DAY', 1);
    const a = new FakeConn();
    const b = new FakeConn();
    const ida = room.join(a, '가')!;
    const idb = room.join(b, '나')!;
    op(room, ida, 1, { type: 'ready', on: true });
    expect(room.host.state.phase).toBe('lobby');
    op(room, idb, 1, { type: 'ready', on: true });
    expect(room.host.state.phase).toBe('prep');
    for (let i = 0; i < 10; i++) room.step(0.1);
    expect(a.last('state')!.shared.time).toBeGreaterThan(0.9);
  });

  it('영업 중 끊기면 AI가 마지막 작업대를 이어받고, 같은 이름으로 돌아오면 자리를 돌려받는다', () => {
    const room = new Room('BACK', 1);
    const a = new FakeConn();
    const ida = room.join(a, '가')!;
    op(room, ida, 1, { type: 'ready', on: true });
    for (let i = 0; i < 5; i++) room.step(0.1);
    // 보드 상태를 서버에 맡겨 둠(AI가 만든 초기 상태를 흉내)
    room.bots.workers.board.tick(0.1);
    const snap = structuredClone(room.bots.workers.board.state);
    room.handle(ida, JSON.stringify({ t: 'station', role: 'board', state: snap }));
    room.leave(ida);
    expect(room.host.state.players[0].bot).toBe(true);
    expect(room.bots.enabled.board).toBe(true);
    for (let i = 0; i < 30; i++) room.step(0.1);
    const a2 = new FakeConn();
    expect(room.join(a2, '가')).toBe(ida);
    const w = a2.last('welcome')!;
    expect(w.resume?.role).toBe('board');
    expect(w.resume?.state).toBeTruthy();
    expect(room.bots.enabled.board).toBe(false);
    expect(room.host.state.players[0].bot).toBe(false);
  });

  it('로비에서 나가면 자리가 사라진다', () => {
    const room = new Room('LOBBY', 1);
    const ida = room.join(new FakeConn(), '가')!;
    room.join(new FakeConn(), '나');
    room.leave(ida);
    expect(room.host.state.players.map((p) => p.name)).toEqual(['나']);
    expect(room.humans).toBe(1);
  });

  it('죽은 연결을 서버가 아직 모를 때 자리 번호로 다시 붙으면 그 자리를 이어받고, 옛 연결의 끊김은 무시한다', () => {
    const room = new Room('TAKE', 1);
    const a = new FakeConn();
    const ida = room.join(a, '손님')!;
    room.join(new FakeConn(), '손님');
    op(room, ida, 1, { type: 'ready', on: true });
    const a2 = new FakeConn();
    expect(room.join(a2, '손님', ida)).toBe(ida);
    expect(a2.last('welcome')).toMatchObject({ playerId: ida, resume: null });
    expect(room.humans).toBe(2);
    room.leave(ida, a); // 옛 연결이 뒤늦게 닫힘
    expect(room.humans).toBe(2);
    expect(room.host.state.players.find((p) => p.id === ida)?.bot).toBeFalsy();
    // 남의 자리 번호로는 이어받을 수 없어요(이름이 달라서)
    expect(room.join(new FakeConn(), '다른이', ida)).not.toBe(ida);
  });

  it('깨진 요청·작업대 상태로는 방이 멈추지 않는다', () => {
    const room = new Room('BAD', 1);
    const a = new FakeConn();
    const ida = room.join(a, '가')!;
    for (const raw of ['null', '[]', '{"t":"op","seq":1,"op":null}', '{"t":"op","seq":2}', '{"t":"op","seq":3,"op":{"type":"nope"}}', '{"t":"station","role":"zzz","state":5}', '{"t":"time"}'])
      expect(() => room.handle(ida, raw)).not.toThrow();
    expect(a.last('reply')).toMatchObject({ seq: 3, ok: false });
    op(room, ida, 4, { type: 'ready', on: true });
    for (let i = 0; i < 5; i++) room.step(0.1);
    // 엉터리 작업대를 남기고 끊기면 AI가 이어받다 넘어져도 새 작업대로 다시 차려요
    room.handle(ida, JSON.stringify({ t: 'station', role: 'board', state: { junk: 1 } }));
    room.leave(ida);
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect(() => {
        for (let i = 0; i < 20; i++) room.step(0.1);
      }).not.toThrow();
    } finally {
      console.warn = warn;
    }
    expect(room.host.state.time).toBeGreaterThan(2);
  });
});
