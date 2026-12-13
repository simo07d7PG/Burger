export type Role = 'board' | 'fry' | 'counter';
export type Channel = 'dine' | 'take' | 'deliv';
export type Phase = 'lobby' | 'prep' | 'open' | 'closing' | 'settlement' | 'shop' | 'gameover' | 'clear';

/** 품목 종류 문자열: 'burger:cheese' | 'burger:cheese|-pickle' | 'fries:M' | 'side:nugget' | 'drink:cola:M' | 'dessert:cone' | 'dessert:sundae:choco' */
export type ItemKind = string;

export interface OrderLine { kind: ItemKind; qty: number; unitPrice: number }

/** POS 입력과 손님 말풍선에 쓰는 단위 */
/** mod: 버거 변형 주문. '-pickle' = 피클 빼기, '+cheese' = 치즈 추가 */
export interface RequestEntry { menuId: string; set: 'none' | 'set' | 'large'; flavor?: string; mod?: string; qty: number }

/** 특별 손님 종류 */
export type SpecialKind = 'rush' | 'critic' | 'group' | 'kid' | 'regular' | 'influencer';

export interface Customer { id: number; channel: 'dine' | 'take'; request: RequestEntry[]; arrivedAt: number; /** 특별 손님 종류(없으면 보통) */ kind?: SpecialKind; /** 단골이 '늘 먹던 걸로' 주문함 */ usual?: boolean }

export interface OrderResult {
  revenue: number;
  refund: number;
  tip: number;
  freshBonus: number;
  ratingDelta: number;
  errors: ItemKind[];
  zone: SosZone;
  /** 완벽한 쟁반: 초록 구간·오류 없음·버거와 감자가 모두 갓 만든 것 */
  perfect?: boolean;
}

export interface Order {
  id: number;
  channel: Channel;
  lines: OrderLine[];
  price: number;
  createdAt: number;
  state: 'open' | 'done' | 'failed';
  kind?: SpecialKind;
  closedAt?: number;
  result?: OrderResult;
}

export interface Item { id: number; kind: ItemKind; fresh: boolean; defect: boolean }

export interface PhuSlot { type: string | null; patties: { enteredAt: number }[] }

export type SosZone = 'green' | 'yellow' | 'red' | 'over';

export interface DayStats {
  ordersDone: number;
  ordersFailed: number;
  customersLeft: number;
  sosTotal: number;
  zones: { green: number; yellow: number; red: number };
  itemErrors: number;
  wasted: number;
  revenue: number;
  tips: number;
  freshBonus: number;
  ingredientCost: number;
  ratingStart: number;
  /** 실패한 주문 금액 합 */
  lostFailed?: number;
  /** 줄에서 떠난 손님이 냈을 금액 합 */
  lostLeft?: number;
  /** 완벽한 쟁반 수 */
  perfects?: number;
  /** 무전기 부탁을 제때 들어준 횟수(사람이 들어준 것만) */
  teamwork?: number;
  /** 보관 시간이 지나 버린 패티 수(wasted에 포함) */
  expired?: number;
  /** 타 버린 바스켓 수(그 안의 양은 wasted에 포함) */
  burnt?: number;
  /** 탄 바스켓에서 버린 양(wasted에 포함) */
  burntWaste?: number;
}

export interface Player { id: string; name: string; role: Role | null; bot: boolean; ready: boolean }

export interface Ping { from: string; kind: string; at: number; need?: string[] }

export interface Driver { id: number; orderId: number; arrivedAt: number; announced?: boolean; penalized?: boolean }

export interface Settlement {
  day: number;
  revenue: number;
  tips: number;
  freshBonus: number;
  ingredientCost: number;
  fixedCost: number;
  net: number;
  moneyBefore: number;
  moneyAfter: number;
  ratingBefore: number;
  ratingAfter: number;
  stats: DayStats;
}

export interface SharedState {
  phase: Phase;
  day: number;
  /** 호스트 시각(초). 단계와 무관하게 계속 흐름 */
  time: number;
  /** 영업 경과 초 (0~900, 마감 중에는 900 이상) */
  clock: number;
  prepEndsAt: number;
  mode: 'stub' | 'solo' | 'ai' | 'online';
  /** 캠페인을 통과하고 무한 영업 중 */
  endless?: boolean;
  /** 단골 손님의 '늘 먹던 것'(첫 방문 때 정해지고 캠페인 내내 유지) */
  regular?: RequestEntry[];
  /** 신메뉴 시식 날의 오늘의 버거(menu id) */
  featured?: string | null;
  line: Customer[];
  nextCustomerId: number;
  nextCustomerAt: number;
  orders: Record<number, Order>;
  nextOrderId: number;
  phu: PhuSlot[];
  pass: Item[];
  /** 카운터가 쟁반·봉투에 이미 담은 품목(주문별). 주방의 부족 수량 계산에 씁니다. */
  bags: Record<number, ItemKind[]>;
  nextItemId: number;
  deliveryShelf: { orderId: number }[];
  drivers: Driver[];
  nextDriverId: number;
  deliveryPaused: boolean;
  /** 오늘의 이벤트 id(1일 차는 없음) */
  event: string | null;
  money: number;
  rating: number;
  owned: { menus: string[]; upgrades: Record<string, number> };
  dayStats: DayStats;
  lastSettlement: Settlement | null;
  players: Player[];
  pings: Ping[];
  /** 아직 안 들어준 무전기 부탁(종류별 마지막 것) */
  asks?: Record<string, Ping>;
  /** 다음 전달 주문에 얹을 팀워크 팁 */
  teamTip?: number;
  /** 프라이가 굽는 중인 패티의 가장 이른 완성 시각(종류별) */
  eta?: Record<string, number>;
  ack: Record<string, number>;
  rngState: number;
}
