import { BALANCE, KEYMAP, MENU } from '../data';
import type { Transport } from '../net/transport';
import { sellingMenus } from '../shared/orders';
import type { SharedState } from '../shared/types';
import { boardCommand, canAddLayer, createBoard, isFreshBurger, isLocked, PATTY_TYPES, updateBoard, type BoardCommand, type BoardState, type Layer } from '../stations/board';
import { delegate, el, esc, setHtml } from './dom';
import { ingEmoji, ingName } from './format';
import { play } from './sfx';

const KEY_OF: Record<string, string> = Object.fromEntries(
  Object.entries(KEYMAP.board).map(([k, a]) => [a, k === ' ' ? 'Space' : k === 'Backspace' ? '⌫' : k.toUpperCase()]),
);
const BIN_ORDER = ['cheese', 'lettuce', 'tomato', 'onion', 'pickle', 'bacon', 'ketchup', 'mayo', 'bbq'];

/** 보드 작업대 화면과 조작. 규칙은 stations/board.ts에 있고 여기서는 입력·그리기만 합니다. */
export class BoardView {
  state: BoardState = createBoard();
  private msg: { text: string; until: number } | null = null;
  private els: Record<string, HTMLElement> = {};
  private busy = false;

  constructor(private root: HTMLElement, private t: Transport) {
    root.classList.add('board');
    const layout = el('div', 'board-grid', root);
    const mk = (name: string, cls: string, title?: string) => {
      const box = el('section', `area ${cls}`, layout);
      if (title) el('h3', '', box).textContent = title;
      this.els[name] = el('div', 'area-body', box);
    };
    mk('phu', 'a-phu', 'A  PHU');
    mk('toaster', 'b-toaster', 'B  토스터');
    mk('spot0', 'c-spot c1', 'C1  작업대 1');
    mk('spot1', 'c-spot c2', 'C2  작업대 2');
    mk('pack', 'e-pack', 'E  포장 · 폐기');
    mk('bins', 'd-bins', 'D  재료통');
    this.els.msg = el('div', 'board-msg', root);
    delegate(root, (act) => this.act(act));
  }

  reset(): void {
    this.state = createBoard();
  }

  private now(): number {
    return this.t.state().time;
  }

  private ctx() {
    const s = this.t.state();
    const selling = sellingMenus(s.day, s.owned.menus);
    return { now: s.time, selling: MENU.burgers.filter((b) => selling.has(b.id)) };
  }

  private canWork(): boolean {
    const p = this.t.state().phase;
    return p === 'prep' || p === 'open' || p === 'closing';
  }

  handleKey(key: string): boolean {
    const k = key.length === 1 ? key.toLowerCase() : key;
    const act = KEYMAP.board[k];
    if (!act) return false;
    this.act(act);
    return true;
  }

  private say(text: string): void {
    this.msg = { text, until: performance.now() + 1500 };
  }

  private dispatch(cmd: BoardCommand): boolean {
    const r = boardCommand(this.state, cmd, this.ctx());
    play(r.sfx);
    if (!r.ok) {
      if (r.error) this.say(r.error);
      return false;
    }
    this.state = r.state;
    for (const op of r.ops) void this.t.send(op);
    return true;
  }

  act(action: string): void {
    if (!this.canWork()) return;
    const [name, arg] = action.split(':');
    switch (name) {
      case 'spot':
        this.dispatch({ type: 'spot.select', spot: Number(arg) });
        break;
      case 'spotsel': // 작업대를 클릭하면 선택
        this.dispatch({ type: 'spot.select', spot: Number(arg) });
        break;
      case 'toaster':
        this.dispatch({ type: 'toaster.load' });
        break;
      case 'bun':
        this.dispatch({ type: 'bun.place' });
        break;
      case 'crown':
        this.dispatch({ type: 'crown' });
        break;
      case 'wrap':
        this.dispatch({ type: 'wrap' });
        break;
      case 'undo':
        this.dispatch({ type: 'undo' });
        break;
      case 'trash':
        this.dispatch({ type: 'spot.trash' });
        break;
      case 'add':
        this.dispatch({ type: 'add', ingredient: arg });
        break;
      case 'restock':
        this.dispatch({ type: 'restock', bin: arg });
        break;
      case 'defect.send':
        this.dispatch({ type: 'defect.send' });
        break;
      case 'defect.trash':
        this.dispatch({ type: 'defect.trash' });
        break;
      case 'patty':
        void this.takePatty(arg);
        break;
    }
  }

