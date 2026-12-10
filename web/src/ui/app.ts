import { LocalTransport } from '../net/local';
import type { HostEvent } from '../shared/host';
import type { Role, SharedState } from '../shared/types';
import { BoardView } from './boardView';
import { FryView } from './fryView';
import { CounterView } from './counterView';
import { Kit } from './kit';
import { DebugPanel } from './debug';
import { delegate, el, esc, setHtml, won } from './dom';
import { shopItem, shopItems, type ShopItem } from '../shared/economy';
import { CHANNEL_NAME, ROLE_NAME } from './format';
import { renderKds } from './kds';
import { computeShortage, sharedBags } from '../shared/coverage';
import type { Skill } from '../bots/ai';
import { renderChalk, renderClock, renderRadio } from './hud';
import { burger } from './art';
import { play } from './sfx';

const ME = 'p1';

const PICK_DESC: Record<Role, string> = {
  board: '버거 조립',
  fry: '패티·감자튀김·사이드',
  counter: '주문·음료·포장',
};

const SHOP_DESC: Record<string, string> = {
  fryerBasket: '프라이어 바스켓 3 → 4개',
  broilerLane: '브로일러 2 → 3레인',
  phuSlot: '패티 보관함 칸 +1',
  toaster4: '토스터 2구 → 4구',
  dispenser: '음료 컵 자리 2 → 4개',
  kiosk: '매장·포장 손님 절반이 직접 주문',
  packStation: '포장 자리 2 → 3개',
};

const HOWTO: Record<Role, string[]> = {
  board: [
    '왼쪽 토스터를 눌러 번을 굽고, 구운 번을 포장지로 끌어와요',
    '오른쪽 보관함에서 패티를 끌어와 올려요. 오래된 패티(빨강)는 곧 버려져요',
    '앞쪽 레일을 누른 채 쓱 훑어 토핑을 한 줌 쥐고 버거에 떨어뜨려요',
    '소스 병을 들고 버거 위를 그어 짜고, 옆의 뚜껑을 눌러 덮어요',
    '버거를 오른쪽 끝 슈트로 밀어 보내면 끝! 주문표의 빨강·노랑 스티커는 빼기·추가',
  ],
  fry: [
    '냉동 패티를 브로일러 레인에 끌어 넣어요. 40초 뒤 출구 팬에 떨어져요',
    '출구 팬의 패티를 패티 보관함으로 옮겨요. 벽의 패티 현황이 빨가면 보드가 기다리는 중',
    '냉동 감자·너겟 봉지를 바스켓 위에 대고 있으면 부어져요. 바스켓을 기름으로 끌어 내려요',
    '"흔들어!"가 뜨면 바스켓을 잡고 좌우로 흔들고, 황금빛이 되면 통·받침대로 건져요',
    '소금통을 통 위에서 흔들고, 상자를 통에 대어 채운 뒤 슈트로 보내요',
  ],
  counter: [
    '손님 말풍선의 주문 줄과 "여기서 먹을게요/포장"을 POS로 끌어다 놓고 결제해요. 틀리면 결제가 안 돼요',
    '컵 더미에서 컵을 집어 음료 노즐 아래 대고 있으면 차올라요. 선까지 채우고 뚜껑을 눌러요',
    '콘을 집어 소프트 기계 아래에 대고 80~100%에서 떼요. 넘치면 버려져요',
    '주문표를 누르면 쟁반·봉투가 놓여요. 전달대 물건, 음료, 콘을 끌어 담아요',
    '다 담았으면 쟁반·봉투를 손님 창으로 끌거나 전달을 눌러요. 배달 봉투는 기사님께',
  ],
};

export class App {
  private t: LocalTransport;
  private view: Role = 'board';
  private board: BoardView;
  private fry: FryView;
  private counter: CounterView;
  private debug: DebugPanel;
  private log: string[] = [];
  private els: Record<string, HTMLElement> = {};

