import type { SeatId } from '@platform/game-sdk';

/** 輪轉方向：`cw` 為順時針（+1）、`ccw` 為逆時針（-1） */
export type TurnDirection = 'cw' | 'ccw';

/**
 * 計算下一位活躍行動座位（自動略過非活躍或已出完牌之座位）。
 * 若 `seatCount <= 0` 或場上無任何活躍座位則拋出錯誤。
 */
export function nextSeat(
  seat: SeatId,
  seatCount: number,
  direction: TurnDirection = 'cw',
  isActive?: (candidate: SeatId) => boolean,
): SeatId {
  if (!Number.isInteger(seatCount) || seatCount <= 0) {
    throw new Error(`nextSeat: seatCount must be a positive integer, got ${seatCount}`);
  }
  const step = direction === 'cw' ? 1 : -1;
  for (let offset = 1; offset <= seatCount; offset++) {
    const candidate = (((seat + offset * step) % seatCount) + seatCount) % seatCount;
    if (!isActive || isActive(candidate)) {
      return candidate;
    }
  }
  throw new Error('nextSeat: no active seat available');
}

export interface SeatOrderOptions {
  direction?: TurnDirection;
  /** 是否將 `startSeat` 包含在回傳清單首位（預設 true） */
  includeStart?: boolean;
  isActive?: (candidate: SeatId) => boolean;
}

/** 回傳自 `startSeat` 起算之順位清單 */
export function seatOrderFrom(
  startSeat: SeatId,
  seatCount: number,
  options?: SeatOrderOptions,
): SeatId[] {
  if (!Number.isInteger(seatCount) || seatCount <= 0) {
    throw new Error(`seatOrderFrom: seatCount must be a positive integer, got ${seatCount}`);
  }
  const direction = options?.direction ?? 'cw';
  const includeStart = options?.includeStart ?? true;
  const isActive = options?.isActive;
  const step = direction === 'cw' ? 1 : -1;
  const out: SeatId[] = [];
  const startOffset = includeStart ? 0 : 1;
  for (let offset = startOffset; offset < seatCount; offset++) {
    const candidate = (((startSeat + offset * step) % seatCount) + seatCount) % seatCount;
    if (!isActive || isActive(candidate)) {
      out.push(candidate);
    }
  }
  return out;
}

/** 計算由 `fromSeat` 依指定方向走到 `toSeat` 的步數（`0..seatCount-1`） */
export function seatDistance(
  fromSeat: SeatId,
  toSeat: SeatId,
  seatCount: number,
  direction: TurnDirection = 'cw',
): number {
  if (!Number.isInteger(seatCount) || seatCount <= 0) {
    throw new Error(`seatDistance: seatCount must be a positive integer, got ${seatCount}`);
  }
  const raw = direction === 'cw' ? toSeat - fromSeat : fromSeat - toSeat;
  return ((raw % seatCount) + seatCount) % seatCount;
}

/** 莊家輪轉至下一位活躍座位 */
export function nextDealer(
  dealer: SeatId,
  seatCount: number,
  direction: TurnDirection = 'cw',
  isActive?: (candidate: SeatId) => boolean,
): SeatId {
  return nextSeat(dealer, seatCount, direction, isActive);
}
