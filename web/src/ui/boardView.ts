import { BALANCE, KEYMAP, MENU } from '../data';
import type { Transport } from '../net/transport';
import { sellingMenus } from '../shared/orders';
import type { SharedState } from '../shared/types';
import { boardCommand, canAddLayer, createBoard, isFreshBurger, isLocked, PATTY_TYPES, updateBoard, type BoardCommand, type BoardState } from '../stations/board';
import { delegate, el, esc, setHtml } from './dom';
import { ingName } from './format';
import { chip, layer } from './art';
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
    mk('phu', 'a-phu', '패티 보온기');
    mk('toaster', 'b-toaster', '토스터');
    mk('spot0', 'c-spot c1');
    mk('spot1', 'c-spot c2');
    mk('pack', 'e-pack');
    mk('bins', 'd-bins');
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

    // A PHU: 열선 램프 아래 패티 트레이
    setHtml(
      this.els.phu,
      `<div class="phu-lamp"></div><div class="phu-trays">${shared.phu
        .map((slot) => {
          const cells = Array.from({ length: bal.phu.capacity }, (_, i) => {
            const p = slot.patties[i];
            if (!p) return `<span class="pt empty"></span>`;
            const fresh = now - p.enteredAt <= bal.phu.freshSeconds;
            return `<span class="pt ${fresh ? 'fresh' : ''}">${chip(slot.type!, 'm')}</span>`;
          }).join('');
          const act = slot.type ? `data-act="patty:${slot.type}"` : '';
          const key = slot.type ? KEY_OF[`patty:${slot.type}`] : '';
          return `<div class="tray ${slot.type ? '' : 'none'}" ${act}>
            <div class="tray-tag">${slot.type ? `${esc(ingName(slot.type))}<kbd>${key}</kbd>` : '빈 트레이'}</div>
            <div class="tray-row">${cells}</div></div>`;
        })
        .join('')}</div>`,
    );

    // B 토스터
    const slots = s.toaster
      .map((doneAt) => {
        if (doneAt === null) return `<div class="tslot"><div class="tbun hidden"></div></div>`;
        const left = Math.max(0, doneAt - now);
        const pct = Math.round((1 - left / bal.board.toastSeconds) * 100);
        return `<div class="tslot on"><div class="tbun" style="--p:${pct}"></div><div class="tglow" style="opacity:${0.3 + pct / 140}"></div><div class="ttime">${left > 0 ? Math.ceil(left) : '✓'}</div></div>`;
      })
      .join('');
    const rack = Array.from({ length: bal.board.rackMax }, (_, i) => `<div class="rbun ${i < s.rack ? '' : 'empty'}">${i < s.rack ? layer('bun_bottom') : ''}</div>`).join('');
    setHtml(
      this.els.toaster,
      `<div class="toaster-box" data-act="toaster"><div class="tslots">${slots}</div><div class="tlabel">TOAST <kbd>T</kbd></div></div>
       <div class="rack-row"><div class="rack">${rack}</div>
       <div class="bunbag ${s.bins.bun <= 3 ? 'low' : ''}"><b>${s.bins.bun}</b><span>번</span><button class="mini" data-act="restock:bun">보충</button></div></div>`,
    );

    // C 도마
    for (let i = 0; i < s.spots.length; i++) {
      const stack = s.spots[i];
      const sel = s.selected === i;
      const defect = s.defect?.spot === i;
      const fresh = stack.length > 0 && isFreshBurger(stack, now);
      setHtml(
        this.els[`spot${i}`],
        `<div class="board-cut ${sel ? 'selected' : ''} ${defect ? 'defect' : ''}" data-act="spotsel:${i}">
          <div class="cut-num">${i + 1}</div>
          ${fresh ? '<div class="fresh-tag">갓 구움!</div>' : ''}
          ${defect ? '<div class="defect-stamp">불량?</div>' : ''}
          <div class="stack">${stack.length === 0 ? `<div class="empty-spot">${sel ? '<kbd>B</kbd> 아래 번 놓기' : ''}</div>` : stack.map((l, j) => layer(l.ing, j === stack.length - 1 ? 'new' : '')).join('')}</div>
          <div class="stack-names">${stack.map((l) => esc(ingName(l.ing))).reverse().join('<br>')}</div>
        </div>`,
      );
    }

    // E 포장 창구
    const ctx = this.ctx();
    if (s.defect) {
      const name = MENU.burgers.find((b) => b.id === s.defect!.kind)?.name ?? s.defect.kind;
      setHtml(
        this.els.pack,
        `<div class="defect-box"><div class="warn">!</div><b>레시피와 안 맞아요</b>
         <p>내보내면 <b>${esc(name)}</b>(으)로 나가고, 손님에게 전달될 때 환불됩니다.</p>
         <div class="btn-row"><button class="arcade yellow" data-act="defect.send">내보내기</button><button class="arcade grey" data-act="defect.trash">버리기</button></div></div>`,
      );
    } else {
      setHtml(
        this.els.pack,
        `<button class="arcade red big" data-act="wrap">포장<kbd>Enter</kbd></button>
         <div class="btn-row">
          <button class="arcade yellow" data-act="crown">뚜껑<kbd>Space</kbd></button>
          <button class="arcade grey" data-act="undo">되돌리기<kbd>⌫</kbd></button>
         </div>
         <button class="link-btn" data-act="trash">도마 비우기</button>
         <div class="recipe-card"><div class="rc-title">오늘의 레시피</div>${ctx.selling
           .map((b) => `<div class="recipe"><span class="rn">${esc(b.name)}</span><span class="rc">${b.recipe.slice(1, -1).map((r) => chip(r, 's')).join('')}</span></div>`)
           .join('')}</div>`,
      );
    }

    // D 재료 레일
    const pattyCount = (type: string) => shared.phu.filter((p) => p.type === type).reduce((n, p) => n + p.patties.length, 0);
    const selling = new Set(ctx.selling.flatMap((b) => b.recipe));
    const patties = PATTY_TYPES.filter((p) => selling.has(p))
      .map((p) => {
        const n = pattyCount(p);
        return `<button class="pan patty ${n === 0 ? 'out' : ''}" data-act="patty:${p}">${chip(p, 'l')}<span class="nm">${ingName(p)}</span><span class="cnt">${n}</span><kbd>${KEY_OF[`patty:${p}`]}</kbd></button>`;
      })
      .join('');
    const bins = BIN_ORDER.map((b) => {
      const cap = (bal.board.bins as Record<string, number>)[b];
      const n = s.bins[b];
      const low = n <= Math.ceil(cap / 4);
      const restocking = s.lockBin === b;
      return `<div class="pan-wrap"><button class="pan ${low ? 'low' : ''} ${n === 0 ? 'out' : ''}" data-act="add:${b}">
          <span class="fill" style="height:${Math.round((n / cap) * 100)}%"></span>${chip(b, 'l')}<span class="nm">${ingName(b)}</span><span class="cnt">${n}</span><kbd>${KEY_OF[`add:${b}`]}</kbd></button>
        <button class="mini ${restocking ? 'on' : ''} ${low ? 'pulse' : ''}" data-act="restock:${b}">${restocking ? '채우는 중' : '보충'}</button></div>`;
    }).join('');
    setHtml(this.els.bins, `<div class="rail"><div class="rail-group">${patties}</div><div class="rail-group">${bins}</div></div>`);

    const m = this.msg && performance.now() < this.msg.until ? this.msg.text : locked ? `재료 채우는 중… ${(s.lockUntil - now).toFixed(1)}초` : '';
    setHtml(this.els.msg, m ? `<span>${esc(m)}</span>` : '');
  }
}
