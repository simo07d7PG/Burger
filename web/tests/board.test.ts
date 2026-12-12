import { describe, expect, it } from 'vitest';
import { BALANCE, MENU } from '../src/data';
import { boardCommand, createBoard, updateBoard, type BoardCommand, type BoardState } from '../src/stations/board';

const selling = MENU.burgers.filter((b) => b.unlock === 'base');

function apply(s: BoardState, cmds: BoardCommand[], now = 0) {
  const ops = [];
  for (const c of cmds) {
    const r = boardCommand(s, c, { now, selling });
    expect(r.ok, `${c.type}: ${r.error}`).toBe(true);
    s = r.state;
    ops.push(...r.ops);
  }
  return { s, ops };
}

function withBun(): BoardState {
  let s = createBoard();
  s = apply(s, [{ type: 'toaster.load' }]).s;
  s = updateBoard(s, BALANCE.board.toastSeconds);
  expect(s.rack).toBe(1);
  return apply(s, [{ type: 'bun.place' }]).s;
}

describe('보드', () => {
  it('토스터 8초, 받침 최대 2개', () => {
    let s = createBoard();
    s = apply(s, [{ type: 'toaster.load' }, { type: 'toaster.load' }]).s;
    expect(boardCommand(s, { type: 'toaster.load' }, { now: 0, selling }).ok).toBe(false);
    s = updateBoard(s, 7.9);
    expect(s.rack).toBe(0);
    s = updateBoard(s, 8);
    expect(s.rack).toBe(2);
    s = apply(s, [{ type: 'toaster.load' }], 8).s;
    s = updateBoard(s, 20);
    expect(s.rack).toBe(2); // 받침이 가득 차 토스터에 남음
    expect(s.toaster.filter((t) => t !== null).length).toBe(1);
  });

  it('토스터 레버를 당기면 빈 칸을 번이 있는 만큼 한 번에 채운다', () => {
    let s = createBoard(BALANCE, 4);
    s = boardCommand(s, { type: 'toaster.load' }, { now: 0, selling }).state;
    const r = boardCommand(s, { type: 'toaster.fill' }, { now: 1, selling });
    expect(r.ok).toBe(true);
    expect(r.state.toaster.every((t) => t !== null)).toBe(true);
    expect(r.ops).toEqual([{ type: 'stock.use', ingredientId: 'bun', qty: 3 }]);
    expect(boardCommand(r.state, { type: 'toaster.fill' }, { now: 2, selling }).ok).toBe(false);
    // 번이 모자라면 있는 만큼만
    let t = createBoard(BALANCE, 4);
    t = { ...t, bins: { ...t.bins, bun: 2 } };
    const r2 = boardCommand(t, { type: 'toaster.fill' }, { now: 0, selling });
    expect(r2.state.toaster.filter((x) => x !== null).length).toBe(2);
    expect(r2.state.bins.bun).toBe(0);
  });

  it('치즈버거를 만들어 포장하면 전달대로', () => {
    const { s, ops } = apply(withBun(), [
      { type: 'patty.add', pattyType: 'patty_beef', enteredAt: 0 },
      { type: 'add', ingredient: 'cheese' },
      { type: 'add', ingredient: 'pickle' },
      { type: 'add', ingredient: 'ketchup' },
      { type: 'crown' },
      { type: 'wrap' },
    ], 10);
    expect(s.spots[0]).toEqual([]);
    expect(ops).toContainEqual({ type: 'pass.put', kind: 'burger:cheese', fresh: true, defect: false });
    expect(s.bins.cheese).toBe(BALANCE.board.bins.cheese - 1);
  });

  it('갓 구움은 패티가 PHU에 들어온 지 45초 이내', () => {
    const { ops } = apply(withBun(), [
      { type: 'patty.add', pattyType: 'patty_chicken', enteredAt: 0 },
      { type: 'add', ingredient: 'lettuce' },
      { type: 'add', ingredient: 'mayo' },
      { type: 'crown' },
      { type: 'wrap' },
    ], 50);
    expect(ops).toContainEqual({ type: 'pass.put', kind: 'burger:chicken', fresh: false, defect: false });
  });

  it('불량 버거: 내보내면 가장 비슷한 레시피 + defect', () => {
    let { s } = apply(withBun(), [
      { type: 'patty.add', pattyType: 'patty_beef', enteredAt: 0 },
      { type: 'crown' },
      { type: 'wrap' },
    ]);
    expect(s.defect).toEqual({ spot: 0, kind: 'burger:classic' });
    // 판정 대기 중에는 다른 조작 불가
    expect(boardCommand(s, { type: 'toaster.load' }, { now: 0, selling }).ok).toBe(false);
    const r = apply(s, [{ type: 'defect.send' }]);
    expect(r.ops).toContainEqual({ type: 'pass.put', kind: 'burger:classic', fresh: true, defect: true });
    s = r.s;
    expect(s.defect).toBeNull();
  });

  it('되돌리기는 재료 손실 없음, 패티는 PHU로 되돌림', () => {
    const { s, ops } = apply(withBun(), [
      { type: 'patty.add', pattyType: 'patty_beef', enteredAt: 3 },
      { type: 'add', ingredient: 'cheese' },
      { type: 'undo' },
      { type: 'undo' },
    ]);
    expect(s.bins.cheese).toBe(BALANCE.board.bins.cheese);
    expect(ops).toContainEqual({ type: 'stock.use', ingredientId: 'cheese', qty: -1 });
    expect(ops).toContainEqual({ type: 'phu.return', pattyType: 'patty_beef', enteredAt: 3 });
    expect(s.spots[0]).toEqual([{ ing: 'bun_bottom' }]);
  });

  it('재료통이 비면 보충, 3초 조작 잠김', () => {
    let s = withBun();
    s = { ...s, bins: { ...s.bins, pickle: 0 } };
    expect(boardCommand(s, { type: 'add', ingredient: 'pickle' }, { now: 0, selling }).ok).toBe(false);
    s = apply(s, [{ type: 'restock', bin: 'pickle' }], 0).s;
    expect(s.bins.pickle).toBe(BALANCE.board.bins.pickle);
    expect(boardCommand(s, { type: 'add', ingredient: 'pickle' }, { now: 2.9, selling }).ok).toBe(false);
    expect(boardCommand(s, { type: 'add', ingredient: 'pickle' }, { now: 3, selling }).ok).toBe(true);
  });

  it('아래층과 너무 어긋나게 놓으면 떨어지고 재료를 잃음', () => {
    let s = withBun();
    const r = boardCommand(s, { type: 'add', ingredient: 'cheese', dx: BALANCE.board.spillOffset + 1 }, { now: 0, selling });
    expect(r).toMatchObject({ ok: true, spilled: true });
    expect(r.state.spots[0]).toEqual([{ ing: 'bun_bottom' }]);
    expect(r.state.bins.cheese).toBe(BALANCE.board.bins.cheese - 1);
    expect(r.ops).toContainEqual({ type: 'stat.waste', ingredientId: 'cheese', qty: 1 });
    // 조금씩 어긋나는 것은 아래층 기준이라 괜찮음
    s = apply(s, [
      { type: 'patty.add', pattyType: 'patty_beef', enteredAt: 0, dx: 40 },
      { type: 'add', ingredient: 'cheese', dx: 80 },
    ]).s;
    expect(s.spots[0].length).toBe(3);
  });

  it('반듯하게 쌓고 뚜껑을 덮으면 완벽', () => {
    let s = withBun();
    s = apply(s, [{ type: 'patty.add', pattyType: 'patty_beef', enteredAt: 0, dx: 5 }, { type: 'add', ingredient: 'pickle', dx: 8 }]).s;
    expect(boardCommand(s, { type: 'crown', dx: 10 }, { now: 0, selling }).perfect).toBe(true);
    expect(boardCommand(s, { type: 'crown', dx: 40 }, { now: 0, selling }).perfect).toBe(false);
  });

  it('작업대 폐기와 두 작업대', () => {
    let s = withBun();
    s = apply(s, [{ type: 'spot.select', spot: 1 }]).s;
    expect(boardCommand(s, { type: 'add', ingredient: 'cheese' }, { now: 0, selling }).ok).toBe(false);
    s = apply(s, [{ type: 'spot.select', spot: 0 }, { type: 'spot.trash' }]).s;
    expect(s.spots[0]).toEqual([]);
  });
});
