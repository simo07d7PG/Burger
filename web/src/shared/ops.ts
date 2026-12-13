import type { Channel, Item, ItemKind, RequestEntry, Role } from './types';

/** 공유 요청. 요청 종류마다 보내는 포지션이 정해져 있어 충돌이 없습니다(8.5절). */
export type Op =
  | { type: 'order.submit'; customerId: number; entries: RequestEntry[]; channel: Exclude<Channel, 'deliv'> }
  | { type: 'pass.take'; itemId: number }
  | { type: 'pass.return'; item: Item }
  | { type: 'order.handover'; orderId: number; items: Item[] }
  | { type: 'driver.give'; driverId: number; orderId: number }
  | { type: 'delivery.pause'; on: boolean }
  | { type: 'phu.take'; pattyType: string }
  | { type: 'phu.return'; pattyType: string; enteredAt: number }
  | { type: 'phu.put'; pattyType: string; count: number }
  | { type: 'pass.put'; kind: ItemKind; fresh: boolean; defect: boolean }
  | { type: 'bag.set'; orderId: number; kinds: ItemKind[] }
  | { type: 'stock.use'; ingredientId: string; qty: number }
  | { type: 'stat.waste'; ingredientId: string; qty: number; burnt?: boolean }
  | { type: 'ping'; kind: string; /** 패티 부탁이면 기다리는 패티 종류 */ need?: string[] }
  /** 프라이가 굽는 중인 패티가 다 익는 가장 이른 시각(종류별, 게임 시각). 보드가 기다릴 때 보여 줘요. */
  | { type: 'eta'; eta: Record<string, number> }
  | { type: 'ready'; on: boolean }
  /** 캠페인 통과 화면에서 무한 영업으로 이어하기 */
  | { type: 'endless' }
  | { type: 'shop.buy'; id: string }
  | { type: 'role.select'; role: Role };

export interface Reply<T = unknown> { ok: boolean; data?: T; error?: string }
