import { KEYMAP } from '../data';
import { LocalTransport } from '../net/local';
import type { HostEvent } from '../shared/host';
import type { Role, SharedState } from '../shared/types';
import { BoardView } from './boardView';
import { DebugPanel } from './debug';
import { delegate, el, setHtml, won } from './dom';
import { CHANNEL_NAME } from './format';
import { renderKds } from './kds';
import { renderOther } from './otherView';
import { renderPingbar } from './pingbar';
import { renderTopbar } from './topbar';
import { burger } from './art';
import { play } from './sfx';

const ME = 'p1';

export class App {
  private t: LocalTransport;
  private view: Role = 'board';
  private board: BoardView;
  private debug: DebugPanel;
  private log: string[] = [];
  private els: Record<string, HTMLElement> = {};

  constructor(root: HTMLElement) {
    this.t = new LocalTransport(ME, { role: 'board' });
    const stage = el('div', 'stage', root);
    this.els.top = el('header', 'T', stage);
    this.els.station = el('main', 'S', stage);
    this.els.boardRoot = el('div', 'station-root', this.els.station);
    this.els.otherRoot = el('div', 'station-root hidden', this.els.station);
    this.els.kds = el('aside', 'K', stage);
    this.els.ping = el('footer', 'P', stage);
    this.els.overlay = el('div', 'overlay', stage);
    this.board = new BoardView(this.els.boardRoot, this.t);
    this.debug = new DebugPanel(stage, this.t, { view: () => this.view, setView: (r) => this.setView(r) });

    delegate(this.els.ping, (act) => {
      const [k, v] = act.split(':');
      if (k === 'ping') void this.t.send({ type: 'ping', kind: v });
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

  private setView(r: Role): void {
    this.view = r;
    this.els.boardRoot.classList.toggle('hidden', r !== 'board');
    this.els.otherRoot.classList.toggle('hidden', r === 'board');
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
    if (e.repeat) return;
    const ping = KEYMAP.ping[e.key];
    if (ping) {
      void this.t.send({ type: 'ping', kind: ping });
      e.preventDefault();
      return;
    }
    const s = this.t.state();
    if ((s.phase === 'lobby' || s.phase === 'settlement' || s.phase === 'gameover' || s.phase === 'clear') && e.key === 'Enter') {
      this.overlayAct('ready');
      e.preventDefault();
      return;
    }
    if (this.view === 'board' && this.board.handleKey(e.key)) e.preventDefault();
  }

  private overlayAct(act: string): void {
    const s = this.t.state();
    if (act === 'ready') {
      if (s.phase === 'lobby' || s.phase === 'settlement' || s.phase === 'gameover' || s.phase === 'clear') this.board.reset();
      void this.t.send({ type: 'ready', on: true });
    }
  }

  private render(): void {
    const s = this.t.state();
    renderTopbar(this.els.top, s, this.view, this.t.stubs.enabled);
    renderKds(this.els.kds, s, this.view, this.log);
    renderPingbar(this.els.ping, s, ME);
    if (this.view === 'board') this.board.render(s);
    else renderOther(this.els.otherRoot, s, this.view, this.t.stubs.enabled[this.view]);
    this.renderOverlay(s);
    this.debug.render();
  }

  private renderOverlay(s: SharedState): void {
    let html = '';
    if (s.phase === 'lobby') {
      html = `<div class="title-screen">
        <div class="sunburst"></div>
        <div class="title-burger">${burger(['bun_bottom', 'patty_big', 'cheese', 'bacon', 'tomato', 'lettuce', 'bun_top'])}</div>
        <div class="title-text">
          <div class="logo">버거<br>타운</div>
          <div class="sub">보드 포지션 · 프로토타입</div>
          <button class="arcade red huge" data-act="ready">영업 시작 <kbd>Enter</kbd></button>
          <div class="howto">
            <div><kbd>T</kbd> 번 굽기 → <kbd>1</kbd><kbd>2</kbd> 도마 고르기 → <kbd>B</kbd> 아래 번</div>
            <div>레시피대로 쌓기: 패티 <kbd>Z</kbd><kbd>X</kbd><kbd>C</kbd> · 치즈·채소 <kbd>Q</kbd><kbd>W</kbd><kbd>E</kbd><kbd>R</kbd> · 피클 <kbd>A</kbd> · 소스 <kbd>D</kbd><kbd>F</kbd><kbd>G</kbd></div>
            <div><kbd>Space</kbd> 뚜껑 → <kbd>Enter</kbd> 포장 · <kbd>⌫</kbd> 되돌리기 · 마우스로도 OK</div>
            <div class="dim">프라이와 카운터는 자동 동료가 맡아요. 오른쪽 주문표를 보고 150초 안에!</div>
          </div>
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
        ${s.phase === 'settlement' ? '<p class="small">상점(장비·메뉴 구매)은 M5에서 들어갑니다.</p>' : ''}
        <button class="arcade red big" data-act="ready">${btn} <kbd>Enter</kbd></button></div>`;
    } else if (s.phase === 'prep') {
      html = `<div class="banner">오픈까지 <b>${Math.ceil(s.prepEndsAt - s.time)}</b>초 · 번을 미리 구워 두세요 <button class="arcade yellow" data-act="ready">바로 오픈</button></div>`;
    } else if (s.phase === 'closing') {
      html = `<div class="banner small-banner">21:00 마감 · 남은 주문을 마무리하세요</div>`;
    }
    setHtml(this.els.overlay, html);
    this.els.overlay.classList.toggle('active', s.phase === 'lobby' || s.phase === 'settlement' || s.phase === 'gameover' || s.phase === 'clear');
  }
}

