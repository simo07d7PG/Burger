import { kindRole, sellingMenus } from '../shared/orders';
import { LocalTransport } from '../net/local';
import { SwitchTransport } from '../net/switch';
import { WsTransport } from '../net/ws';
import type { CampaignSave, HostEvent } from '../shared/host';
import type { Role, Settlement, SharedState } from '../shared/types';
import { BoardView } from './boardView';
import { FryView } from './fryView';
import { CounterView } from './counterView';
import { Kit } from './kit';
import { DebugPanel } from './debug';
import { delegate, el, esc, setHtml, won } from './dom';
import { SHOP_GAIN_SEAT, SHOP_GAIN_SOLO, recommendShop, shopGains, shopItem, shopItems, type ShopItem } from '../shared/economy';
import { BALANCE, DAYS, MENU, dayDef, eventDef } from '../data';
import { dailyGoal, goalFinal } from '../shared/goals';
import { CHANNEL_NAME, ROLE_NAME, ingName } from './format';
import { renderKds } from './kds';
import { boardHint, counterHint, deliveryHint, fryHint, nudgeDue, pattyDeficit, soloTabHint, type Hint } from './coach';
import { computeShortage, sharedBags } from '../shared/coverage';
import type { Skill } from '../bots/ai';
import { LAST_CALL_SEC, renderChalk, renderClock, renderRadio } from './hud';
import { burger } from './art';
import { CHATTER, FIRST_DAY, SKILL_TIPS, HOWTO, NEWS, NEWS_VER, PICK_DESC, PREP_HINT, SHOP_DESC, SHOP_PAY, SHOP_PAY_NEXT, pickArt } from './copy';
import { ambient, isAmbientOff, isMuted, play, setAmbientOff, setMuted, stream } from './sfx';

/** 무전기 알리기 → 대답하는 AI 자리와 말 */
const PING_REPLY: Record<string, [Role, keyof typeof CHATTER]> = { patty: ['fry', 'pingPatty'], side: ['fry', 'pingSide'], burger: ['board', 'pingBurger'] };

/** 영수증 연출 길이와 도장 찍히는 시점(ms) */
const RC_ANIM_MS = 2500;
const RC_STAMP_MS = 1000;
const OPEN_FX_MS = 1400;
/** 라스트 오더 알림이 떠 있는 실제 시간(배속과 무관) */
const LAST_CALL_TAG_MS = 3000;
const reducedMotion = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

const ME = 'p1';
type Mode = 'ai' | 'solo' | 'online';

const NAMES = ['감자', '피클', '치즈', '양파', '케첩', '머스터드', '베이컨', '토마토', '너겟', '셰이크'];

function myName(): string {
  try {
    const saved = localStorage.getItem('bt.name');
    if (saved) return saved;
    const n = `${NAMES[Math.floor(Math.random() * NAMES.length)]}${Math.floor(10 + Math.random() * 90)}`;
    localStorage.setItem('bt.name', n);
    return n;
  } catch {
    return `알바${Math.floor(10 + Math.random() * 90)}`;
  }
}

/** 온라인 서버 주소. 빌드 때 VITE_SERVER_URL로 정하거나, 서버가 이 페이지를 직접 제공하면 같은 주소를 씁니다. */
async function findServer(): Promise<string | null> {
  const env = (import.meta.env.VITE_SERVER_URL as string | undefined) || '';
  const base = env || new URL('./', location.href).href;
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 2500);
    const r = await fetch(new URL('health', base.endsWith('/') ? base : base + '/'), { signal: ctl.signal });
    clearTimeout(timer);
    const j = (await r.json()) as { burger?: boolean };
    if (!j.burger) return null;
    const u = new URL('ws', base.endsWith('/') ? base : base + '/');
    u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
    return u.href;
  } catch {
    return null;
  }
}

export class App {
  private local: LocalTransport;
  private t: SwitchTransport;
  private mode: Mode = 'ai';
  private server: string | null = null;
  private serverChecked = false;
  private name = myName();
  private roomCode = '';
  private codeInput = '';
  private netMsg = '';
  private retryAt = 0;
  private reportAt = 0;
  private lastPhase = '';
  /** 오늘의 이벤트 한마디를 한 날(영업 시작 몇 초 뒤 AI 동료가 무전) */
  private evChatDay = -1;
  /** 준비 중에 장비가 바뀌면(점검 패널 등) 작업대를 다시 차리기 위한 표식 */
  private prepKey = '';
  private pendingResume: { role: Role; state: unknown } | null = null;
  private dbgBtn: HTMLElement;
  /** M7 플레이 기록: 하루마다 한 줄. 정산 화면에서 내려받습니다. */
  private playLog: Record<string, unknown>[] = [];
  /** 내가 마지막으로 조작한 게임 시각과 '할 일 없음' 통계(영업 중) */
  private idle = { last: -1, max: 0, over20: 0, over20Sec: 0 };
  /** 오늘 내 자리 장비가 꽉 차서 할 일을 못 넣은 시간(게임 초): 영수증 내일 팁에서 장비를 권합니다 */
  private jam = { fryerBasket: 0, packStation: 0, open: 0, at: -1 };
  private view: Role = 'board';
  private board: BoardView;
  private fry: FryView;
  private counter: CounterView;
  private debug: DebugPanel;
  private log: string[] = [];
  private els: Record<string, HTMLElement> = {};

