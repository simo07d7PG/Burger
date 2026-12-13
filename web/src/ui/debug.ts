import { BALANCE, DAYS, EVENTS, MENU, SHOP } from '../data';
import type { LocalTransport } from '../net/local';
import type { Role, SpecialKind } from '../shared/types';
import { shopItems } from '../shared/economy';
import { delegate, el, setHtml } from './dom';
import { ROLE_NAME } from './format';

/** ` 키로 여는 디버그 창(8.9절) */
export class DebugPanel {
  private box: HTMLElement;
  private body: HTMLElement;
  private showState = false;
  open = false;

  constructor(parent: HTMLElement, private t: LocalTransport, private api: { view: () => Role; setView: (r: Role) => void; coachAll: (on?: boolean) => boolean; messy: () => void }) {
    this.box = el('div', 'debug hidden', parent);
    this.body = el('div', '', this.box);
    delegate(this.box, (act) => this.act(act));
  }

  toggle(): void {
    this.open = !this.open;
    this.box.classList.toggle('hidden', !this.open);
  }

  private act(act: string): void {
    const [k, v] = act.split(':');
    const h = this.t.host;
    switch (k) {
      case 'speed':
        this.t.speed = Number(v);
        break;
      case 'pause':
        this.t.paused = !this.t.paused;
        break;
      case 'jump':
        h.debugSetClock(Number(v));
        break;
      case 'spawn':
        if (h.state.phase === 'open' || h.state.phase === 'closing') {
          const [ch, kind] = v.split('.');
          h.spawnArrival(ch as 'dine' | 'take' | 'deliv', kind as SpecialKind | undefined);
        }
        break;
      case 'event':
        h.forceEvent(v === 'none' ? null : v);
        break;
      case 'money':
        h.state.money += Number(v);
        break;
      case 'stub':
        this.t.bots.enabled[v as Role] = !this.t.bots.enabled[v as Role];
        break;
      case 'skill':
        this.t.bots.setSkill(v as 'rookie' | 'pro');
        break;
      case 'fillphu': {
        // 점검용: 패티 보관함을 꽉 채워요(빈 칸은 비프·빅·치킨 순서로)
        const order = ['patty_beef', 'patty_big', 'patty_chicken'];
        h.state.phu.forEach((slot, i) => {
          slot.type ??= order.find((x) => !h.state.phu.some((o) => o.type === x)) ?? order[i % 3];
          while (slot.patties.length < BALANCE.phu.capacity) slot.patties.push({ enteredAt: h.state.time });
        });
        break;
      }
      case 'messy':
        this.api.messy();
        break;
      case 'ownall':
        // 점검용: 장비 최대 + 상점 메뉴 전부(다음 '날짜' 시작부터 반영)
        for (const it of shopItems()) {
          if (it.kind === 'menu') {
            if (!h.state.owned.menus.includes(it.id)) h.state.owned.menus.push(it.id);
          } else h.state.owned.upgrades[it.id] = it.max;
        }
        break;
      case 'coachall':
        this.api.coachAll(!this.api.coachAll());
        break;
      case 'view':
        this.api.setView(v as Role);
        break;
      case 'day':
        // 6일 차 이상은 무한 영업 상태로 시작(주말 특수 확인용)
        // 무한 영업 날은 실제로 거기까지 왔을 때처럼 장비를 모두 갖춘 상태로 엽니다.
        if (Number(v) > DAYS.length) {
          h.state.endless = true;
          for (const u of SHOP.upgrades) h.state.owned.upgrades[u.id] = Math.max(h.state.owned.upgrades[u.id] ?? 0, u.max);
          // 상점 사이드도 모두 갖춘 상태(사이드 조작 확인용)
          for (const m of MENU.sides) if (m.unlock === 'shop' && !h.state.owned.menus.includes(m.id)) h.state.owned.menus.push(m.id);
        }
        h.startDay(Number(v));
        break;
      case 'state':
        this.showState = !this.showState;
        break;
      case 'close':
        this.toggle();
        break;
    }
  }

  render(): void {
    if (!this.open) return;
    const t = this.t;
    const s = t.host.state;
    const btn = (act: string, label: string, on = false) => `<button class="${on ? 'on' : ''}" data-act="${act}">${label}</button>`;
    const roles: Role[] = ['board', 'fry', 'counter'];
    setHtml(
      this.body,
      `<div class="dbg-head"><b>디버그</b> ${btn('close', '✕')}</div>
       <div class="row">배속 ${BALANCE.debug.speeds.map((x) => btn(`speed:${x}`, `×${x}`, t.speed === x)).join('')} ${btn('pause', t.paused ? '▶ 재개' : '⏸ 정지', t.paused)}</div>
       <div class="row">시각 ${btn(`jump:${BALANCE.debug.rushJumps[0]}`, '점심 러시 직전')}${btn(`jump:${BALANCE.debug.rushJumps[1]}`, '저녁 러시 직전')}${btn(`jump:${BALANCE.phase.openSeconds - 5}`, '마감 직전')}</div>
       <div class="row">주문 ${btn('spawn:dine', '+매장')}${btn('spawn:take', '+포장')}${btn('spawn:deliv', '+배달')}</div>
       <div class="row">특별 ${btn('spawn:dine.rush', '+급한')}${btn('spawn:dine.critic', '+평론가')}${btn('spawn:take.group', '+단체')}${btn('spawn:dine.kid', '+어린이')}${btn('spawn:dine.regular', '+단골')}${btn('spawn:dine.influencer', '+인플루언서')}</div>
       <div class="row">자금 ${btn('money:50000', '+5만')}${btn('money:-50000', '−5만')}</div>
       <div class="row">날짜 ${DAYS.map((x) => x.day).map((d) => btn(`day:${d}`, `${d}일 차 시작`, s.day === d)).join('')}</div>
       <div class="row">이벤트 ${btn('event:none', '없음', !s.event)}${EVENTS.events.map((e) => btn(`event:${e.id}`, e.name, s.event === e.id)).join('')}</div>
       <div class="row">무한 ${[6, 8, 11].map((d) => btn(`day:${d}`, `${d}일 차${d % 3 === 2 ? '(주말)' : ''}`, s.day === d)).join('')}</div>
       <div class="row">화면 ${roles.map((r) => btn(`view:${r}`, ROLE_NAME[r], this.api.view() === r)).join('')}</div>
       <div class="row">AI ${roles.map((r) => btn(`stub:${r}`, `${ROLE_NAME[r]} ${t.bots.enabled[r] ? 'ON' : 'OFF'}`, t.bots.enabled[r])).join('')}</div>
       <div class="row">상점 ${btn('ownall', '장비·메뉴 모두 갖추기')} ${btn('fillphu', '패티 보관함 가득')} ${btn('messy', '소스 자국·찌꺼기')}</div>
       <div class="row">안내 ${btn('coachall', this.api.coachAll() ? '매일 전부 ON' : '매일 전부 OFF', this.api.coachAll())}</div>
       <div class="row">실력 ${btn('skill:rookie', '신입', t.bots.workers.board.skill === 'rookie')}${btn('skill:pro', '숙련', t.bots.workers.board.skill === 'pro')}</div>
       <div class="row">${btn('state', this.showState ? '공유 상태 숨기기' : '공유 상태 보기', this.showState)}</div>
       ${this.showState ? `<pre>${JSON.stringify({ ...s, orders: Object.values(s.orders).filter((o) => o.state === 'open') }, null, 1).slice(0, 6000)}</pre>` : ''}`,
    );
  }
}
