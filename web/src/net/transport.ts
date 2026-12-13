import type { Op, Reply } from '../shared/ops';
import type { SharedState } from '../shared/types';
import type { HostEvent } from '../shared/host';

/**
 * 작업대 코드는 이 인터페이스만 압니다. 구현이 LocalTransport(브라우저 안 호스트)인지
 * WsTransport(M4, 서버)인지 모릅니다.
 */
export interface Transport {
  readonly playerId: string;
  /** 가장 최근 공유 상태(읽기 전용으로 다룰 것) */
  state(): SharedState;
  send(op: Op): Promise<Reply>;
  onEvent(fn: (e: HostEvent) => void): void;
}