  constructor(root: HTMLElement) {
    this.local = new LocalTransport(ME, { role: 'board' });
    this.t = new SwitchTransport(this.local);
    const stage = el('div', 'stage', root);
    this.els.scene = el('div', 'scene view-board', stage);
    el('div', 'wall', this.els.scene);
    el('div', 'backsplash', this.els.scene);
    el('div', 'counter-top', this.els.scene);
    this.els.chalk = el('div', 'chalk', this.els.scene);
    this.els.clock = el('div', 'wall-clock', this.els.scene);
    this.els.clock.title = '눌러서 잠깐 쉬기';
    this.els.clock.addEventListener('click', () => this.setPause(true));
    // 아티팩트 화면(iframe) 밖에서 마우스를 놓으면 pointerup이 오지 않아 물건이 손에 붙어 다녀요.
    // 누른 채였는데 버튼이 풀린 마우스 움직임이 오면, 밖에서 놓은 것으로 보고 들고 있던 걸 제자리로 돌려요.
    let pressed = false;
    window.addEventListener('pointerdown', () => (pressed = true), true);
    window.addEventListener('pointerup', () => (pressed = false), true);
    window.addEventListener(
      'pointermove',
      (ev) => {
        if (!pressed || ev.pointerType !== 'mouse' || ev.buttons !== 0) return;
        pressed = false;
        window.dispatchEvent(new Event('pointercancel'));
        stream(null);
      },
      true,
    );
    // 휴대폰을 세로로 돌리면 '가로로 돌려 주세요' 안내가 주방을 가려요 → 가려진 동안 시간이 흐르지 않게 멈춰요(혼자·AI 모드).
    if (typeof matchMedia === 'function') {
      const portrait = matchMedia('(orientation: portrait) and (max-width: 820px)');
      portrait.addEventListener?.('change', (e) => {
        if (!e.matches) return;
        window.dispatchEvent(new Event('pointercancel'));
        stream(null);
        this.setPause(true);
      });
    }
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) return;
      // 탭을 떠나면 rAF가 멈춰 붓는 소리가 계속 나고, 손에 든 물건도 '잡힌 채'로 남아요 → 놓은 것으로 처리
      window.dispatchEvent(new Event('pointercancel'));
      stream(null);
      ambient(null); // 환풍기·웅성 소리도 뒤 탭에서 계속 돌지 않게(돌아오면 다음 프레임에 다시 켜져요)
      this.setPause(true);
    });
    this.els.kds = el('div', 'monitor', this.els.scene);
    this.els.boardRoot = el('div', 'station-root', this.els.scene);
    this.els.fryRoot = el('div', 'station-root hidden', this.els.scene);
    this.els.counterRoot = el('div', 'station-root hidden', this.els.scene);
    this.els.radio = el('div', 'radio', this.els.scene);
    this.els.overlay = el('div', 'overlay', stage);
    this.els.coach = el('div', 'coach hidden', stage);
    this.els.rush = el('div', 'rush-banner hidden', stage);
    this.els.chatter = el('div', 'chatter hidden', stage);
    this.els.coachBtn = el('button', 'coach-toggle', stage);
    this.els.coachBtn.addEventListener('click', () => {
      this.coachOn = !this.coachOn;
      try {
        localStorage.setItem('bt.coach', this.coachOn ? '1' : '0');
      } catch {
        /* 저장 못 해도 괜찮음 */
      }
    });
    this.stageEl = stage;
    this.els.muteBtn = el('button', 'mute-toggle', stage);
    // 소리 버튼 3단계: 전부 켬 → 배경음 끔(효과음만) → 음소거 → 전부 켬
    this.els.muteBtn.addEventListener('click', () => {
      if (isMuted()) {
        setMuted(false);
        setAmbientOff(false);
      } else if (!isAmbientOff()) setAmbientOff(true);
      else setMuted(true);
    });
    const kit = new Kit(stage);
    stage.addEventListener('pointerdown', () => this.touch(), true);
    this.board = new BoardView(this.els.boardRoot, this.t, stage, kit);
    this.board.goto = (r) => {
      if (this.solo) this.setView(r);
    };
    this.fry = new FryView(this.els.fryRoot, this.t, kit);
    this.counter = new CounterView(this.els.counterRoot, this.t, kit);
    this.board.onClean = this.fry.onClean = () => this.chat(null, 'clean', true);
    this.debug = new DebugPanel(stage, this.local, { view: () => this.view, setView: (r) => this.setView(r), coachAll: (on) => (on === undefined ? this.coachAll : (this.coachAll = on)), messy: () => (this.board.messy(), this.fry.messy()) });
    const dbg = el('button', 'dbg-open', stage);
    this.dbgBtn = dbg;
    dbg.textContent = '개발자 도구';
    dbg.addEventListener('click', () => this.debug.toggle());

    delegate(this.els.radio, (act) => {
      const [k, v] = act.split(':');
      if (k === 'ping') void this.t.send({ type: 'ping', kind: v });
      if (k === 'tab' && this.solo) this.setView(v as Role);
    });
    delegate(this.els.overlay, (act) => this.overlayAct(act));
    this.els.overlay.addEventListener('input', (ev) => {
      const t = ev.target as HTMLInputElement;
      if (t.name === 'room') this.codeInput = t.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    });
    this.t.onEvent((e) => this.onEvent(e));
    window.addEventListener('keydown', (e) => this.onKey(e));
    window.addEventListener('resize', () => this.fit(stage));
    this.fit(stage);

    this.local.start();
    void findServer().then((url) => {
      this.server = url;
      this.serverChecked = true;
      // 초대 링크(?room=ABCD)로 들어오면 바로 그 방에 들어갑니다.
      const invite = new URLSearchParams(location.search).get('room');
      if (url && invite) this.goOnline(invite.toUpperCase());
    });
    const loop = () => {
      this.render();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  private fit(stage: HTMLElement): void {
    const scale = Math.min(window.innerWidth / 1280, window.innerHeight / 720);
    stage.style.transform = `scale(${scale})`;
    // 휴대폰처럼 많이 줄어들면 작은 글씨를 키웁니다.
    stage.classList.toggle('small-screen', scale < 0.62);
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
    if (this.mode === 'online') return;
    for (const x of ['board', 'fry', 'counter'] as Role[]) this.local.bots.enabled[x] = !this.solo && x !== r;
    if (!this.solo) void this.t.send({ type: 'role.select', role: r });
  }

  private onEvent(e: HostEvent): void {
    const s = this.t.state();
    if (e.type === 'phu.expired') {
      const msg = `보관 시간이 지나 ${ingName(e.pattyType)} ${e.n}개를 버렸어요`;
      if (e.slot !== undefined) {
        this.board.tossPatty(e.slot, e.pattyType);
        this.fry.tossPatty(e.slot, e.pattyType);
        if (this.view === 'board' || this.view === 'fry') play('trash');
      }
      if (this.view === 'board') this.board.say(`${msg} · 오래된 패티부터 써요`);
      else if (this.view === 'fry') this.fry.say(`${msg} · 주문만큼만 구워요`);
      return;
    }
    // 주방 자리: 내가 만들 것이 든 새 주문표가 오면 모니터가 "띵-동"(카운터는 직접 받으니 생략)
    if (e.type === 'order.created' && this.view !== 'counter') {
      const o = this.t.state().orders[e.orderId];
      if (o && (this.solo || o.lines.some((l) => kindRole(l.kind) === this.view))) play('ticket');
    }
    if (e.type === 'order.done') {
      const o = s.orders[e.orderId];
      const r = o.result!;
      const err = r.errors.length ? ` <span class="bad">오류 ${r.errors.length}</span>` : '';
      const sos = (o.closedAt ?? s.time) - o.createdAt;
      if (!r.errors.length && o.lines.some((l) => kindRole(l.kind) === 'board') && (this.hl.fastest === null || sos < this.hl.fastest.sos)) this.hl.fastest = { id: o.id, sos };
      if (o.kind === 'critic' && r.zone === 'green' && !r.errors.length) this.hl.critics++;
      if (o.kind === 'influencer' && r.perfect) this.hl.influencers++;
      const critic = o.kind === 'critic' ? (r.zone === 'green' && !r.errors.length ? ' <span class="good">평론가 만족 ★</span>' : ' <span class="bad">평론가 불만</span>') : o.kind === 'influencer' && r.perfect ? ' <span class="good">인플루언서 업로드 · 친구들 방문</span>' : '';
      this.log.push(`<i class="dot z-${r.zone}"></i>${o.id} ${CHANNEL_NAME[o.channel]} <b>+${won(r.revenue + r.tip + r.freshBonus)}</b>${err}${critic}`);
      if (o.kind === 'influencer' && r.perfect) this.chat(null, 'influencer', true);
      else this.chat('counter', r.errors.length ? 'oops' : o.kind === 'critic' ? 'critic' : 'served');
      play('ding');
    } else if (e.type === 'order.failed') {
      this.log.push(`<i class="dot z-over"></i><span class="bad">${e.orderId} 시간 초과</span>`);
      this.chat(null, 'late', true);
      play('error');
    } else if (e.type === 'customer.left') {
      this.log.push(`<i class="dot z-over"></i><span class="bad">손님이 기다리다 떠났어요</span>`);
    } else if (e.type === 'teamwork') {
      const me = this.t.playerId;
      if (e.by === me) {
        // AI 동료(또는 친구) 부탁을 제때 들어줌
        this.teamPop(`팀워크! +${won(e.tip)}`);
        play('team');
        if (e.asker.startsWith('ai:')) this.chat(e.asker.slice(3) as Role, 'thanks', true);
      } else if (e.asker === me && e.by.startsWith('ai:')) {
        // 내 부탁을 AI가 들어줌(돈은 없음)
        this.chat(e.by.slice(3) as Role, 'answered', true);
      }
    } else if (e.type === 'ping' && e.from !== this.t.playerId) {
      play('ding');
    } else if (e.type === 'ping') {
      // AI 동료가 알리기를 받았다고 대답(실제로 그 일을 먼저 합니다)
      const reply = PING_REPLY[e.kind];
      if (reply) this.chat(reply[0], reply[1], true);
    }
    if (this.log.length > 20) this.log.splice(0, this.log.length - 20);
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key === '`' && this.mode !== 'online') {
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
    if (act === 'resume') {
      this.setPause(false);
      return;
    }
    if (act === 'ready') {
      if (s.phase === 'lobby' || s.phase === 'settlement' || s.phase === 'gameover' || s.phase === 'clear') this.shopMsg = '';
      const me = s.players.find((p) => p.id === this.t.playerId);
      // 온라인 로비·정산에서는 다시 누르면 준비를 취소합니다.
      void this.t.send({ type: 'ready', on: this.mode === 'online' && s.phase !== 'prep' ? !me?.ready : true });
    } else if (act === 'log') {
      this.downloadLog();
    } else if (act === 'news') {
      this.newsOpen = !this.newsOpen;
      try {
        localStorage.setItem('bt.news', this.newsOpen ? '' : NEWS_VER);
      } catch {
        /* 무시 */
      }
    } else if (act === 'continue') {
      const sv = this.readSave();
      if (!sv) return;
      this.overlayAct(`mode:${sv.mode}`);
      this.local.bots.setSkill(sv.skill);
      this.setView(sv.role);
      this.local.host.loadSave(sv.save);
      this.shopMsg = '';
      play('fanfare');
    } else if (act === 'endless') {
      this.shopMsg = '';
      void this.t.send({ type: 'endless' }).then((r) => play(r.ok ? 'fanfare' : 'error'));
    } else if (act.startsWith('buy:')) {
      void this.t.send({ type: 'shop.buy', id: act.slice(4) }).then((r) => {
        play(r.ok ? 'wrap' : 'error');
        this.shopMsg = r.ok ? `${shopItem(act.slice(4))?.name} 구매! 내일부터 적용돼요` : r.error === 'money' ? '자금이 모자라요' : '살 수 없어요';
        if (r.ok) this.writeSave();
      });
    } else if (act.startsWith('pick:')) {
      const r = act.slice(5) as Role;
      if (this.mode === 'online') {
        void this.t.send({ type: 'role.select', role: r }).then((res) => {
          if (res.ok) this.setView(r);
          else play('error');
        });
      } else this.setView(r);
    } else if (act.startsWith('mode:')) {
      const m = act.slice(5) as Mode;
      if (m === 'online') {
        if (!this.server) return;
        this.mode = 'online';
        this.netMsg = '';
        this.solo = false;
        this.board.solo = this.fry.solo = this.counter.solo = false;
        return;
      }
      if (this.mode === 'online') this.goOffline();
      this.mode = m;
      this.solo = m === 'solo';
      this.local.host.setMode(this.solo ? 'solo' : 'ai');
      this.board.solo = this.fry.solo = this.counter.solo = this.solo;
      this.setView(this.view);
    } else if (act.startsWith('skill:')) {
      this.local.bots.setSkill(act.slice(6) as Skill);
    } else if (act === 'room:new') {
      this.goOnline('');
    } else if (act === 'room:join') {
      if (this.codeInput.length === 4) this.goOnline(this.codeInput);
      else this.netMsg = '방 코드 4글자를 넣어 주세요';
    } else if (act === 'room:leave') {
      this.goOffline();
      this.mode = 'online';
    } else if (act === 'room:copy') {
      const u = new URL(location.href);
      u.searchParams.set('room', this.roomCode);
      void navigator.clipboard?.writeText(u.href).then(
        () => (this.netMsg = '초대 링크를 복사했어요'),
        () => (this.netMsg = u.href),
      );
    }
  }

  // ---------- 온라인 ----------

  private goOnline(code: string): void {
    if (!this.server) return;
    // 같은 방에 다시 붙을 때는 내 자리 번호를 들고 가요(서버가 아직 옛 연결을 붙잡고 있어도 그 자리로).
    const pid = code === this.roomCode ? this.t.online?.playerId || undefined : undefined;
    this.t.online?.close();
    this.mode = 'online';
    this.solo = false;
    this.board.solo = this.fry.solo = this.counter.solo = false;
    this.netMsg = '연결 중…';
    const ws = new WsTransport(this.server, code, this.name, pid);
    ws.onWelcome(() => {
      this.roomCode = ws.room;
      this.netMsg = '';
      this.retryAt = 0;
      if (ws.resume) this.pendingResume = ws.resume;
    });
    this.t.use(ws);
  }

  private goOffline(): void {
    const ws = this.t.online;
    this.roomCode = '';
    this.retryAt = 0;
    this.pendingResume = null;
    if (ws) ws.close();
    this.t.use(this.local);
    this.mode = 'ai';
    this.lastPhase = this.local.state().phase;
    this.setView(this.view);
  }

  /** 끊기면 2초마다 같은 방·같은 이름으로 다시 들어갑니다(자리는 서버가 지켜 둠). */
  private netTick(s: SharedState): void {
    const ws = this.t.online;
    if (!ws) return;
    ws.watchdog();
    if (ws.status === 'closed') {
      if (!this.roomCode) {
        // 방에 들어가기 전에 끊김(없는 방, 서버 꺼짐 등)
        this.netMsg = ws.error || '서버에 연결하지 못했어요';
        this.t.use(this.local);
        return;
      }
      const now = performance.now();
      if (!this.retryAt) this.retryAt = now + 2000;
      else if (now >= this.retryAt) {
        this.retryAt = now + 4000;
        this.goOnline(this.roomCode);
      }
      return;
    }
    if (ws.rejected) {
      // 없는 방, 가득 찬 방(서버가 다시 켜져 방이 사라진 경우 포함)
      // 함께 놀던 방에 다시 붙다가 '방이 없어요'면 서버가 새로 켜진 거예요(방은 서버 메모리에만 있어요).
      this.netMsg = this.roomCode && /방이 없어요/.test(ws.error) ? '서버가 다시 시작돼 방이 사라졌어요 · 새 방을 만들어 친구를 다시 불러 주세요' : ws.error;
      this.roomCode = '';
      ws.close();
      this.t.use(this.local);
      return;
    }
    if (!ws.ready) return;
    // 서버가 정해 준 내 포지션을 따라갑니다.
    const me = s.players.find((p) => p.id === ws.playerId);
    if (me?.role && me.role !== this.view) this.setView(me.role);
    // 1초마다 내 작업대 상태를 맡겨 둡니다(끊기면 AI가 여기서부터 이어받음).
    const live = s.phase === 'prep' || s.phase === 'open' || s.phase === 'closing';
    const now = performance.now();
    if (live && now >= this.reportAt) {
      this.reportAt = now + 1000;
      ws.reportStation(this.view, this.viewState(this.view));
    }
  }

  /** 조작 간격 기록: PLAN M7 기준 '할 일 없음 20초 초과' 구간을 셉니다. */
  /** 혼자·AI 모드의 영업 중에만 멈출 수 있어요(온라인은 다른 사람이 있으니 불가). */
  private canPause(): boolean {
    const ph = this.local.state().phase;
    return this.mode !== 'online' && (ph === 'prep' || ph === 'open' || ph === 'closing');
  }

  private setPause(on: boolean): void {
    if (on && !this.canPause()) return;
    if (this.userPaused === on) return;
    this.userPaused = on;
    this.local.paused = on;
    play('ding');
  }

  private touch(): void {
    const s = this.t.state();
    if (s.phase !== 'open' && s.phase !== 'closing') return;
    const i = this.idle;
    if (i.last >= 0) {
      const gap = s.time - i.last;
      i.max = Math.max(i.max, gap);
      if (gap > 20) {
        i.over20++;
        i.over20Sec += gap;
      }
    }
    i.last = s.time;
  }

  /** 이 기기의 최고 기록(가장 멀리 간 날, 하루 최고 순이익) */
  private best: { day: number; net: number } = (() => {
    try {
      return { day: 0, net: 0, ...JSON.parse(localStorage.getItem('bt.best') ?? '{}') };
    } catch {
      return { day: 0, net: 0 };
    }
  })();
  private newBest = '';

  private readSave(): { save: CampaignSave; mode: 'ai' | 'solo'; role: Role; skill: Skill } | null {
    try {
      const d = JSON.parse(localStorage.getItem('bt.save') ?? 'null');
      // 손으로 고쳤거나 깨진 저장은 '이어하기'를 띄우지 않아요(이상한 'x일 차' 버튼·불러오기 오류 방지)
      const ok =
        d &&
        d.save?.v === 1 &&
        Number.isInteger(d.save.day) &&
        d.save.day >= 0 &&
        Number.isFinite(d.save.money) &&
        (d.mode === 'ai' || d.mode === 'solo') &&
        ['board', 'fry', 'counter'].includes(d.role);
      return ok ? d : null;
    } catch {
      return null;
    }
  }
  private writeSave(): void {
    if (this.mode === 'online') return;
    const save = this.local.host.saveData();
    if (!save) return;
    try {
      localStorage.setItem('bt.save', JSON.stringify({ save, mode: this.mode, role: this.view, skill: this.local.bots.workers.board.skill }));
    } catch {
      /* 저장 못 해도 괜찮음 */
    }
  }
  private clearSave(): void {
    if (this.mode === 'online') return;
    try {
      localStorage.removeItem('bt.save');
    } catch {
      /* 무시 */
    }
  }
  private newsOpen = (() => {
    try {
      return localStorage.getItem('bt.news') !== NEWS_VER;
    } catch {
      return true;
    }
  })();
  private newsHtml(): string {
    if (!this.newsOpen) return '<button class="news-pill" data-act="news">★ 새로 생긴 것 보기</button>';
    return `<div class="news-card"><div class="news-head"><b>★ 새로 생긴 것</b><button data-act="news">접기</button></div>
      ${NEWS.map(([t, d]) => `<div class="news-row"><b>${esc(t)}</b><span>${esc(d)}</span></div>`).join('')}</div>`;
  }

  private recordDay(s: SharedState): void {
    const r = s.lastSettlement;
    if (!r) return;
    // 살아남은 날만 '도달한 날'로 셉니다.
    this.newBest = '';
    if (s.phase !== 'gameover' && r.day > this.best.day) {
      this.best.day = r.day;
      if (r.day > DAYS.length) this.newBest = `신기록! ${r.day}일 차까지 버텼어요`;
    }
    if (r.net > this.best.net) {
      this.best.net = r.net;
      this.newBest = this.newBest || `신기록! 하루 순이익 ${won(r.net)}`;
    }
    try {
      localStorage.setItem('bt.best', JSON.stringify(this.best));
    } catch {
      /* 저장 못 해도 괜찮음 */
    }
    const st = r.stats;
    const n = st.ordersDone || 1;
    this.playLog.push({
      at: new Date().toISOString(),
      mode: this.mode,
      role: this.solo ? 'all' : this.view,
      teammates: this.mode === 'ai' ? this.local.bots.workers.board.skill : this.mode === 'online' ? s.players.filter((p) => !p.bot).length + '명' : '-',
      day: r.day,
      result: s.phase,
      ordersDone: st.ordersDone,
      ordersFailed: st.ordersFailed,
      failRate: Math.round((st.ordersFailed / Math.max(1, st.ordersDone + st.ordersFailed)) * 1000) / 10,
      customersLeft: st.customersLeft,
      avgSos: Math.round(st.sosTotal / n),
      greenPct: Math.round((st.zones.green / n) * 100),
      itemErrors: st.itemErrors,
      wasted: st.wasted,
      revenue: r.revenue,
      net: r.net,
      money: r.moneyAfter,
      rating: Math.round(r.ratingAfter * 100) / 100,
      idleMaxSec: Math.round(this.idle.max),
      idleOver20: this.idle.over20,
      idleOver20Sec: Math.round(this.idle.over20Sec),
      // 플레이테스트 분석용: 그날 이벤트, 산 장비·메뉴, 만료·탄 수
      event: s.event ?? null,
      upgrades: { ...s.owned.upgrades },
      menus: [...s.owned.menus],
      expired: st.expired ?? 0,
      burnt: st.burnt ?? 0,
    });
    this.idle = { last: -1, max: 0, over20: 0, over20Sec: 0 };
  }

  private downloadLog(): void {
    const text = JSON.stringify(this.playLog, null, 2);
    try {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      a.download = `burger-town-play-${new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '')}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      this.shopMsg = '플레이 기록을 내려받았어요';
    } catch {
      void navigator.clipboard?.writeText(text);
      this.shopMsg = '플레이 기록을 복사했어요';
    }
  }

  private viewState(r: Role): unknown {
    return r === 'board' ? this.board.state : r === 'fry' ? this.fry.state : this.counter.state;
  }

  /** 포지션별 무전기 이름표(온라인: 나 / 친구 이름 / AI) */
  private labels(s: SharedState): Record<Role, string> | undefined {
    if (this.mode !== 'online') return undefined;
    const out = {} as Record<Role, string>;
    for (const r of ['board', 'fry', 'counter'] as Role[]) {
      const p = s.players.find((x) => x.role === r && !x.bot);
      out[r] = !p ? 'AI' : p.id === this.t.playerId ? '나' : p.name;
    }
    return out;
  }

  private render(): void {
    const s = this.t.state();
    this.netTick(s);
    // 새 하루(준비)마다 작업대를 새로 차립니다. 다시 접속했다면 맡겨 둔 상태로 되돌립니다.
    if (s.phase !== this.lastPhase) {
      // 캠페인 저장: 정산 화면에 오면 저장, 게임 오버·통과면 지웁니다(로컬 모드만).
      if (s.phase === 'settlement') this.writeSave();
      else if (s.phase === 'gameover' || s.phase === 'clear') this.clearSave();
      if ((s.phase === 'settlement' || s.phase === 'gameover' || s.phase === 'clear') && this.lastPhase && this.lastPhase !== 'lobby') {
        this.hl.combo = Math.max(this.board.bestCombo, this.counter.bestCombo);
        this.recordDay(s);
        play(s.phase === 'gameover' ? 'error' : 'fanfare');
      }
      if (s.phase === 'open') { this.idle.last = s.time; this.jam = { fryerBasket: 0, packStation: 0, open: 0, at: s.time }; }
      if (s.phase === 'closing') {
        this.closeAt = performance.now();
        play('bell');
      }
      if (s.phase === 'open' && this.lastPhase === 'prep' && this.dayTip?.shown) this.markTipSeen(this.dayTip.key);
      if (s.phase === 'open' && this.lastPhase === 'prep' && this.firstTime()) this.markTipSeen(`intro:${this.view}`);
      if (s.phase === 'open' && this.lastPhase === 'prep') {
        this.openAt = performance.now();
        play('register');
      }
      if (s.phase === 'prep') {
        this.prepAt = performance.now();
        this.lastCallDay = 0;
        this.hl = { fastest: null, critics: 0, combo: 0, influencers: 0 };
        this.goalDay = 0;
        this.streakMemo = null;
        this.log = []; // 전날 알림이 새 날 모니터에 남지 않게
        this.board.bestCombo = this.counter.bestCombo = 0;
        this.board.reset();
        this.fry.reset();
        this.counter.reset();
      }
      this.lastPhase = s.phase;
    }
    if (s.phase === 'prep') {
      const key = `${s.day}|${JSON.stringify(s.owned.upgrades)}`;
      if (this.prepKey && key !== this.prepKey) {
        this.board.reset();
        this.fry.reset();
        this.counter.reset();
      }
      this.prepKey = key;
    } else this.prepKey = '';
    if (this.pendingResume && this.t.online?.ready) {
      const { role, state } = this.pendingResume;
      const copy = structuredClone(state);
      if (role === 'board') this.board.state = copy as typeof this.board.state;
      else if (role === 'fry') this.fry.state = copy as typeof this.fry.state;
      else this.counter.state = copy as typeof this.counter.state;
      this.pendingResume = null;
    }
    this.dbgBtn.classList.toggle('hidden', this.mode === 'online');
    const aiOn = this.mode === 'online' ? this.onlineBots(s) : this.local.bots.enabled;
    renderChalk(this.els.chalk, s);
    ambient(
      this.mode !== 'online' && this.local.paused
        ? null
        : s.phase === 'open'
          ? s.line.length / 6 + (this.inRush ? 0.4 : 0) + (s.event === 'festival' ? 0.25 : 0) // 축제 날은 밖이 더 시끌시끌
          : s.phase === 'prep' || s.phase === 'closing'
            ? -1
            : null,
      // 튀기는 바스켓(크게) + 패티가 지나가는 브로일러 레인(작게)
      this.view === 'fry' ? this.fry.state.baskets.filter((b) => b.state === 'cooking').length / 2 + this.fry.state.lanes.filter((l) => l.length > 0).length * 0.25 : 0,
      s.event === 'rain',
    );
    // 오늘의 목표를 영업 중에 채우면 그 순간 팡파르 + 칠판에서 반짝
    if (s.phase === 'open' && s.event && this.evChatDay !== s.day && s.clock > 4) {
      this.evChatDay = s.day;
      const key = `ev_${s.event}` as keyof typeof CHATTER;
      if (key in CHATTER) this.chat(null, key, true);
    }
    if (s.phase === 'open' && this.goalDay !== s.day && dailyGoal(s.day, s.dayStats, s.mode)?.done) {
      this.goalDay = s.day;
      play('fanfare');
      this.teamPop(`🎯 오늘의 목표 달성! ${dailyGoal(s.day, s.dayStats, s.mode)!.text}`);
      this.els.chalk.classList.remove('goal-flash');
      void this.els.chalk.offsetWidth;
      this.els.chalk.classList.add('goal-flash');
    }
    renderClock(this.els.clock, s);
    if (s.phase === 'open' && s.clock >= BALANCE.phase.openSeconds - LAST_CALL_SEC && this.lastCallDay !== s.day) {
      this.lastCallDay = s.day;
      this.lastCallAt = performance.now();
      play('bell');
    }
    const urgent = this.solo ? this.urgent(s) : null;
    if (urgent) this.alertUrgent(urgent);
    renderRadio(this.els.radio, s, this.t.playerId, aiOn, this.solo ? this.badges(s) : null, this.view, this.labels(s), urgent);
    renderKds(this.els.kds, s, this.view, this.log, sharedBags(s));
    // 솔로에서는 안 보이는 작업대도 시간이 흐르도록 함께 갱신합니다.
    if (this.view === 'board' || this.solo) this.board.render(s);
    if (this.view === 'fry' || this.solo) this.fry.render(s);
    if (this.view === 'counter' || this.solo) this.counter.render(s);
    this.renderOverlay(s);
    this.renderCoach(s);
    this.trackJam(s);
    this.renderRush(s);
    this.watchChatter(s);
    this.debug.render();
  }

  private onlineBots(s: SharedState): Record<Role, boolean> {
    const has = (r: Role) => s.players.some((p) => p.role === r && !p.bot);
    return { board: !has('board'), fry: !has('fry'), counter: !has('counter') };
  }

  private stageEl!: HTMLElement;
  /** 벽시계·탭 숨김으로 멈춘 상태(혼자·AI 모드) */
  private userPaused = false;
  /** 오늘의 하이라이트(정산 화면) */
  /** 목표 연속 달성: 하루 정산마다 한 번만 계산해 이 기기에 저장(bt.goalStreak) */
  private streakMemo: { day: number; streak: number } | null = null;
  private goalStreak(day: number, ok: boolean): number {
    if (this.streakMemo?.day === day) return this.streakMemo.streak;
    let prev = { day: 0, streak: 0 };
    try {
      prev = JSON.parse(localStorage.getItem('bt.goalStreak') ?? 'null') ?? prev;
    } catch {
      /* 저장소를 못 쓰면 오늘만 */
    }
    // 같은 날을 다시 하면 어제까지의 연속에 이어서, 하루를 건너뛰었거나 실패하면 0부터
    const base = prev.day === day - 1 ? prev.streak : prev.day === day ? (prev as { before?: number }).before ?? 0 : 0;
    const streak = ok ? base + 1 : 0;
    try {
      localStorage.setItem('bt.goalStreak', JSON.stringify({ day, streak, before: base }));
    } catch {
      /* 무시 */
    }
    this.streakMemo = { day, streak };
    return streak;
  }
  /** 오늘의 목표 달성 연출을 한 날(하루 한 번) */
  private goalDay = 0;
  private hl: { fastest: { id: number; sos: number } | null; critics: number; combo: number; influencers: number } = { fastest: null, critics: 0, combo: 0, influencers: 0 };
  /** 첫 플레이 안내(손가락). 1일 차엔 기본 켜짐, 끄면 기억합니다. */
  /** 개발자 도구: 2일 차 이후에도 1일 차처럼 안내를 전부(점검용) */
  private coachAll = false;
  private coachOn = (() => {
    try {
      return localStorage.getItem('bt.coach') !== '0';
    } catch {
      return true;
    }
  })();

  /** AI 동료 무전 한마디: 6초에 한 번까지, 신입·숙련 말투가 다릅니다. */
  private chatAt = 0;
  private chatPrev: { phu: number; fries: number; burgers: number } | null = null;
  private chat(role: Role | null, kind: keyof typeof CHATTER, force = false): void {
    if (this.mode !== 'ai') return;
    // 1일 차 안내 말풍선과 겹치지 않게
    if (!this.els.coach.classList.contains('hidden')) return;
    const bots = this.local.bots;
    const ais = (['board', 'fry', 'counter'] as Role[]).filter((r) => bots.enabled[r]);
    const who = role && bots.enabled[role] ? role : role ? null : ais[Math.floor(Math.random() * ais.length)];
    if (!who) return;
    const now = performance.now();
    if (now - this.chatAt < (force ? 2500 : 6000)) return;
    this.chatAt = now;
    const skill = bots.workers[who].skill;
    const lines = CHATTER[kind][skill];
    const line = lines[Math.floor(Math.random() * lines.length)];
    const box = this.els.chatter;
    setHtml(box, `<small>${ROLE_NAME[who]} · ${skill === 'pro' ? '숙련' : '신입'}</small>${esc(line)}`);
    box.className = `chatter r-${who}`;
    clearTimeout(this.chatTimer);
    this.chatTimer = window.setTimeout(() => box.classList.add('hidden'), 2600);
  }
  private chatTimer = 0;

  /** 공유 상태 변화로 AI 동료의 작업을 알아챕니다(보관함 패티·전달대 감자·버거). */
  private watchChatter(s: SharedState): void {
    if (s.phase !== 'open' && s.phase !== 'closing') {
      this.chatPrev = null;
      return;
    }
    const cur = {
      phu: s.phu.reduce((a, p) => a + p.patties.length, 0),
      fries: s.pass.filter((i) => i.kind.startsWith('fries:') || i.kind.startsWith('side:')).length,
      burgers: s.pass.filter((i) => i.kind.startsWith('burger:')).length,
    };
    const prev = this.chatPrev;
    this.chatPrev = cur;
    if (!prev || Math.random() > 0.5) return; // 매번 말하면 시끄러워요
    if (cur.phu > prev.phu) this.chat('fry', 'patty');
    else if (cur.fries > prev.fries) this.chat('fry', 'fries');
    else if (cur.burgers > prev.burgers) this.chat('board', 'burger');
  }

  /** 점심·저녁 러시: 시작할 때 알리고, 끝나면 그 구간 성적을 보여 줍니다. */
  /** 지금 러시 중(배경 웅성거림을 키움) */
  private inRush = false;
  private rush: { day: number; idx: number; startDone: number; startFailed: number; startSos: number; showUntil: number } = { day: 0, idx: -1, startDone: 0, startFailed: 0, startSos: 0, showUntil: 0 };
  private renderRush(s: SharedState): void {
    const box = this.els.rush;
    this.inRush = false;
    if (s.phase !== 'open' && s.phase !== 'closing') {
      box.classList.add('hidden');
      this.rush.idx = -1;
      return;
    }
    // 도착 간격이 가장 짧은 구간들이 러시입니다(balance.json arrival)
    const minGap = Math.min(...BALANCE.arrival.map((a) => a.interval));
    const waves: { from: number; to: number }[] = [];
    BALANCE.arrival.forEach((a, i) => {
      if (a.interval === minGap) waves.push({ from: i ? BALANCE.arrival[i - 1].until : 0, to: a.until });
    });
    const names = ['점심 러시', '저녁 러시', '러시'];
    const st = s.dayStats;
    const now = performance.now();
    if (this.rush.day !== s.day) this.rush = { day: s.day, idx: -1, startDone: 0, startFailed: 0, startSos: 0, showUntil: 0 };
    // 상태 번호: 2k = k번째 러시 중, 2k+1 = 끝난 뒤
    let idx = -1;
    waves.forEach((w, k) => {
      if (s.clock >= w.from) idx = s.clock < w.to ? 2 * k : 2 * k + 1;
    });
    this.inRush = idx >= 0 && idx % 2 === 0;
    // 중간에 들어온 경우(디버그 시간 이동 등)에도 지금부터 성적을 셉니다.
    if (this.rush.idx === -1 && idx >= 0) this.rush = { ...this.rush, startDone: st.ordersDone, startFailed: st.ordersFailed, startSos: st.sosTotal };
    if ((idx !== this.rush.idx && this.rush.idx !== -1) || (this.rush.idx === -1 && idx >= 0 && idx % 2 === 0 && s.clock - waves[idx / 2].from < 2)) {
      const k = Math.floor(idx / 2);
      const name = names[Math.min(k, names.length - 1)];
      if (idx % 2 === 0) {
        this.rush = { ...this.rush, startDone: st.ordersDone, startFailed: st.ordersFailed, startSos: st.sosTotal };
        setHtml(box, `<b>${name}!</b><span>손님이 몰려와요 · 버텨 봐요!</span>`);
        this.chat(null, 'rush', true);
        box.className = 'rush-banner start';
        play('ding');
      } else {
        const done = st.ordersDone - this.rush.startDone;
        const failed = st.ordersFailed - this.rush.startFailed;
        const avg = done ? Math.round((st.sosTotal - this.rush.startSos) / done) : 0;
        const grade = failed === 0 && done > 0 ? (avg <= BALANCE.sos.green ? '완벽!' : '무사 통과') : failed <= 1 ? '아슬아슬' : '휴…';
        setHtml(box, `<b>${name} 끝! <em>${grade}</em></b><span>처리 ${done}건 · 실패 ${failed}건${done ? ` · 평균 ${avg}초` : ''}</span><small>잠깐 숨 돌리며 재료를 채워 두세요</small>`);
        box.className = 'rush-banner end';
        this.chat(null, failed === 0 ? 'rushWin' : 'rushEnd', true);
        play(failed === 0 ? 'fanfare' : 'ding');
      }
      this.rush.showUntil = now + 3500;
    }
    this.rush.idx = idx;
    if (now > this.rush.showUntil) box.classList.add('hidden');
  }

  /** 첫 배달을 마쳤는지(배달 안내는 그 전까지만) */
  private delivDone(): boolean {
    try {
      return localStorage.getItem('bt.deliv') === '1';
    } catch {
      return true;
    }
  }

  /** 배달 첫 안내 중: 배달 흐름이 우선, 그 사이(또는 기사님을 기다리는 동안)에는 손이 멈췄을 때 다른 일도 짚어 줍니다. */
  private delivLearnHint(s: SharedState, more: boolean) {
    const d = deliveryHint(this.counter.state, s);
    // 첫 배달 봉투를 채우는 중이면 무엇을 담을지도 계속 짚어 줍니다(2일 차엔 손을 놓아야만 떠서 봉투가 멈춰 있었어요).
    const filling = this.counter.state.packs.some((p) => p && s.orders[p.orderId]?.channel === 'deliv' && s.orders[p.orderId]?.state === 'open');
    if (!d && filling) return counterHint(this.counter.state, s);
    if (!more || (d && d.sel !== '.bag-on-shelf')) return d;
    return counterHint(this.counter.state, s) ?? d;
  }

  private renderCoach(s: SharedState): void {
    const live = s.phase === 'prep' || s.phase === 'open' || s.phase === 'closing';
    const delivLearn = live && s.day > 1 && this.view === 'counter' && !this.delivDone() && (s.deliveryShelf.length > 0 || Object.values(s.orders).some((o) => o.state === 'open' && o.channel === 'deliv'));
    // 2일 차부터는 손을 COACH_IDLE_SEC 넘게 놓고 있을 때만 살짝 짚어 줍니다(익숙한 사람은 거의 안 봐요).
    const nudge = live && nudgeDue(s, this.idle.last);
    const allowed = (live && (s.day === 1 || this.coachAll)) || delivLearn || nudge;
    this.els.coachBtn.classList.toggle('hidden', !allowed);
    // 위쪽 작은 아이콘 버튼(재료 이름을 가리지 않게). 뜻은 툴팁으로.
    setHtml(this.els.coachBtn, this.coachOn ? '💡' : '<s>💡</s>');
    this.els.coachBtn.title = this.coachOn ? '안내 끄기' : '안내 켜기';
    this.els.coachBtn.classList.toggle('off', !this.coachOn);
    setHtml(this.els.muteBtn, isMuted() ? '🔇' : isAmbientOff() ? '🔉' : '🔊');
    this.els.muteBtn.title = isMuted() ? '소리 켜기' : isAmbientOff() ? '효과음만 (누르면 음소거)' : '소리 켬 (누르면 배경음 끄기)';
    let hint = null;
    const talking = this.view === 'board' ? this.board.talking : this.view === 'fry' ? this.fry.talking : this.counter.talking;
    if (allowed && this.coachOn && !talking) {
      hint = delivLearn ? this.delivLearnHint(s, nudge || this.coachAll) : this.view === 'board' ? boardHint(this.board.state, s, s.time) : this.view === 'fry' ? fryHint(this.fry.state, s, s.time) : counterHint(this.counter.state, s);
    }
    // 할 일이 없고 자국·찌꺼기가 쌓였으면 정리 안내(점수 영향 없음)
    if (!hint && allowed && this.coachOn && !talking && !delivLearn && s.phase === 'open') {
      if (this.view === 'board' && this.board.messCount >= 3) hint = { sel: '.rag', text: '한가할 땐 행주를 누른 채 소스 자국을 문질러 닦아요', to: '.splat', idle: true };
      else if (this.view === 'fry' && this.fry.crumbCount >= 3) hint = { sel: '.skimmer', text: '한가할 땐 거름망을 누른 채 기름 위 찌꺼기를 훑어요', to: '.fcrumb', idle: true };
    }
    let root: HTMLElement = this.view === 'board' ? this.els.boardRoot : this.view === 'fry' ? this.els.fryRoot : this.els.counterRoot;
    if (allowed && this.coachOn && !talking && this.solo) {
      const hints: Record<Role, Hint | null> = {
        board: boardHint(this.board.state, s, s.time),
        fry: fryHint(this.fry.state, s, s.time),
        counter: counterHint(this.counter.state, s),
      };
      hints[this.view] = hint && root.querySelector(hint.sel) ? hint : null;
      const tab = soloTabHint(this.view, hints, this.urgent(s), this.badges(s), ROLE_NAME);
      if (tab) {
        hint = tab;
        root = this.els.radio;
      }
    }
    const target = hint ? root.querySelector<HTMLElement>(hint.sel) : null;
    // 놓을 곳 표시: 이전 표시를 지우고, 대상이 있으면 점선 테두리로 짚어 줍니다.
    const dest = hint?.to && target ? root.querySelector<HTMLElement>(hint.to) : null;
    for (const e of this.stageEl.querySelectorAll('.coach-dest')) if (e !== dest) e.classList.remove('coach-dest');
    dest?.classList.add('coach-dest');
    if (!hint || !target) {
      this.els.coach.classList.add('hidden');
      return;
    }
    this.els.coach.classList.toggle('nudge', s.day > 1 && !delivLearn && !this.coachAll);
    this.els.coach.dataset.sel = hint.sel; // 자동 점검 스크립트가 가리키는 대상을 찾을 수 있게
    this.els.coach.dataset.to = hint.to ?? '';
    this.els.coach.dataset.idle = hint.idle ? '1' : '';
    const st = this.stageEl.getBoundingClientRect();
    const scale = st.width / 1280;
    const toStage = (b: DOMRect) => ({ l: (b.left - st.left) / scale, t: (b.top - st.top) / scale, r: (b.right - st.left) / scale, b: (b.bottom - st.top) / scale });
    const tr = toStage(target.getBoundingClientRect());
    const x = (tr.l + tr.r) / 2;
    const c = this.els.coach;
    c.classList.remove('hidden');
    setHtml(c, `<div class="coach-text">${esc(hint.text)}</div><div class="coach-arrow"></div>`);
    // 가리면 안 되는 것: 가리키는 대상, 손님 말풍선·태그, 준비 카드
    const keep = [tr, ...[...this.stageEl.querySelectorAll<HTMLElement>('.bubble, .cust-tag, .prep-card, .critic-card')].map((e) => toStage(e.getBoundingClientRect()))];
    // 대상이 말풍선 안의 칩이면 말풍선 전체를 기준으로 위·아래를 정합니다.
    const box0 = keep.slice(1).find((k) => k.l <= tr.l && k.r >= tr.r && k.t <= tr.t && k.b >= tr.b);
    const ar = box0 ? { l: tr.l, r: tr.r, t: Math.min(tr.t, box0.t), b: Math.max(tr.b, box0.b) } : tr;
    const textEl = c.firstElementChild as HTMLElement;
    const w = textEl.offsetWidth;
    const h = textEl.offsetHeight + 22;
    // 말풍선 글 상자는 화면 안쪽으로 밀고, 화살표는 대상 가운데를 그대로 가리킵니다.
    const cx = Math.min(1280 - w / 2 - 6, Math.max(w / 2 + 6, x));
    const box = (top: number) => ({ l: cx - w / 2, r: cx + w / 2, t: top, b: top + h - 22 });
    const hits = (bx: { l: number; r: number; t: number; b: number }) => keep.some((k) => bx.l < k.r && bx.r > k.l && bx.t < k.b && bx.b > k.t);
    const above = Math.max(70, ar.t);
    let mode: 'above' | 'below' | 'mini' = 'above';
    if (hits(box(above - h))) mode = !hits(box(ar.b + 22)) && ar.b + h < 720 ? 'below' : 'mini';
    c.classList.toggle('below', mode === 'below');
    c.classList.toggle('mini', mode === 'mini');
    c.style.left = `${x}px`;
    c.style.top = `${mode === 'below' ? ar.b : above}px`;
    c.style.setProperty('--dx', `${cx - x}px`);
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

  /** 솔로: 지금 가 봐야 하는 자리와 이유(없으면 null) */
  private urgent(s: SharedState): Record<Role, string | null> {
    if (s.phase !== 'open' && s.phase !== 'closing') return { board: null, fry: null, counter: null };
    const open = Object.values(s.orders).filter((o) => o.state === 'open');
    const bags = sharedBags(s);
    // 늦어지는 주문(초록 구간을 넘김)에 그 자리 몫이 남아 있으면 급함
    const late = open.filter((o) => s.time - o.createdAt > BALANCE.sos.green);
    const lateFor = (role: Role) => late.length > 0 && Object.values(computeShortage(late, s.pass, bags, role)).some((n) => n > 0);
    const done = this.fry.doneBaskets(s.time);
    const driver = s.drivers.some((d) => s.time >= d.arrivedAt);
    // 주방 몫(버거·사이드)이 전달대에 다 나온 주문이 있으면 카운터 차례
    const kitchenDone = open.some((o) => {
      const sh = computeShortage([o], s.pass, bags);
      return o.lines.some((l) => l.kind.startsWith('burger:') || l.kind.startsWith('fries:') || l.kind.startsWith('side:')) &&
        !Object.entries(sh).some(([k, n]) => n > 0 && (k.startsWith('burger:') || k.startsWith('fries:') || k.startsWith('side:')));
    });
    return {
      board: lateFor('board') ? '늦은 주문' : null,
      fry: done ? '바스켓 완료' : lateFor('fry') ? '늦은 주문' : pattyDeficit(this.fry.state, s) ? '패티 없음' : null,
      counter: driver ? '기사님 대기' : kitchenDone ? '음식 나옴' : null,
    };
  }

  /** 다른 자리가 새로 급해지면 한 번만 알림음 */
  private lastUrgent: Record<Role, string | null> = { board: null, fry: null, counter: null };
  private alertUrgent(u: Record<Role, string | null>): void {
    for (const r of ['board', 'fry', 'counter'] as Role[]) {
      if (u[r] && u[r] !== this.lastUrgent[r] && r !== this.view) play('alert');
    }
    this.lastUrgent = u;
  }

  /** 무전기 옆 '팀워크!' 팝 */
  private teamPop(text: string): void {
    const pop = el('div', 'team-pop', this.stageEl);
    pop.textContent = text;
    window.setTimeout(() => pop.remove(), 1600);
  }

  private highlightLine(r?: Settlement): string {
    const h = this.hl;
    const parts: string[] = [];
    if (r?.stats.perfects) parts.push(`완벽한 쟁반 <b>${r.stats.perfects}개</b>`);
    if (r?.stats.teamwork) parts.push(`팀워크 <b>${r.stats.teamwork}번</b>`);
    if (h.fastest) parts.push(`가장 빠른 버거 주문 <b>${h.fastest.id}번 ${Math.round(h.fastest.sos)}초</b>`);
    if (h.combo >= 2) parts.push(`최고 콤보 <b>×${h.combo}</b>`);
    if (h.critics) parts.push(`평론가 만족 <b>${h.critics}명</b>`);
    if (h.influencers) parts.push(`인플루언서 업로드 <b>${h.influencers}번</b> · 친구들이 찾아왔어요`);
    if (this.board.wiped >= 3) parts.push(`행주로 닦은 자국 <b>${this.board.wiped}개</b> · 반짝반짝 주방`);
    if (this.fry.skimmed >= 3) parts.push(`거름망으로 건진 찌꺼기 <b>${this.fry.skimmed}개</b> · 맑은 기름`);
    const g = r ? dailyGoal(r.day, r.stats, this.t.state().mode) : null;
    const streak = g && r ? this.goalStreak(r.day, goalFinal(g)) : 0;
    const goal = g ? `<div class="rc-goal ${goalFinal(g) ? 'ok' : 'no'}">${goalFinal(g) ? '🎯 오늘의 목표 달성!' : '오늘의 목표는 아쉽게'} · ${esc(g.text)}${g.need ? ` (${g.cur}/${g.need})` : ''}${streak >= 2 ? ` <span class="rc-streak">🔥 ${streak}일 연속</span>` : ''}</div>` : '';
    if (goal) return goal + (parts.length ? `<div class="rc-hl">★ 오늘의 하이라이트 · ${parts.join(' · ')}</div>` : '');
    return parts.length ? `<div class="rc-hl">★ 오늘의 하이라이트 · ${parts.join(' · ')}</div>` : '';
  }

  /** 바스켓·포장 자리가 모두 찬 채로 더 할 일이 밀려 있던 시간을 셉니다(내 자리만, 혼자 하기는 둘 다). */
  private trackJam(s: SharedState): void {
    const j = this.jam;
    const dt = j.at >= 0 ? s.time - j.at : 0;
    j.at = s.time;
    if (s.phase !== 'open' || dt <= 0 || dt > 2) return;
    j.open += dt;
    const open = Object.values(s.orders).filter((o) => o.state === 'open');
    if ((this.view === 'fry' || this.solo) && this.fry.state.baskets.every((b) => b.state !== 'empty')) {
      const short = computeShortage(open, s.pass, sharedBags(s), 'fry');
      if (Object.keys(short).some((k) => k.startsWith('fries:') || k.startsWith('side:'))) j.fryerBasket += dt;
    }
    if ((this.view === 'counter' || this.solo) && this.counter.state.packs.every((p) => p) && open.some((o) => !this.counter.state.packs.some((p) => p?.orderId === o.id))) j.packStation += dt;
  }

  /** 장비가 꽉 차 밀린 시간이 길었고 그 장비를 아직 안 샀으면 그걸 권합니다 */
  private jamTip(failed: number): [number, string] | null {
    const s = this.t.state();
    const best = (['fryerBasket', 'packStation'] as const)
      .filter((id) => !(s.owned.upgrades[id] ?? 0))
      .map((id) => [id, this.jam[id]] as const)
      .sort((a, b) => b[1] - a[1])[0];
    const share = this.jam.open > 0 ? best ? best[1] / this.jam.open : 0 : 0;
    if (!best || share < 0.15 || failed === 0) return null;
    const it = shopItem(best[0]);
    if (!it) return null;
    const what = best[0] === 'fryerBasket' ? '바스켓이 모두 차서 감자·사이드를 못 넣은' : '포장 자리가 모두 차서 새 주문표를 못 놓은';
    const g = shopGains(this.solo, this.view)[best[0]];
    const gain = Array.isArray(g) ? g[0] : g;
    if (!gain) return null;
    const pay = gain ? ` · 하루 +${String(Math.round(gain / 1000) / 10)}만 원쯤, ${Math.ceil(it.price / gain)}일이면 본전` : '';
    return [failed * 3 + 1, `${what} 때가 영업의 ${Math.round(share * 100)}%였어요. 상점의 "${it.name}"(${won(it.price)})가 도와요${pay}`];
  }

  /** AI 동료와 할 때(사람은 나 혼자) 내 자리 기준 효과 문구(121라운드 측정값이 있는 품목만) */
  private seatPay(it: ShopItem, lvl: number): string | null {
    if (this.mode !== 'ai' || lvl > 0) return null;
    const g = SHOP_GAIN_SEAT[this.view][it.id];
    if (!g) return null;
    return `${ROLE_NAME[this.view]}를 맡으면 하루 +${Math.round(g / 1000) / 10}만 원쯤`;
  }

  /** 혼자 하기 상점 카드의 효과 문구(118라운드 혼자 하기 측정값) */
  private soloPay(it: ShopItem, lvl: number): string {
    const g0 = SHOP_GAIN_SOLO[it.id] ?? 0;
    if (it.kind === 'menu' && (Array.isArray(g0) ? g0[0] : g0) < 1000) return '혼자 하기: 손님이 조금 늘어요 · 수익 효과는 작아요';
    const g = SHOP_GAIN_SOLO[it.id] ?? 0;
    const gain = Array.isArray(g) ? (g[lvl] ?? 0) : g;
    if (gain < 1000) return '혼자 하기에선 효과가 거의 없어요 (같이 할 때 좋아요)';
    return `혼자 하기: 하루 +${String(Math.round(gain / 1000) / 10)}만 원쯤`;
  }

  /** 영수증 하단: 오늘 돈이 샌 곳 한 줄 + 내일 팁 한 줄 */
  /** 할 말이 없을 때의 내일 팁: 상점 추천 품목을 이름과 본전 날짜로 알려 줍니다. */
  private shopTip(good: boolean): string {
    const s = this.t.state();
    const rec = s.phase === 'settlement' ? recommendShop(s, DAYS.length, undefined, shopGains(this.solo, this.view)) : null;
    const it = rec && shopItem(rec.id);
    if (it && rec) return `${good ? '좋았어요! ' : ''}상점의 "${it.name}"부터 사 보세요 · ${rec.days <= 1 ? '하루면' : `${Math.ceil(rec.days)}일이면`} 본전`;
    return good ? '좋았어요! 돈이 모이면 상점에서 장비를 늘려 보세요' : '상점의 "추천" 장비가 내일을 편하게 해 줘요';
  }

  private causeLine(r: Settlement): string {
    const st = r.stats;
    const leaks: [number, string][] = [];
    if (st.lostFailed) leaks.push([st.lostFailed, `실패 주문 ${st.ordersFailed}개 −${won(st.lostFailed)}`]);
    if (st.lostLeft) leaks.push([st.lostLeft, `줄에서 떠난 손님 ${st.customersLeft}명 −${won(st.lostLeft)}`]);
    if (r.fixedCost > r.revenue + r.tips) leaks.push([r.fixedCost - r.revenue - r.tips, `매출이 고정비(${won(r.fixedCost)})보다 적었어요`]);
    leaks.sort((a, b) => b[0] - a[0]);
    const total = st.ordersDone;
    const tips: [number, string][] = [
      [st.customersLeft * 3, '줄이 길어지면 손님이 떠나요. 카운터에서 주문부터 먼저 받아 두세요'],
      [st.ordersFailed * 3, '늦어지는 주문은 화면 맨 위부터, 무전기로 동료에게 급하다고 알려요'],
      [total ? (st.zones.red / total) * 8 : 0, '늦은 주문이 많았어요. 준비 시간에 번·패티·감자를 미리 해 두세요'],
      [st.itemErrors * 1.5, '빠진 것·잘못 담긴 것이 있었어요. 전달 전에 영수증을 한 번 더 봐요'],
      [(st.wasted - (st.expired ?? 0) - (st.burntWaste ?? 0)) * 0.6, '버린 음식이 많았어요. 주문 화면을 보고 필요한 만큼만 만들어요'],
      [(st.burnt ?? 0) * 2, `바스켓이 ${st.burnt ?? 0}번 탔어요. "삐삐" 소리가 나면 10초 안에 건져요${this.view === 'fry' ? '' : ' (프라이 자리)'}`],
      [
        (st.expired ?? 0) * 0.6,
        `보관 시간이 지나 버린 패티가 ${st.expired ?? 0}장이에요. ${this.view === 'fry' ? '보드가 기다리는 만큼만 구워요' : this.view === 'board' ? '보관함의 오래된(빨간) 패티부터 써요' : '패티는 주문만큼만 굽고, 오래된 것부터 써요'}`,
      ],
    ];
    const jt = this.jamTip(st.ordersFailed);
    if (jt) tips.push(jt);
    tips.sort((a, b) => b[0] - a[0]);
    const tip = total === 0 && st.ordersFailed > 0 ? `주문이 하나도 나가지 못했어요. 손가락 안내를 따라 ${this.solo ? '무전기 탭을 오가며' : `내 자리(${ROLE_NAME[this.view]}) 음식부터`} 만들어 보세요` : tips[0][0] >= 3 ? tips[0][1] : this.shopTip(r.net >= 0);
    return `<div class="rc-cause">${leaks.length ? `<div><b>돈이 샌 곳</b> ${leaks.slice(0, 2).map((l) => l[1]).join(' · ')}</div>` : ''}<div><b>내일 팁</b> ${tip}</div></div>`;
  }

  private idleLine(): string {
    const last = this.playLog[this.playLog.length - 1] as { idleMaxSec?: number; idleOver20?: number } | undefined;
    if (!last || last.idleMaxSec === undefined) return '';
    return `<div class="rc-idle">가장 길게 손 놓은 시간 ${last.idleMaxSec}초 · 20초 넘게 쉰 구간 ${last.idleOver20}번</div>`;
  }

  /** 온라인 준비 버튼: 누가 기다리는지 함께 */
  /** 온라인 준비 시간: 모두 누르면 바로 오픈(누른 사람 수 표시) */
  private prepReadyLabel(s: SharedState): string {
    const humans = s.players.filter((p) => !p.bot);
    const me = humans.find((p) => p.id === this.t.playerId);
    const n = humans.filter((p) => p.ready).length;
    return me?.ready ? `다른 사람 기다리는 중 (${n}/${humans.length})` : `바로 오픈 (${n}/${humans.length})`;
  }

  private readyLabel(s: SharedState, label: string): string {
    const humans = s.players.filter((p) => !p.bot);
    const me = humans.find((p) => p.id === this.t.playerId);
    const n = humans.filter((p) => p.ready).length;
    return me?.ready ? `준비 취소 (${n}/${humans.length})` : `${label} (${n}/${humans.length} 준비)`;
  }

  /** 온라인 로비: 방 만들기/참가 → 방 코드, 사람들, 포지션, 준비 */
  private onlineLobby(s: SharedState): string {
    const ws = this.t.online;
    const msg = this.netMsg ? `<div class="net-msg">${esc(this.netMsg)}</div>` : '';
    if (!ws || !ws.ready || !this.roomCode) {
      return `<div class="sub">방을 만들고 초대 링크를 보내거나, 친구의 방 코드로 들어가요 · 내 이름 <b>${esc(this.name)}</b></div>
        <div class="room-row"><button class="arcade yellow big" data-act="room:new">방 만들기</button>
          <span class="room-join"><input name="room" maxlength="4" placeholder="ABCD" value="${esc(this.codeInput)}" autocomplete="off" spellcheck="false"><button class="arcade grey big" data-act="room:join">참가</button></span></div>${msg}`;
    }
    const humans = s.players.filter((p) => !p.bot);
    const seat = (r: Role) => {
      const p = humans.find((x) => x.role === r);
      const mine = p?.id === ws.playerId;
      const who = !p ? '<span class="who ai">AI 동료</span>' : `<span class="who">${esc(p.name)}${mine ? ' (나)' : ''}${p.ready ? ' <i class="rdy">준비</i>' : ''}</span>`;
      return `<button class="pick ${mine ? 'on' : ''} ${p && !mine ? 'taken' : ''}" data-act="pick:${r}">${pickArt(r)}<b>${ROLE_NAME[r]}</b><span>${PICK_DESC[r]}</span>${who}</button>`;
    };
    return `<div class="room-head">방 코드 <b class="code">${esc(this.roomCode)}</b> <button class="arcade yellow small" data-act="room:copy">초대 링크 복사</button> <button class="arcade yellow small" data-act="room:leave">나가기</button></div>
      <div class="sub">빈 자리는 AI 동료가 맡아요 · 모두 준비하면 시작해요</div>
      <div class="picks">${(['board', 'fry', 'counter'] as Role[]).map(seat).join('')}</div>
      <button class="arcade red huge" data-act="ready">${this.readyLabel(s, '준비')}</button>${msg}`;
  }

  /** 정산 뒤 상점: 장비와 메뉴. 산 것은 다음 날부터 적용됩니다. */
  private shopHtml(s: SharedState): string {
    const items = shopItems();
    // 추천: 지금 살 수 있는 것 중 가장 빨리 본전을 뽑는 품목 하나(1일 차 뒤 보관함은 이유를 따로 알려 줌)
    const best = recommendShop(s, DAYS.length, items, shopGains(this.solo, this.view));
    const card = (it: ShopItem) => {
      const owned = it.kind === 'menu' ? s.owned.menus.includes(it.id) : (s.owned.upgrades[it.id] ?? 0) >= it.max;
      const lvl = it.kind === 'upgrade' && it.max > 1 ? ` (${s.owned.upgrades[it.id] ?? 0}/${it.max})` : '';
      const recText = best?.id !== it.id ? '' : it.id === 'phuSlot' && s.day === 1 ? '내일 새우 패티가 추가돼 칸이 모자라요' : best.days <= 1 ? '하루면 본전' : `${Math.ceil(best.days)}일이면 본전`;
      const rec = !!recText;
      const teamPay = it.kind === 'upgrade' && (s.owned.upgrades[it.id] ?? 0) > 0 ? (SHOP_PAY_NEXT[it.id] ?? SHOP_PAY[it.id]) : SHOP_PAY[it.id];
      const pay = this.solo ? this.soloPay(it, s.owned.upgrades[it.id] ?? 0) : (this.seatPay(it, s.owned.upgrades[it.id] ?? 0) ?? teamPay);
      return `<div class="shop-item ${owned ? 'owned' : ''} ${rec ? 'rec' : ''}">${rec ? `<span class="si-rec">추천 · ${recText}</span>` : ''}<div class="si-name">${esc(it.name)}${lvl}</div><div class="si-desc">${esc(SHOP_DESC[it.id] ?? '새 메뉴 · 손님 +4%')}</div>${!owned && pay ? `<div class="si-pay">${esc(pay)}</div>` : ''}
        ${owned ? '<span class="si-owned">보유</span>' : `<button class="arcade ${s.money >= it.price ? 'yellow' : 'grey'} small" data-act="buy:${it.id}">${won(it.price)}</button>`}</div>`;
    };
    return `<div class="shop-board"><div class="sb-head"><b>상점</b><span>자금 <b>${won(s.money)}</b></span></div>
      <div class="sb-sec">장비</div><div class="sb-grid">${items.filter((i) => i.kind === 'upgrade').map(card).join('')}</div>
      <div class="sb-sec">메뉴</div><div class="sb-grid">${items.filter((i) => i.kind === 'menu').map(card).join('')}</div>
      <div class="sb-msg">${esc(this.shopMsg)}</div></div>`;
  }

  /** 오늘 준비 카드에 띄운 손맛 팁(오픈하면 본 것으로 기록) */
  private dayTip: { day: number; role: Role; key: string; text: string; shown: boolean } | null = null;
  private skillTip(day: number): { text: string } | null {
    if (this.dayTip && this.dayTip.day === day && this.dayTip.role === this.view) {
      this.dayTip.shown = true;
      return this.dayTip;
    }
    const seen = this.tipsSeen();
    // 상점에서 사야 생기는 조작의 팁은 산 뒤에만
    const needs: Record<string, string> = { shake: 'dessert:shake', syrup: 'dessert:sundae' };
    const st = this.t.state();
    const selling = sellingMenus(st.day, st.owned.menus);
    const next = SKILL_TIPS[this.view].find(([id]) => !seen.includes(`${this.view}:${id}`) && (!needs[id] || selling.has(needs[id])));
    this.dayTip = next ? { day, role: this.view, key: `${this.view}:${next[0]}`, text: next[1], shown: true } : null;
    return this.dayTip;
  }
  /** 이 포지션을 처음 맡는 날(코치가 켜져 있을 때만): 준비 카드에 한눈에 보기 */
  private firstTime(): boolean {
    return this.coachOn && !this.solo && !this.tipsSeen().includes(`intro:${this.view}`);
  }
  private tipsSeen(): string[] {
    try {
      return JSON.parse(localStorage.getItem('bt.tips') ?? '[]') as string[];
    } catch {
      return [];
    }
  }
  private markTipSeen(key: string): void {
    try {
      const seen = this.tipsSeen();
      if (!seen.includes(key)) localStorage.setItem('bt.tips', JSON.stringify([...seen, key]));
    } catch {
      /* 무시 */
    }
    this.dayTip = null;
  }
  private lastCount = 0;
  private prepAt = -1e9;
  private closeAt = -1e9;
  private lastCallDay = 0;
  private lastCallAt = -1e9;
  private openAt = -1e9;
  private rcKey = '';
  private rcAt = 0;
  private rcStamped = false;

  /** 영수증 연출: 금액이 0에서 올라가고, 끝나면 도장 소리 */
  private runReceiptFx(): void {
    const rc = this.els.overlay.querySelector<HTMLElement>('.receipt.anim');
    if (!rc) return;
    rc.querySelectorAll<HTMLElement>('.cnt:not([data-run])').forEach((el) => {
      el.dataset.run = '1';
      const to = Number(el.dataset.to);
      const sign = el.dataset.sign === '1';
      const t0 = performance.now();
      const dur = 900;
      const step = (t: number) => {
        if (!el.isConnected) return;
        const k = Math.min(1, (t - t0) / dur);
        const v = Math.round(to * (1 - (1 - k) ** 3));
        el.textContent = `${sign && v >= 0 ? '+' : ''}${won(v)}`;
        if (k < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
    if (!this.rcStamped && performance.now() - this.rcAt > RC_STAMP_MS) {
      this.rcStamped = true;
      play('stamp');
    }
  }

  private renderOverlay(s: SharedState): void {
    let html = '';
    const online = this.mode === 'online';
    if (s.phase === 'lobby') {
      const modeBtn = (m: Mode, label: string, off = false) => `<button class="mode ${this.mode === m ? 'on' : ''} ${off ? 'off' : ''}" data-act="mode:${m}">${label}</button>`;
      const onlineLabel = this.server ? '친구와 온라인' : this.serverChecked ? '온라인 (서버 배포 후)' : '온라인 확인 중…';
      html = `<div class="title-screen">
        <div class="sunburst"></div>${online ? '' : this.newsHtml()}
        <div class="title-burger">${burger(['bun_bottom', 'patty_big', 'cheese', 'bacon', 'tomato', 'lettuce', 'bun_top'])}</div>
        <div class="title-text">
          <div class="logo">버거<br>타운<span class="open-sign">OPEN</span></div>
          <div class="modes">${modeBtn('ai', 'AI 동료와 셋이서')}${modeBtn('solo', '혼자 세 포지션 (간소)')}${modeBtn('online', onlineLabel, !this.server)}
            ${this.mode === 'ai' ? `<span class="skill">동료 <button class="${this.local.bots.workers.board.skill === 'rookie' ? 'on' : ''}" data-act="skill:rookie">신입</button><button class="${this.local.bots.workers.board.skill === 'pro' ? 'on' : ''}" data-act="skill:pro">숙련</button></span>` : ''}</div>
          ${online ? this.onlineLobby(s) : `<div class="sub">${this.solo ? '시작할 포지션을 고르세요 · 무전기 탭으로 오가요' : '내 포지션을 고르세요 · 나머지는 AI 동료가 맡아요'}</div>
          <div class="picks">${(['board', 'fry', 'counter'] as Role[])
            .map((r) => `<button class="pick ${this.view === r ? 'on' : ''}" data-act="pick:${r}">${pickArt(r)}<b>${ROLE_NAME[r]}</b><span>${PICK_DESC[r]}</span></button>`)
            .join('')}</div>
          <div class="start-row"><button class="arcade red huge" data-act="ready">${this.readSave() ? '새로 시작' : '영업 시작'}</button>${(() => {
            const sv = this.readSave();
            return sv ? `<button class="arcade yellow big continue" data-act="continue">이어하기 · ${sv.save.day + 1}일 차부터<small>${sv.mode === 'solo' ? '혼자' : 'AI 동료와'} · ${ROLE_NAME[sv.role]} · 자금 ${won(sv.save.money)}</small></button>` : '';
          })()}</div>`}
          ${this.best.day > 0 ? `<div class="best-line">최고 기록 · ${this.best.day}일 차까지${this.best.net > 0 ? ` · 하루 최고 순이익 ${won(this.best.net)}` : ''}</div>` : ''}
          <div class="howto">${HOWTO[this.view].map((h, i) => `<div>${i + 1}. ${h}</div>`).join('')}</div>
        </div></div>`;
    } else if (s.phase === 'settlement' || s.phase === 'gameover' || s.phase === 'clear') {
      const r = s.lastSettlement!;
      const st = r.stats;
      const total = st.ordersDone;
      const pct = (n: number) => (total ? Math.round((n / total) * 100) : 0);
      const title = s.phase === 'gameover' ? (s.endless ? `무한 영업 종료 — ${r.day}일 차에서 문을 닫았어요` : '게임 오버 — 자금이 바닥났어요') : s.phase === 'clear' ? `${DAYS.length}일 캠페인 통과!` : `${r.day}일 차 정산`;
      const btn = s.phase === 'settlement' ? `${r.day + 1}일 차 시작` : '1일 차부터 다시';
      // 영수증이 처음 뜬 2.5초 동안만 연출(숫자 올라가기·도장·별) — 그 뒤엔 정적인 최종 값
      const rk = `${r.day}:${s.phase}:${r.net}`;
      if (this.rcKey !== rk) {
        this.rcKey = rk;
        this.rcAt = performance.now();
        this.rcStamped = false;
      }
      const anim = performance.now() - this.rcAt < RC_ANIM_MS && !reducedMotion();
      const stars = (v: number) => `<span class="rc-stars" style="--a:${(r.ratingBefore / 5) * 100}%;--b:${(v / 5) * 100}%"><i></i></span>`;
      const dR = r.ratingAfter - r.ratingBefore;
      html = `<div class="card settle receipt${anim ? ' anim' : ''}">
        <div class="rc-shop">BURGER TOWN</div>
        <h1>${title}</h1>
        <div class="cols">
          <table>
            <tr><th>주문</th><td>성공 ${st.ordersDone} / 실패 ${st.ordersFailed} / 줄 이탈 ${st.customersLeft}</td></tr>
            <tr><th>평균 SOS</th><td>${total ? Math.round(st.sosTotal / total) : 0}초</td></tr>
            <tr><th>빠름 / 보통 / 늦음</th><td>${pct(st.zones.green)}% / ${pct(st.zones.yellow)}% / ${pct(st.zones.red)}%</td></tr>
            <tr><th>정확도 오류</th><td>${st.itemErrors}개</td></tr>
            <tr><th>폐기</th><td>${st.wasted}개</td></tr>
            <tr><th>평점</th><td>${stars(r.ratingAfter)} ${r.ratingAfter.toFixed(2)} <small class="${dR >= 0 ? 'up' : 'down'}">${dR >= 0 ? '▲' : '▼'}${Math.abs(dR).toFixed(2)}</small></td></tr>
          </table>
          <table>
            <tr><th>매출</th><td><span class="cnt" data-to="${r.revenue}">${won(r.revenue)}</span></td></tr>
            <tr><th>팁</th><td><span class="cnt" data-to="${r.tips}">${won(r.tips)}</span></td></tr>
            <tr><th>신선 보너스</th><td>${won(r.freshBonus)}</td></tr>
            <tr><th>재료비</th><td>−${won(r.ingredientCost)}</td></tr>
            <tr><th>고정비</th><td>−${won(r.fixedCost)}</td></tr>
            <tr class="sum ${r.net >= 0 ? 'ok' : 'bad'}"><th>순이익</th><td><span class="cnt" data-to="${r.net}" data-sign="1">${r.net >= 0 ? '+' : ''}${won(r.net)}</span></td></tr>
            <tr><th>자금</th><td>${won(r.moneyBefore)} → <b>${won(r.moneyAfter)}</b></td></tr>
          </table>
        </div>
        <div class="rc-mid">${this.causeLine(r)}<div class="rc-stamp ${r.net >= 0 ? 'ok' : 'bad'}">${r.net >= 0 ? '흑자' : '적자'}</div></div>
        ${this.newBest ? `<div class="rc-best">★ ${esc(this.newBest)}</div>` : ''}
        <div class="rc-btns">${s.phase === 'clear' ? '<button class="arcade yellow big" data-act="endless" title="장비를 사고 6일 차부터 계속. 하루마다 손님 +5%">무한 영업 이어하기</button>' : ''}<button class="arcade red big" data-act="ready">${online ? this.readyLabel(s, btn) : btn}</button>
          <button class="arcade yellow small" data-act="log" title="플레이테스트 수치(JSON)">기록 내려받기 (${this.playLog.length}일)</button></div>
        ${this.highlightLine(r)}${this.idleLine()}</div>`;
      if (s.phase === 'settlement') html = `<div class="settle-wrap">${html}${this.shopHtml(s)}</div>`;
    } else if (this.userPaused && this.canPause()) {
      html = `<div class="card pause-card">
        <div class="pause-clock">⏸</div>
        <h1>잠깐 쉬는 중</h1>
        <div class="sub">${s.day}일 차 · 시계와 손님, 토스터·프라이어·보관 시간이 모두 멈춰 있어요</div>
        <button class="arcade red big" data-act="resume">계속하기</button>
      </div>`;
    } else if (s.phase === 'prep') {
      const ev = eventDef(s.event);
      const dt = dayDef(s.day).title;
      const left = Math.ceil(s.prepEndsAt - s.time);
      // 준비 시간: 칠판 카드가 내려오고, 마지막 3초는 큰 숫자 + 띵
      html = `<div class="prep-card${performance.now() - this.prepAt < 600 ? ' enter' : ''}">
          <div class="pc-day"><b>${s.day}일 차</b>${dt ? `<span>${esc(dt)}</span>` : ''}</div>
          ${ev ? `<div class="pc-ev"><span class="ev-tag">오늘: ${esc(ev.name)}</span>${esc(ev.desc)}${s.featured ? `<b class="pc-feat">★ 오늘의 버거: ${esc(MENU.burgers.find((b) => b.id === s.featured)?.name ?? '')}</b>` : ''}</div>` : this.firstTime() ? '' : `<div class="pc-ev dim">${PREP_HINT[this.view]}</div>`}
          ${this.firstTime() ? `<div class="pc-first"><div class="pf-goal">처음이에요? ${esc(FIRST_DAY[this.view].goal)}</div><ol>${FIRST_DAY[this.view].steps.map((x) => `<li>${esc(x)}</li>`).join('')}</ol><div class="pf-foot">모르면 노란 말풍선이 다음 할 일을 짚어 줘요</div></div>` : ''}
          ${(() => {
            const tip = this.coachOn && !this.firstTime() ? this.skillTip(s.day) : null;
            return tip ? `<div class="pc-tip"><span class="tip-hand" aria-hidden="true">👆</span><b>손맛 팁</b> ${esc(tip.text)}</div>` : '';
          })()}
          ${(() => {
            const g = dailyGoal(s.day, s.dayStats, s.mode);
            return g ? `<div class="pc-goal"><b>오늘의 목표</b> ${esc(g.text)}</div>` : '';
          })()}
          <div class="pc-foot">오픈까지 <b>${left}</b>초 <button class="arcade yellow" data-act="ready">${online ? this.prepReadyLabel(s) : '바로 오픈'}</button></div>
        </div>${left <= 3 && left > 0 ? `<div class="count-big" aria-hidden="true">${left}</div>` : ''}`;
      if (left <= 3 && left > 0 && this.lastCount !== left) play('ding');
      this.lastCount = left;
    } else if (s.phase === 'open' && performance.now() - this.openAt < OPEN_FX_MS && !reducedMotion()) {
      // 오픈 순간: 셔터가 올라가고 OPEN 간판이 뒤집힘(1.4초, 클릭은 통과)
      html = `<div class="open-fx"><div class="shutter"></div><div class="open-flip">OPEN!</div></div>`;
    } else if (online && this.t.online?.status === 'closed' && this.roomCode) {
      html = `<div class="banner small-banner">연결이 끊겼어요 · 다시 연결하는 중… (그동안 AI가 대신 일해요)</div>`;
    } else if (s.phase === 'closing') {
      const left = Object.values(s.orders).filter((o) => o.state === 'open').length + s.line.length;
      html = `<div class="closed-sign${performance.now() - this.closeAt < 900 ? ' enter' : ''}"><b>CLOSED</b><small>${left ? `남은 주문 ${left}개 마무리` : '마무리 중'}</small></div>`;
    } else if (s.phase === 'open' && this.lastCallDay === s.day && performance.now() - this.lastCallAt < LAST_CALL_TAG_MS) {
      html = `<div class="last-call-tag">🔔 라스트 오더 · 곧 마감이에요</div>`;
    }
    setHtml(this.els.overlay, html);
    this.runReceiptFx();
    const menu = s.phase === 'lobby' || s.phase === 'settlement' || s.phase === 'gameover' || s.phase === 'clear' || (this.userPaused && this.canPause());
    this.els.overlay.classList.toggle('active', menu);
    this.els.overlay.parentElement!.classList.toggle('menu', menu);
  }
}

