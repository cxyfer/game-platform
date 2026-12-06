import type { SeatId } from '@platform/game-sdk';
import { nextSeat, type TurnDirection } from './turn';

/** 攀升出牌制（如大老二、鋤大弟）之桌面與輪次狀態 */
export interface ClimbingState<TCombo = unknown> {
  /** 本輪領出座位或自由領出權持有者 */
  leadSeat: SeatId;
  /** 最後打出桌面牌型的座位（自由領出時為 null） */
  lastPlaySeat: SeatId | null;
  /** 目前桌面待壓制牌型（自由領出時為 null） */
  currentCombo: TCombo | null;
  /** 本輪已過牌之座位清單 */
  passedSeats: SeatId[];
  /** 目前輪到行動的座位 */
  turnSeat: SeatId;
}

export interface ClimbingTurnOptions {
  direction?: TurnDirection;
  isActive?: (seat: SeatId) => boolean;
}

export function createClimbingState<TCombo = unknown>(leadSeat: SeatId): ClimbingState<TCombo> {
  return {
    leadSeat,
    lastPlaySeat: null,
    currentCombo: null,
    passedSeats: [],
    turnSeat: leadSeat,
  };
}

/** 目前是否為自由領出狀態（桌面無待壓制牌型） */
export function isFreeLead<TCombo>(state: ClimbingState<TCombo>): boolean {
  return state.currentCombo === null;
}

/** 記錄一次合法出牌並推進順位（清空過牌紀錄） */
export function recordClimbingPlay<TCombo>(
  state: ClimbingState<TCombo>,
  seat: SeatId,
  combo: TCombo,
  seatCount: number,
  options?: ClimbingTurnOptions,
): ClimbingState<TCombo> {
  const direction = options?.direction ?? 'cw';
  const isActive = options?.isActive;
  const activeCount = countActiveSeats(seatCount, isActive);
  const nextTurn =
    activeCount > 0 ? nextSeat(seat, seatCount, direction, isActive) : seat;

  return {
    leadSeat: seat,
    lastPlaySeat: seat,
    currentCombo: combo,
    passedSeats: [],
    turnSeat: nextTurn,
  };
}

/**
 * 記錄一次過牌：
 * 當所有其餘活躍座位皆已過牌時，自動清空桌面牌型與過牌紀錄，並歸還自由領出權給最後出牌者
 * （若最後出牌者本身已非活躍，則交由其下一位活躍座位自由領出）。
 */
export function recordClimbingPass<TCombo>(
  state: ClimbingState<TCombo>,
  seat: SeatId,
  seatCount: number,
  options?: ClimbingTurnOptions,
): { state: ClimbingState<TCombo>; trickCleared: boolean } {
  if (state.currentCombo === null || state.lastPlaySeat === null) {
    throw new Error('recordClimbingPass: cannot pass during a free lead');
  }
  const direction = options?.direction ?? 'cw';
  const isActive = options?.isActive;
  const passedSeats = state.passedSeats.includes(seat)
    ? [...state.passedSeats]
    : [...state.passedSeats, seat];
  const passedSet = new Set(passedSeats);

  // 檢查除 lastPlaySeat 以外是否所有活躍座位均已過牌
  let allOthersPassed = true;
  for (let s = 0; s < seatCount; s++) {
    if (s === state.lastPlaySeat) continue;
    if (isActive && !isActive(s)) continue;
    if (!passedSet.has(s)) {
      allOthersPassed = false;
      break;
    }
  }

  if (allOthersPassed) {
    const ownerActive = !isActive || isActive(state.lastPlaySeat);
    const nextLead = ownerActive
      ? state.lastPlaySeat
      : nextSeat(state.lastPlaySeat, seatCount, direction, isActive);
    return {
      trickCleared: true,
      state: {
        leadSeat: nextLead,
        lastPlaySeat: null,
        currentCombo: null,
        passedSeats: [],
        turnSeat: nextLead,
      },
    };
  }

  const nextTurn = nextSeat(seat, seatCount, direction, (cand) => {
    if (isActive && !isActive(cand)) return false;
    return cand !== state.lastPlaySeat;
  });

  return {
    trickCleared: false,
    state: {
      ...state,
      passedSeats,
      turnSeat: nextTurn,
    },
  };
}

function countActiveSeats(seatCount: number, isActive?: (seat: SeatId) => boolean): number {
  let count = 0;
  for (let s = 0; s < seatCount; s++) {
    if (!isActive || isActive(s)) count++;
  }
  return count;
}
