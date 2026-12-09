import { BALANCE, MENU } from '../data';
import type { Transport } from '../net/transport';
import { sellingMenus } from '../shared/orders';
import type { SharedState } from '../shared/types';
import { boardCommand, canAddLayer, createBoard, isFreshBurger, isLocked, PATTY_TYPES, updateBoard, type BoardCommand, type BoardState } from '../stations/board';
import { delegate, el, esc, setHtml } from './dom';
import { ingName } from './format';
import { chip, layer } from './art';
import { play } from './sfx';

const BIN_ORDER = ['cheese', 'lettuce', 'tomato', 'onion', 'pickle', 'bacon', 'ketchup', 'mayo', 'bbq'];
const SAUCES = new Set(['ketchup', 'mayo', 'bbq']);

/**
 * 보드 작업대: 조리대 앞에 선 1인칭 장면. 모든 조작은 물건을 직접 클릭합니다.
 * 규칙은 stations/board.ts에 있고 여기서는 입력·그리기만 합니다.
 */
export class BoardView {
  state: BoardState = createBoard();
  private msg: { text: string; until: number } | null = null;
  private els: Record<string, HTMLElement> = {};
  private busy = false;
  private hand: HTMLElement;
  private handTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private root: HTMLElement, private t: Transport, private stage: HTMLElement) {
    root.classList.add('board');
    for (const name of ['phu', 'toaster', 'spot0', 'spot1', 'wrap', 'recipe', 'bins']) this.els[name] = el('div', `obj obj-${name}`, root);
    this.els.msg = el('div', 'board-msg', root);
    this.hand = el('div', 'hand idle', stage);
    this.hand.innerHTML = '<div class="glove"><i class="f1"></i><i class="f2"></i><i class="f3"></i><i class="f4"></i><i class="thumb"></i><i class="cuff"></i></div>';
    delegate(root, (act, target) => {
      this.reach(target);
      this.act(act);
    });
  }

  reset(): void {
    this.state = createBoard();
  }

  /** 장갑 낀 손이 누른 물건으로 뻗었다가 돌아옵니다. */
  private reach(target: HTMLElement): void {
    const sr = this.stage.getBoundingClientRect();
    const scale = sr.width / 1280;
    const r = target.getBoundingClientRect();
    const x = (r.left + r.width / 2 - sr.left) / scale;
    const y = (r.top + r.height / 2 - sr.top) / scale;
    const tilt = (x - 640) / 40;
    this.hand.classList.remove('idle');
    this.hand.style.transform = `translate(${x - 60}px, ${y - 30}px) rotate(${tilt}deg)`;
    if (this.handTimer) clearTimeout(this.handTimer);
    this.handTimer = setTimeout(() => {
      this.hand.classList.add('idle');
      this.hand.style.transform = '';
    }, 380);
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

  private say(text: string): void {
    this.msg = { text, until: performance.now() + 1500 };
  }

  private dispatch(cmd: BoardCommand, quiet = false): boolean {
    const r = boardCommand(this.state, cmd, this.ctx());
    if (!r.ok) {
      if (!quiet) {
        play(r.sfx);
        if (r.error) this.say(r.error);
      }
      return false;
    }
    play(r.sfx);
    this.state = r.state;
    for (const op of r.ops) void this.t.send(op);
    return true;
  }

  act(action: string): void {
    if (!this.canWork()) return;
    const [name, arg] = action.split(':');
    const s = this.state;
    switch (name) {
      case 'spot': {
        // 도마를 누르면 그 도마를 고르고, 비어 있으면 구운 번을 바로 깝니다.
        const i = Number(arg);
        if (s.selected !== i) this.dispatch({ type: 'spot.select', spot: i });
        if (this.state.spots[i].length === 0) {
          if (this.state.rack > 0) this.dispatch({ type: 'bun.place' });
          else if (s.selected === i) this.say(this.state.toaster.some((t) => t !== null) ? '번이 아직 굽는 중이에요' : '먼저 토스터에 번을 넣으세요');
        }
        break;
      }
      case 'top': // 맨 위 재료를 누르면 되돌리기
        if (s.selected !== Number(arg)) this.dispatch({ type: 'spot.select', spot: Number(arg) });
        this.dispatch({ type: 'undo' });
        break;
      case 'toaster':
        this.dispatch({ type: 'toaster.load' });
        break;
      case 'rack':
        this.dispatch({ type: 'bun.place' });
        break;
      case 'crown':
        this.dispatch({ type: 'crown' });
        break;
      case 'wrap':
        this.dispatch({ type: 'wrap' });
        break;
      case 'trash':
        this.dispatch({ type: 'spot.trash' });
        break;
      case 'add':
        if (s.bins[arg] === 0) this.dispatch({ type: 'restock', bin: arg });
        else this.dispatch({ type: 'add', ingredient: arg });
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
      this.dispatch({ type: 'patty.add', pattyType: type, enteredAt: 0 });
      return;
    }
    this.busy = true;
    try {
      const r = await this.t.send({ type: 'phu.take', pattyType: type });
      if (!r.ok) {
        play('error');
        this.say(`${ingName(type)}가 없어요`);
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

    // 벽: 열선 램프 아래 패티 보온 선반
    const needPatty = new Set(this.ctx().selling.flatMap((b) => b.recipe).filter((r) => PATTY_TYPES.includes(r)));
    setHtml(
      this.els.phu,
      `<div class="lamp"><i></i><i></i><i></i></div><div class="glow"></div>
       <div class="shelf">${shared.phu
         .map((slot) => {
           const patties = slot.patties
             .map((p, i) => `<span class="pp ${now - p.enteredAt <= bal.phu.freshSeconds ? 'fresh' : ''}" style="--i:${i}">${chip(slot.type!, 'l')}</span>`)
             .join('');
           const act = slot.type ? `data-act="patty:${slot.type}"` : '';
           return `<div class="pan-hot ${slot.type ? 'has' : ''}" ${act}><div class="pile">${patties}</div><div class="label">${slot.type ? esc(ingName(slot.type)) : ''}</div></div>`;
         })
         .join('')}</div>
       <div class="shelf-lip"></div>
       ${[...needPatty].every((p) => !shared.phu.some((x) => x.type === p && x.patties.length)) ? '<div class="phu-empty">패티 기다리는 중…</div>' : ''}`,
    );

    // 뒤쪽 조리대: 토스터와 구운 번 받침, 위 번 바구니
    const slots = s.toaster
      .map((doneAt) => {
        if (doneAt === null) return `<div class="tslot"></div>`;
        const left = Math.max(0, doneAt - now);
        const pct = Math.round((1 - left / bal.board.toastSeconds) * 100);
        return `<div class="tslot on"><div class="tbun" style="--p:${pct}; --up:${left <= 0 ? 1 : 0}"></div><div class="tglow"></div></div>`;
      })
      .join('');
    const rack = Array.from({ length: bal.board.rackMax }, (_, i) => (i < s.rack ? `<div class="rbun">${layer('bun_bottom')}</div>` : '')).join('');
    setHtml(
      this.els.toaster,
      `<div class="toaster-body" data-act="toaster"><div class="tslots">${slots}</div><div class="lever"></div><div class="tag">번 ${s.bins.bun}</div></div>
       <div class="tray-rack" data-act="rack">${rack || '<span class="hint">구운 번</span>'}</div>
       <div class="crown-basket" data-act="crown">${layer('bun_top')}<span class="hint">뚜껑</span></div>
       ${s.bins.bun <= 3 ? `<button class="tab ${s.lockBin === 'bun' ? 'on' : 'warn'}" data-act="restock:bun">${s.lockBin === 'bun' ? '채우는 중' : '번 채우기'}</button>` : ''}`,
    );

    // 도마 두 개
    for (let i = 0; i < s.spots.length; i++) {
      const stack = s.spots[i];
      const sel = s.selected === i;
      const defect = s.defect?.spot === i;
      const fresh = stack.length > 0 && isFreshBurger(stack, now);
      const layers = stack
        .map((l, j) => (j === stack.length - 1 ? `<div class="top" data-act="top:${i}">${layer(l.ing, 'new')}</div>` : layer(l.ing)))
        .join('');
      setHtml(
        this.els[`spot${i}`],
        `<div class="cut ${sel ? 'selected' : ''} ${defect ? 'defect' : ''}" data-act="spot:${i}"><div class="cut-top"></div></div>
         <div class="stack">${layers}</div>
         ${stack.length === 0 && sel ? `<div class="cut-hint">${s.rack > 0 ? '눌러서 번 깔기' : '토스터에 번을 넣으세요'}</div>` : ''}
         ${fresh ? '<div class="fresh-tag">갓 구움!</div>' : ''}
         ${defect ? '<div class="defect-stamp">불량?</div>' : ''}`,
      );
    }

    // 포장대: 포장지, 휴지통
    if (s.defect) {
      const name = MENU.burgers.find((b) => b.id === s.defect!.kind)?.name ?? s.defect.kind;
      setHtml(
        this.els.wrap,
        `<div class="paper defect"><b>레시피와 안 맞아요</b><p>내보내면 ${esc(name)}(으)로 나가고<br>전달할 때 환불돼요</p>
         <div class="dbtns"><button class="arcade yellow" data-act="defect.send">그냥 내보내기</button><button class="arcade grey" data-act="defect.trash">버리기</button></div></div>`,
      );
    } else {
      const ready = s.spots[s.selected].at(-1)?.ing === 'bun_top';
      setHtml(
        this.els.wrap,
        `<div class="paper ${ready ? 'ready' : ''}" data-act="wrap"><div class="logo-print">BURGER<br>TOWN</div><div class="hint">${ready ? '눌러서 포장!' : '포장지'}</div></div>
         <div class="trash" data-act="trash"><div class="lid"></div><div class="can"></div><span class="hint">버리기</span></div>`,
      );
    }

    // 왼쪽에 붙여 둔 레시피 카드
    setHtml(
      this.els.recipe,
      `<div class="card-paper"><div class="tape"></div><div class="rc-title">레시피 (아래→위)</div>${this.ctx()
        .selling.map((b) => `<div class="recipe"><span class="rn">${esc(b.name)}</span><span class="rc">${b.recipe.slice(1, -1).map((r) => chip(r, 's')).join('')}</span></div>`)
        .join('')}</div>`,
    );

    // 앞쪽 재료통
    const bins = BIN_ORDER.map((b) => {
      const cap = (bal.board.bins as Record<string, number>)[b];
      const n = s.bins[b];
      const low = n <= Math.ceil(cap / 4);
      const restocking = s.lockBin === b;
      const show = Math.min(n, SAUCES.has(b) ? 1 : 7);
      const pieces = Array.from({ length: show }, (_, k) => `<span class="pc" style="--k:${k}">${chip(b, 'l')}</span>`).join('');
      return `<div class="bin ${n === 0 ? 'out' : ''} ${SAUCES.has(b) ? 'sauce' : ''}" data-act="add:${b}">
          <div class="bin-in">${SAUCES.has(b) ? `<span class="bottle c-${b}"></span>` : pieces}</div>
          <div class="bin-lip">${esc(ingName(b))}<b>${n}</b></div>
          ${restocking ? '<div class="tab on">채우는 중</div>' : low ? `<button class="tab warn" data-act="restock:${b}">${n === 0 ? '눌러서 채우기' : '채우기'}</button>` : ''}
        </div>`;
    }).join('');
    setHtml(this.els.bins, bins);

    const m = this.msg && performance.now() < this.msg.until ? this.msg.text : locked ? `재료 채우는 중… ${(s.lockUntil - now).toFixed(1)}초` : '';
    setHtml(this.els.msg, m ? `<span>${esc(m)}</span>` : '');
  }
}