  /** 패티는 공유물(PHU)이라 호스트에 꺼내기를 요청한 뒤 올립니다. */
  private async takePatty(type: string): Promise<void> {
    if (this.busy) return;
    if (!canAddLayer(this.state, this.now())) {
      this.dispatch({ type: 'patty.add', pattyType: type, enteredAt: 0 }); // 오류 메시지용
      return;
    }
    this.busy = true;
    try {
      const r = await this.t.send({ type: 'phu.take', pattyType: type });
      if (!r.ok) {
        play('error');
        this.say(`PHU에 ${ingName(type)}가 없음`);
        return;
      }
      if (!this.dispatch({ type: 'patty.add', pattyType: type, enteredAt: r.data as number })) {
        void this.t.send({ type: 'phu.return', pattyType: type, enteredAt: r.data as number });
      }
    } finally {
      this.busy = false;
    }
  }

  render(shared: SharedState): void {
    const now = shared.time;
    this.state = updateBoard(this.state, now);
    const s = this.state;
    const bal = BALANCE;
    const locked = isLocked(s, now);
    this.root.classList.toggle('locked', locked);

    // A PHU
    setHtml(
      this.els.phu,
      `<div class="phu-slots">${shared.phu
        .map((slot) => {
          const cells = Array.from({ length: bal.phu.capacity }, (_, i) => {
            const p = slot.patties[i];
            if (!p) return `<span class="cell empty"></span>`;
            const fresh = now - p.enteredAt <= bal.phu.freshSeconds;
            return `<span class="cell ${fresh ? 'fresh' : ''}">${ingEmoji(slot.type!)}</span>`;
          }).join('');
          const act = slot.type ? `data-act="patty:${slot.type}"` : '';
          return `<div class="phu-slot ${slot.type ? '' : 'none'}" ${act}><div class="phu-name">${slot.type ? ingName(slot.type) : '빈 칸'}</div><div class="cells">${cells}</div></div>`;
        })
        .join('')}</div><div class="hint">✨ = 갓 구움(${bal.phu.freshSeconds}초 이내)</div>`,
    );

    // B 토스터
    setHtml(
      this.els.toaster,
      `<div class="toaster">${s.toaster
        .map((doneAt) => {
          if (doneAt === null) return `<div class="slot empty">빈 구멍</div>`;
          const left = Math.max(0, doneAt - now);
          const pct = Math.round((1 - left / bal.board.toastSeconds) * 100);
          return `<div class="slot busy"><div class="bar"><i style="width:${pct}%"></i></div>${left > 0 ? `${left.toFixed(1)}초` : '받침 대기'}</div>`;
        })
        .join('')}</div>
       <div class="rack">받침: ${'🍞'.repeat(s.rack)}${'·'.repeat(Math.max(0, bal.board.rackMax - s.rack))}</div>
       <div class="btns"><button data-act="toaster">번 넣기 <kbd>T</kbd></button><span class="small">번 ${s.bins.bun}/${bal.board.bins.bun}</span>
       <button class="restock" data-act="restock:bun">보충</button></div>`,
    );

    // C 작업대
    for (let i = 0; i < s.spots.length; i++) {
      const stack = s.spots[i];
      const sel = s.selected === i;
      const defect = s.defect?.spot === i;
      const fresh = stack.length > 0 && isFreshBurger(stack, now);
      setHtml(
        this.els[`spot${i}`],
        `<div class="spot ${sel ? 'selected' : ''} ${defect ? 'defect' : ''}" data-act="spotsel:${i}">
          <div class="spot-key">${i + 1}</div>
          ${fresh ? '<div class="fresh-tag">✨갓 구움</div>' : ''}
          <div class="stack">${stack.length === 0 ? '<div class="empty-spot">비어 있음</div>' : stack.map((l, j) => layerHtml(l, j === stack.length - 1)).join('')}</div>
        </div>`,
      );
    }

    // E 포장
    const ctx = this.ctx();
    if (s.defect) {
      const name = MENU.burgers.find((b) => b.id === s.defect!.kind)?.name ?? s.defect.kind;
      setHtml(
        this.els.pack,
        `<div class="defect-box">⚠ 불량 버거<br><span class="small">어느 레시피와도 맞지 않습니다.<br>내보내면 <b>${esc(name)}</b>(으)로 나가고 전달 시 환불됩니다.</span>
         <div class="btns"><button data-act="defect.send">내보내기</button><button class="danger" data-act="defect.trash">폐기</button></div></div>`,
      );
    } else {
      setHtml(
        this.els.pack,
        `<div class="btns col">
          <button data-act="bun">아래 번 놓기 <kbd>B</kbd></button>
          <button data-act="crown">위 번 덮기 <kbd>Space</kbd></button>
          <button class="primary" data-act="wrap">포장 → 전달대 <kbd>Enter</kbd></button>
          <button data-act="undo">되돌리기 <kbd>⌫</kbd></button>
          <button class="danger" data-act="trash">작업대 폐기</button>
        </div>
        <div class="recipes">${ctx.selling
          .map((b) => `<div class="recipe"><b>${esc(b.name)}</b> ${b.recipe.slice(1, -1).map((r) => ingEmoji(r)).join('')}</div>`)
          .join('')}</div>`,
      );
    }

    // D 재료통
    const pattyCount = (type: string) => shared.phu.filter((p) => p.type === type).reduce((n, p) => n + p.patties.length, 0);
    const selling = new Set(ctx.selling.flatMap((b) => b.recipe));
    const patties = PATTY_TYPES.filter((p) => selling.has(p))
      .map(
        (p) => `<button class="bin patty" data-act="patty:${p}"><span class="emoji">${ingEmoji(p)}</span><span class="nm">${ingName(p)}</span>
        <span class="cnt">PHU ${pattyCount(p)}</span><kbd>${KEY_OF[`patty:${p}`]}</kbd></button>`,
      )
      .join('');
    const bins = BIN_ORDER.map((b) => {
      const cap = (bal.board.bins as Record<string, number>)[b];
      const n = s.bins[b];
      const low = n <= Math.ceil(cap / 4);
      const restocking = s.lockBin === b;
      return `<div class="bin-wrap"><button class="bin ${low ? 'low' : ''} ${n === 0 ? 'out' : ''}" data-act="add:${b}"><span class="emoji">${ingEmoji(b)}</span><span class="nm">${ingName(b)}</span>
        <span class="cnt">${n}/${cap}</span><kbd>${KEY_OF[`add:${b}`]}</kbd></button>
        <button class="restock ${restocking ? 'on' : ''}" data-act="restock:${b}">${restocking ? '보충 중…' : '보충'}</button></div>`;
    }).join('');
    setHtml(this.els.bins, `<div class="bins">${patties}${bins}</div>`);

    const m = this.msg && performance.now() < this.msg.until ? this.msg.text : locked ? `보충 중… (${(s.lockUntil - now).toFixed(1)}초)` : '';
    setHtml(this.els.msg, m ? `<span>${esc(m)}</span>` : '');
  }
}

function layerHtml(l: Layer, isTop: boolean): string {
  return `<div class="layer ing-${l.ing} ${isTop ? 'new' : ''}"><span>${ingEmoji(l.ing)} ${esc(ingName(l.ing))}</span></div>`;
}