  constructor(root: HTMLElement) {
    this.t = new LocalTransport(ME, { role: 'board' });
    const stage = el('div', 'stage', root);
    this.els.scene = el('div', 'scene view-board', stage);
    el('div', 'wall', this.els.scene);
    el('div', 'backsplash', this.els.scene);
    el('div', 'counter-top', this.els.scene);
    this.els.chalk = el('div', 'chalk', this.els.scene);
    this.els.clock = el('div', 'wall-clock', this.els.scene);
    this.els.kds = el('div', 'monitor', this.els.scene);
    this.els.boardRoot = el('div', 'station-root', this.els.scene);
    this.els.fryRoot = el('div', 'station-root hidden', this.els.scene);
    this.els.counterRoot = el('div', 'station-root hidden', this.els.scene);
    this.els.radio = el('div', 'radio', this.els.scene);
    this.els.overlay = el('div', 'overlay', stage);
    const kit = new Kit(stage);
    this.board = new BoardView(this.els.boardRoot, this.t, stage, kit);
    this.fry = new FryView(this.els.fryRoot, this.t, kit);
    this.counter = new CounterView(this.els.counterRoot, this.t, kit);
    this.debug = new DebugPanel(stage, this.t, { view: () => this.view, setView: (r) => this.setView(r) });
    const dbg = el('button', 'dbg-open', stage);
    dbg.textContent = '개발자 도구';
    dbg.addEventListener('click', () => this.debug.toggle());

    delegate(this.els.radio, (act) => {
      const [k, v] = act.split(':');
      if (k === 'ping') void this.t.send({ type: 'ping', kind: v });
      if (k === 'tab' && this.solo) this.setView(v as Role);
    });
    delegate(this.els.overlay, (act) => this.overlayAct(act));
    this.t.onEvent((e) => this.onEvent(e));
    window.addEventListener('keydown', (e) => this.onKey(e));
    window.addEventListener('resize', () => this.fit(stage));
    this.fit(stage);

    this.t.start();
    const loop = () => {
      this.render();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  private fit(stage: HTMLElement): void {
    const scale = Math.min(window.innerWidth / 1280, window.innerHeight / 720);
    stage.style.transform = `scale(${scale})`;
  }

  /** 내가 맡을 포지션. 나머지 포지션은 자동 처리(스텁)가 맡습니다. */
  private setView(r: Role): void {
    this.view = r;
    this.els.boardRoot.classList.toggle('hidden', r !== 'board');
    this.els.fryRoot.classList.toggle('hidden', r !== 'fry');
    this.els.counterRoot.classList.toggle('hidden', r !== 'counter');
    this.els.scene.className = `scene view-${r}`;
    this.fry.active = r === 'fry';
    this.counter.active = r === 'counter';
    for (const x of ['board', 'fry', 'counter'] as Role[]) this.t.bots.enabled[x] = !this.solo && x !== r;
    if (!this.solo) void this.t.send({ type: 'role.select', role: r });
  }

  private onEvent(e: HostEvent): void {
    const s = this.t.state();
    if (e.type === 'order.done') {
      const o = s.orders[e.orderId];
      const r = o.result!;
      const err = r.errors.length ? ` <span class="bad">오류 ${r.errors.length}</span>` : '';
      this.log.push(`<i class="dot z-${r.zone}"></i>${o.id} ${CHANNEL_NAME[o.channel]} <b>+${won(r.revenue + r.tip + r.freshBonus)}</b>${err}`);
      play('ding');
    } else if (e.type === 'order.failed') {
      this.log.push(`<i class="dot z-over"></i><span class="bad">${e.orderId} 시간 초과</span>`);
      play('error');
    } else if (e.type === 'customer.left') {
      this.log.push(`<i class="dot z-over"></i><span class="bad">손님이 기다리다 떠났어요</span>`);
    } else if (e.type === 'ping' && e.from !== ME) {
      play('ding');
    }
    if (this.log.length > 20) this.log.splice(0, this.log.length - 20);
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key === '`') {
      this.debug.toggle();
      e.preventDefault();
      return;
    }
    const s = this.t.state();
    if ((s.phase === 'lobby' || s.phase === 'settlement' || s.phase === 'gameover' || s.phase === 'clear') && e.key === 'Enter') {
      this.overlayAct('ready');
      e.preventDefault();
    }
  }

  private overlayAct(act: string): void {
    const s = this.t.state();
    if (act === 'ready') {
      if (s.phase === 'lobby' || s.phase === 'settlement' || s.phase === 'gameover' || s.phase === 'clear') {
        this.board.reset();
        this.fry.reset();
        this.counter.reset();
        this.shopMsg = '';
      }
      void this.t.send({ type: 'ready', on: true });
    } else if (act.startsWith('buy:')) {
      void this.t.send({ type: 'shop.buy', id: act.slice(4) }).then((r) => {
        play(r.ok ? 'wrap' : 'error');
        this.shopMsg = r.ok ? `${shopItem(act.slice(4))?.name} 구매! 내일부터 적용돼요` : r.error === 'money' ? '자금이 모자라요' : '살 수 없어요';
      });
    } else if (act.startsWith('pick:')) {
      this.setView(act.slice(5) as Role);
    } else if (act.startsWith('mode:')) {
      this.solo = act === 'mode:solo';
      this.t.host.setMode(this.solo ? 'solo' : 'ai');
      this.board.solo = this.fry.solo = this.counter.solo = this.solo;
      this.setView(this.view);
    } else if (act.startsWith('skill:')) {
      this.t.bots.setSkill(act.slice(6) as Skill);
    }
  }

  private render(): void {
    const s = this.t.state();
    renderChalk(this.els.chalk, s);
    renderClock(this.els.clock, s);
    renderRadio(this.els.radio, s, ME, this.t.bots.enabled, this.solo ? this.badges(s) : null, this.view);
    renderKds(this.els.kds, s, this.view, this.log, sharedBags(s));
    // 솔로에서는 안 보이는 작업대도 시간이 흐르도록 함께 갱신합니다.
    if (this.view === 'board' || this.solo) this.board.render(s);
    if (this.view === 'fry' || this.solo) this.fry.render(s);
    if (this.view === 'counter' || this.solo) this.counter.render(s);
    this.renderOverlay(s);
    this.debug.render();
  }

  private shopMsg = '';
  private solo = false;

  /** 솔로 모드: 다른 포지션에서 손이 필요한 일을 탭에 배지로 */
  private badges(s: SharedState): Record<Role, number> {
    const open = Object.values(s.orders).filter((o) => o.state === 'open');
    const bags = sharedBags(s);
    const n = (role: Role) => Object.values(computeShortage(open, s.pass, bags, role)).reduce((a, b) => a + b, 0);
    return {
      board: n('board'),
      fry: n('fry') + this.fry.alerts(s.time),
      counter: open.filter((o) => !s.bags[o.id]).length + this.counter.alerts(),
    };
  }

  /** 정산 뒤 상점: 장비와 메뉴. 산 것은 다음 날부터 적용됩니다. */
  private shopHtml(s: SharedState): string {
    const items = shopItems();
    const card = (it: ShopItem) => {
      const owned = it.kind === 'menu' ? s.owned.menus.includes(it.id) : (s.owned.upgrades[it.id] ?? 0) >= it.max;
      const lvl = it.kind === 'upgrade' && it.max > 1 ? ` (${s.owned.upgrades[it.id] ?? 0}/${it.max})` : '';
      return `<div class="shop-item ${owned ? 'owned' : ''}"><div class="si-name">${esc(it.name)}${lvl}</div><div class="si-desc">${esc(SHOP_DESC[it.id] ?? '새 메뉴 · 손님 +4%')}</div>
        ${owned ? '<span class="si-owned">보유</span>' : `<button class="arcade ${s.money >= it.price ? 'yellow' : 'grey'} small" data-act="buy:${it.id}">${won(it.price)}</button>`}</div>`;
    };
    return `<div class="shop-board"><div class="sb-head"><b>상점</b><span>자금 <b>${won(s.money)}</b></span></div>
      <div class="sb-sec">장비</div><div class="sb-grid">${items.filter((i) => i.kind === 'upgrade').map(card).join('')}</div>
      <div class="sb-sec">메뉴</div><div class="sb-grid">${items.filter((i) => i.kind === 'menu').map(card).join('')}</div>
      <div class="sb-msg">${esc(this.shopMsg)}</div></div>`;
  }

  private renderOverlay(s: SharedState): void {
    let html = '';
    if (s.phase === 'lobby') {
      html = `<div class="title-screen">
        <div class="sunburst"></div>
        <div class="title-burger">${burger(['bun_bottom', 'patty_big', 'cheese', 'bacon', 'tomato', 'lettuce', 'bun_top'])}</div>
        <div class="title-text">
          <div class="logo">버거<br>타운</div>
          <div class="modes"><button class="mode ${this.solo ? '' : 'on'}" data-act="mode:ai">AI 동료와 셋이서</button><button class="mode ${this.solo ? 'on' : ''}" data-act="mode:solo">혼자 세 포지션 (간소)</button>
            ${this.solo ? '' : `<span class="skill">동료 <button class="${this.t.bots.workers.board.skill === 'rookie' ? 'on' : ''}" data-act="skill:rookie">신입</button><button class="${this.t.bots.workers.board.skill === 'pro' ? 'on' : ''}" data-act="skill:pro">숙련</button></span>`}</div>
          <div class="sub">${this.solo ? '시작할 포지션을 고르세요 · 무전기 탭으로 오가요' : '내 포지션을 고르세요 · 나머지는 AI 동료가 맡아요'}</div>
          <div class="picks">${(['board', 'fry', 'counter'] as Role[])
            .map((r) => `<button class="pick ${this.view === r ? 'on' : ''}" data-act="pick:${r}"><b>${ROLE_NAME[r]}</b><span>${PICK_DESC[r]}</span></button>`)
            .join('')}</div>
          <button class="arcade red huge" data-act="ready">영업 시작</button>
          <div class="howto">${HOWTO[this.view].map((h, i) => `<div>${i + 1}. ${h}</div>`).join('')}</div>
        </div></div>`;
    } else if (s.phase === 'settlement' || s.phase === 'gameover' || s.phase === 'clear') {
      const r = s.lastSettlement!;
      const st = r.stats;
      const total = st.ordersDone;
      const pct = (n: number) => (total ? Math.round((n / total) * 100) : 0);
      const title = s.phase === 'gameover' ? '게임 오버 — 자금이 바닥났어요' : s.phase === 'clear' ? '3일 캠페인 통과!' : `${r.day}일 차 정산`;
      const btn = s.phase === 'settlement' ? `${r.day + 1}일 차 시작` : '1일 차부터 다시';
      html = `<div class="card settle receipt">
        <div class="rc-shop">BURGER TOWN</div>
        <h1>${title}</h1>
        <div class="cols">
          <table>
            <tr><th>주문</th><td>성공 ${st.ordersDone} / 실패 ${st.ordersFailed} / 줄 이탈 ${st.customersLeft}</td></tr>
            <tr><th>평균 SOS</th><td>${total ? Math.round(st.sosTotal / total) : 0}초</td></tr>
            <tr><th>빠름 / 보통 / 늦음</th><td>${pct(st.zones.green)}% / ${pct(st.zones.yellow)}% / ${pct(st.zones.red)}%</td></tr>
            <tr><th>정확도 오류</th><td>${st.itemErrors}개</td></tr>
            <tr><th>폐기</th><td>${st.wasted}개</td></tr>
            <tr><th>평점</th><td>${r.ratingBefore.toFixed(2)} → ${r.ratingAfter.toFixed(2)}</td></tr>
          </table>
          <table>
            <tr><th>매출</th><td>${won(r.revenue)}</td></tr>
            <tr><th>팁</th><td>${won(r.tips)}</td></tr>
            <tr><th>신선 보너스</th><td>${won(r.freshBonus)}</td></tr>
            <tr><th>재료비</th><td>−${won(r.ingredientCost)}</td></tr>
            <tr><th>고정비</th><td>−${won(r.fixedCost)}</td></tr>
            <tr class="sum"><th>순이익</th><td>${r.net >= 0 ? '+' : ''}${won(r.net)}</td></tr>
            <tr><th>자금</th><td>${won(r.moneyBefore)} → <b>${won(r.moneyAfter)}</b></td></tr>
          </table>
        </div>
        <button class="arcade red big" data-act="ready">${btn}</button></div>`;
      if (s.phase === 'settlement') html = `<div class="settle-wrap">${html}${this.shopHtml(s)}</div>`;
    } else if (s.phase === 'prep') {
      html = `<div class="banner">오픈까지 <b>${Math.ceil(s.prepEndsAt - s.time)}</b>초 · 토스터에 번을 미리 구워 두세요 <button class="arcade yellow" data-act="ready">바로 오픈</button></div>`;
    } else if (s.phase === 'closing') {
      html = `<div class="banner small-banner">21:00 마감 · 남은 주문을 마무리하세요</div>`;
    }
    setHtml(this.els.overlay, html);
    const menu = s.phase === 'lobby' || s.phase === 'settlement' || s.phase === 'gameover' || s.phase === 'clear';
    this.els.overlay.classList.toggle('active', menu);
    this.els.overlay.parentElement!.classList.toggle('menu', menu);
  }
}

