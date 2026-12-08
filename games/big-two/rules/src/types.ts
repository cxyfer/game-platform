import type { CardId, ClimbingState } from '@platform/card-game-kit';
import type { SeatId } from '@platform/game-sdk';

export const RULES_VERSION = '1';
export const CLASSIC_RULESET_ID = 'big-two/classic@1';
export const SEAT_COUNT = 4;
export const HAND_SIZE = 13;
export const CLUB_THREE: CardId = 'C3';

export type SuitOrder = 'taiwan' | 'hk';

export interface BigTwoOptions {
  suitOrder: SuitOrder;
  mustStartClubThree: boolean;
}

export type ComboKind =
  | 'single'
  | 'pair'
  | 'straight'
  | 'flush'
  | 'fullHouse'
  | 'fourOfAKind'
  | 'straightFlush';

export interface BigTwoCombo {
  kind: ComboKind;
  cards: CardId[];
  /** 同牌型主比較值（點數序、順子強度或五張同花點數字典序編碼） */
  primaryValue: number;
  /** 同牌型次比較值（當局花色序下的關鍵牌花色值） */
  secondaryValue: number;
}

export interface BigTwoState {
  rulesetId: string;
  options: BigTwoOptions;
  /** 各座手牌（依大老二點數與當局花色由小至大排序） */
  hands: CardId[][];
  /** 已打出之公開牌張紀錄 */
  discard: CardId[];
  /** 攀升出牌狀態（領出座、最後出牌座、目前桌面牌型、過牌名單與目前輪到座位） */
  climbing: ClimbingState<BigTwoCombo>;
  /** 是否仍處於啟用「梅花 3 首出」的首張領出限制 */
  isOpeningPlay: boolean;
  /** 終局零和分數（進行中皆為 0） */
  scores: number[];
  /** 勝者座位（進行中為 null） */
  winnerSeat: SeatId | null;
  done: boolean;
}

export type BigTwoCmd =
  | { t: 'play'; cards: CardId[] }
  | { t: 'pass' };

export interface BigTwoView {
  rulesetId: string;
  options: BigTwoOptions;
  /** 觀看者座位；觀戰與全知視角為 null */
  seat: SeatId | null;
  /** 座位視角下自己的手牌；觀戰與全知視角為 null */
  hand: CardId[] | null;
  /** 僅全知視角（賽後重播）包含全部座位手牌 */
  hands: CardId[][] | null;
  handCounts: number[];
  discard: CardId[];
  turnSeat: SeatId;
  leadSeat: SeatId;
  lastPlaySeat: SeatId | null;
  currentCombo: BigTwoCombo | null;
  passedSeats: SeatId[];
  isOpeningPlay: boolean;
  scores: number[];
  winnerSeat: SeatId | null;
  done: boolean;
}

export type BigTwoEvent =
  | { t: 'played'; seat: SeatId; cards: CardId[]; comboKind: ComboKind }
  | { t: 'passed'; seat: SeatId }
  | { t: 'trickCleared'; leadSeat: SeatId }
  | { t: 'ended'; winner: SeatId; scores: number[]; cardsLeft: number[] };
