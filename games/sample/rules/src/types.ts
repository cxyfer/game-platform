import type { SeatId } from '@platform/game-sdk';

/** 一張實體牌的 id：點數（1～6）接一個英文字母（同點數的第幾張），例如 `3c` */
export type Card = string;

export const VALUES = [1, 2, 3, 4, 5, 6] as const;
export const COPIES = 6;
export const HAND_SIZE = 4;
/** 一個回合最多出牌次數；用完自動結束回合 */
export const MAX_PLAYS = 2;

export const valueOf = (card: Card): number => Number(card[0]);

export type RulesetKind = 'solo' | 'teams';

/** 回應窗口：出牌之後，所有座位（含出牌者）都可以略過，或用同點數的手牌擋下 */
export interface ResponseWindow {
  /** 窗口流水號；同一個窗口的所有待決行動共用同一個 windowId */
  id: number;
  actor: SeatId;
  card: Card;
  /** 還沒回應的座位 */
  waiting: SeatId[];
  blocks: Array<{ seat: SeatId; card: Card }>;
}

export interface SampleState {
  kind: RulesetKind;
  n: number;
  /** 開局時的座位快照（SDK-INV-02：重播要用同一份）；只記錄，不影響玩法 */
  /** 各座位開局快照裡的「性別」欄位值；沒有設定為 null（用來證明快照進入了 setup） */
  genders: Array<string | null>;
  /** 隱藏：每個座位的手牌 */
  hands: Card[][];
  /** 隱藏：抽牌堆，從尾端抽 */
  deck: Card[];
  discard: Card[];
  scores: number[];
  turn: SeatId;
  /** 本回合已出幾張牌 */
  plays: number;
  window: ResponseWindow | null;
  windows: number;
  done: boolean;
}

export type SampleCmd =
  | { t: 'play'; card: Card }
  | { t: 'end' }
  | { t: 'pass' }
  | { t: 'block'; card: Card };

export interface SampleView {
  ruleset: RulesetKind;
  /** 觀看者的座位；觀戰與全知視角為 null */
  seat: SeatId | null;
  n: number;
  turn: SeatId;
  plays: number;
  deckCount: number;
  discard: Card[];
  scores: number[];
  handCounts: number[];
  /** 自己的手牌；觀戰者為空 */
  hand: Card[];
  /** 只有全知視角（賽後重播）才有 */
  hands: Card[][] | null;
  window: { id: number; actor: SeatId; card: Card; waiting: SeatId[] } | null;
  done: boolean;
}

export type SampleEvent =
  | { t: 'played'; seat: SeatId; card: Card }
  | { t: 'blocked'; seat: SeatId; actor: SeatId; card: Card }
  | { t: 'scored'; seat: SeatId; points: number }
  /** 抽到的牌只有本人看得到 */
  | { t: 'drew'; seat: SeatId; card: Card | null }
  | { t: 'turn'; seat: SeatId }
  | { t: 'ended' };
