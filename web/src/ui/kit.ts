import { el } from './dom';

/**
 * 작업대 화면들이 함께 쓰는 손맛 도구: 장갑 낀 손, 손에 든 물건, 튀는 글자, 부스러기, 화면 흔들림.
 * 손과 들고 있는 물건은 무대에 하나씩만 있습니다.
 */
export class Kit {
  readonly hand: HTMLElement;
  readonly ghost: HTMLElement;
  private handTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(readonly stage: HTMLElement) {
    this.ghost = el('div', 'carry hidden', stage);
    this.hand = el('div', 'hand idle', stage);
    this.hand.innerHTML = '<div class="glove"><i class="f1"></i><i class="f2"></i><i class="f3"></i><i class="f4"></i><i class="thumb"></i><i class="cuff"></i></div>';
  }

  toStage(x: number, y: number): { x: number; y: number; scale: number } {
    const r = this.stage.getBoundingClientRect();
    const scale = r.width / 1280;
    return { x: (x - r.left) / scale, y: (y - r.top) / scale, scale };
  }

  /** 손이 누른 물건으로 뻗었다가 돌아옵니다. */
  reach(target: HTMLElement): void {
    const r = target.getBoundingClientRect();
    const p = this.toStage(r.left + r.width / 2, r.top + r.height / 2);
    this.hand.classList.remove('idle');
    this.hand.style.transform = `translate(${p.x - 60}px, ${p.y - 30}px) rotate(${(p.x - 640) / 40}deg)`;
    if (this.handTimer) clearTimeout(this.handTimer);
    this.handTimer = setTimeout(() => {
      this.hand.classList.add('idle');
      this.hand.style.transform = '';
    }, 380);
  }

  hold(html: string, cls: string): void {
    this.ghost.innerHTML = html;
    this.ghost.className = `carry ${cls}`;
  }

  follow(cx: number, cy: number): void {
    const p = this.toStage(cx, cy);
    this.ghost.style.transform = `translate(${p.x}px, ${p.y}px)`;
    if (this.handTimer) clearTimeout(this.handTimer);
    this.hand.classList.remove('idle');
    this.hand.classList.add('holding');
    this.hand.style.transform = `translate(${p.x - 52}px, ${p.y + 6}px) rotate(${(p.x - 640) / 60}deg)`;
  }

  release(): void {
    this.ghost.className = 'carry hidden';
    this.hand.classList.remove('holding');
    this.hand.classList.add('idle');
    this.hand.style.transform = '';
  }

  pop(text: string, cx: number, cy: number, cls = '', stageCoords = false): void {
    const p = stageCoords ? { x: cx, y: cy } : this.toStage(cx, cy);
    const d = el('div', `pop ${cls}`, this.stage);
    d.textContent = text;
    // 화면 가장자리에서 글자가 잘리지 않게 안쪽으로 당깁니다.
    d.style.left = `${Math.min(1280 - 150, Math.max(150, p.x))}px`;
    d.style.top = `${p.y}px`;
    setTimeout(() => d.remove(), 1100);
  }

  land(cx: number, cy: number, color: string, n = 7): void {
    const p = this.toStage(cx, cy);
    for (let k = 0; k < n; k++) {
      const d = el('i', 'crumb', this.stage);
      d.style.left = `${p.x}px`;
      d.style.top = `${p.y}px`;
      d.style.background = color;
      d.style.setProperty('--vx', `${(Math.random() - 0.5) * 120}px`);
      d.style.setProperty('--vy', `${-30 - Math.random() * 50}px`);
      setTimeout(() => d.remove(), 600);
    }
  }

  shake(): void {
    this.stage.classList.remove('shake');
    void this.stage.offsetWidth;
    this.stage.classList.add('shake');
  }

  /** 화면 좌표 아래에서 data-* 속성을 가진 가장 가까운 요소의 값 */
  attrAt(cx: number, cy: number, attr: string, within?: HTMLElement): string | null {
    for (const e of document.elementsFromPoint(cx, cy)) {
      const d = (e as HTMLElement).closest?.(`[data-${attr}]`) as HTMLElement | null;
      if (d && (!within || within.contains(d))) return d.dataset[attr] ?? null;
    }
    return null;
  }
}

/** 손으로 흔드는 동작 감지: 위아래(또는 좌우) 방향이 바뀐 횟수를 셉니다. */
export class Wiggle {
  private last: number | null = null;
  private dir = 0;
  private acc = 0;
  flips = 0;

  constructor(private axis: 'x' | 'y' = 'y', private min = 14) {}

  feed(x: number, y: number): number {
    const v = this.axis === 'y' ? y : x;
    if (this.last === null) {
      this.last = v;
      return this.flips;
    }
    const d = v - this.last;
    this.last = v;
    this.acc += d;
    if (Math.abs(this.acc) >= this.min) {
      const nd = Math.sign(this.acc);
      if (this.dir !== 0 && nd !== this.dir) this.flips++;
      this.dir = nd;
      this.acc = 0;
    }
    return this.flips;
  }
}
