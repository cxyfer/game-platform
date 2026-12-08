import type { CardId, CardSuit, TrickPlay, TrickState } from '@platform/card-game-kit';
import type { SeatId } from '@platform/game-sdk';

export type BridgeTeam = 'ns' | 'ew';
export type TrumpSuit = CardSuit | 'NT';
export type ContractLevel = 'part' | 'game';
export type BridgePhase = 'contract' | 'play' | 'done';

export const TRUMP_SUITS: readonly TrumpSuit[] = ['S', 'H', 'D', 'C', 'NT'] as const;
export const CONTRACT_LEVELS: readonly ContractLevel[] = ['part', 'game'] as const;

export interface BridgeContract {
  trump: TrumpSuit;
  level: ContractLevel;
  targetTricks: number;
}

export interface CompletedTrick {
  trickNumber: number;
  plays: TrickPlay[];
  winner: SeatId;
  winnerTeam: BridgeTeam;
}

export interface BridgeScoreResult {
  made: boolean;
  targetTricks: number;
  declaringTricks: number;
  trickPts: number;
  bonus: number;
  penalty: number;
  teamScores: { ns: number; ew: number };
}

export interface MiniBridgeState {
  /** 各座位手牌（0..3），標準 52 張撲克實體 ID */
  hands: CardId[][];
  /** 各座位大牌點（A=4, K=3, Q=2, J=1） */
  hcp: [number, number, number, number];
  /** 兩隊大牌點總和 */
  teamHcp: { ns: number; ew: number };
  /** 莊家方（高 HCP 隊伍；同分由 NS 方 0&2 擔任） */
  declaringTeam: BridgeTeam;
  /** 莊家座位（隊內高 HCP；同分取較小座位編號） */
  declarer: SeatId;
  /** 明手座位（莊家搭檔） */
  dummy: SeatId;
  /** 目前階段 */
  phase: BridgePhase;
  /** 選定之合約；contract 階段為 null */
  contract: BridgeContract | null;
  /** 明手是否已公開（首攻落地後變為 true） */
  dummyRevealed: boolean;
  /** 目前輪到出牌或決定合約的座位 */
  turnSeat: SeatId;
  /** 進行中的墩序號（0..12） */
  trickNumber: number;
  /** 進行中的這一墩 */
  currentTrick: TrickState | null;
  /** 上一墩公開結果 */
  lastTrick: CompletedTrick | null;
  /** 各隊已贏墩數 */
  tricksWon: { ns: number; ew: number };
  /** 對局是否結束 */
  done: boolean;
}

export type MiniBridgeCmd =
  | { t: 'declare'; trump: TrumpSuit; level: ContractLevel }
  | { t: 'play'; card: CardId };

export interface MiniBridgeView {
  /** 觀看者座位；觀戰與全知視角為 null */
  seat: SeatId | null;
  hcp: [number, number, number, number];
  teamHcp: { ns: number; ew: number };
  declaringTeam: BridgeTeam;
  declarer: SeatId;
  dummy: SeatId;
  phase: BridgePhase;
  contract: BridgeContract | null;
  dummyRevealed: boolean;
  turnSeat: SeatId;
  /** 目前實際負責送出指令的座位（輪到明手時為莊家） */
  pendingSeat: SeatId | null;
  trickNumber: number;
  currentTrick: TrickState | null;
  lastTrick: CompletedTrick | null;
  tricksWon: { ns: number; ew: number };
  /** 己方手牌；觀戰與全知視角為 null */
  hand: CardId[] | null;
  /** 全知視角下的全部座位手牌；其餘為 null */
  hands: CardId[][] | null;
  handCounts: number[];
  /** 首攻後公開的明手手牌 */
  revealedHands: Record<SeatId, CardId[]>;
  done: boolean;
}

export type MiniBridgeEvent =
  | { t: 'declared'; seat: SeatId; trump: TrumpSuit; level: ContractLevel; targetTricks: number; openingLeader: SeatId }
  | { t: 'played'; seat: SeatId; actor: SeatId; card: CardId; trickNumber: number }
  | { t: 'dummy-revealed'; dummy: SeatId }
  | { t: 'trick-won'; trickNumber: number; winner: SeatId; winnerTeam: BridgeTeam; plays: TrickPlay[] }
  | { t: 'ended'; declaringTeam: BridgeTeam; tricksWon: { ns: number; ew: number }; targetTricks: number; made: boolean; teamScores: { ns: number; ew: number } };
