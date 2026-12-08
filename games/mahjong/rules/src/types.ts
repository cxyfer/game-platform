import type {
  ClaimWindowState,
  MahjongFace,
  MahjongTileId,
  MahjongWindFace,
  MeldKind,
} from '@platform/card-game-kit';
import type { SeatId } from '@platform/game-sdk';

export type MahjongRulesetKind = 'tw16' | 'jp13';

export const SEAT_COUNT = 4;
export const TW16_HAND_SIZE = 16;
export const TW16_DEAD_WALL_SIZE = 16;
export const JP13_HAND_SIZE = 13;
export const JP13_DEAD_WALL_HIDDEN_SIZE = 13;
export const JP13_DORA_INDICATOR_COUNT = 1;
export const MAX_KONGS_PER_HAND = 4;
export const RIICHI_MIN_LIVE_WALL = 4;
export const JP13_TENPAI_POOL = 3000;

export interface MeldEntry {
  kind: MeldKind;
  tiles: MahjongTileId[];
  fromSeat?: SeatId;
  claimedTile?: MahjongTileId;
}

export interface ClaimPayload {
  tiles?: [MahjongTileId, MahjongTileId];
}

export type MahjongClaimWindow = ClaimWindowState<MahjongTileId, ClaimPayload>;

export interface ScoreBreakdownItem {
  key: string;
  units: number;
}

export interface MahjongWinResult {
  kind: 'win' | 'draw';
  winner: SeatId | null;
  fromSeat: SeatId | null;
  winTile: MahjongTileId | null;
  /** 勝者台數（tw16）或總飜數（jp13）；流局時為 0 */
  totalUnits: number;
  unitKind: 'tai' | 'han';
  items: ScoreBreakdownItem[];
  doraCount: number;
  scoreDelta: number[];
  tenpaiSeats: SeatId[];
}

export interface MahjongState {
  ruleset: MahjongRulesetKind;
  dealer: SeatId;
  roundWind: MahjongWindFace;
  seatWinds: MahjongWindFace[];
  /** 隱藏：各座手牌（實體 ID） */
  hands: MahjongTileId[][];
  /** 公開：各座已宣告副露（含暗槓 closedKong） */
  melds: MeldEntry[][];
  /** 隱藏：活牌堆（從前端摸牌，tw16 槓後由尾端 drawFromBack 補牌） */
  liveWall: MahjongTileId[];
  /** 隱藏：海底鐵八墩（tw16 16 張）或王牌暗牌（jp13 13 張，槓後由此 drawFromBack 補牌並從活牌堆補入 1 張維持 13+1=14 張） */
  deadWallHidden: MahjongTileId[];
  /** 公開：寶牌指示牌（tw16 為 []；jp13 為 1 張公開牌） */
  doraIndicators: MahjongTileId[];
  /** 公開：各座面前未被人吃碰槓走之捨牌河 */
  discardsBySeat: MahjongTileId[][];
  /** 公開：各座曾打出的所有牌面（含被吃碰槓走者，供 jp13 振聽判定） */
  discardHistory: MahjongFace[][];
  /** 公開：各座是否已宣告立直（僅 jp13 使用） */
  riichi: boolean[];
  /** 公開：各座立直宣言牌實體 ID（UI 橫置顯示） */
  riichiTileIds: Array<MahjongTileId | null>;
  scores: number[];
  turn: SeatId;
  /** 當前行動座剛摸入的牌（僅當事座與全知視角可見，他家與觀戰者必為 null） */
  lastDrawnTile: MahjongTileId | null;
  lastDrawWasKong: boolean;
  canSelfAction: boolean;
  totalKongs: number;
  window: MahjongClaimWindow | null;
  windowSeq: number;
  done: boolean;
  result: MahjongWinResult | null;
}

export type MahjongCmd =
  | { t: 'discard'; tile: MahjongTileId }
  | { t: 'riichi'; tile: MahjongTileId }
  | { t: 'tsumo' }
  | { t: 'closedKong'; face: MahjongFace }
  | { t: 'addedKong'; face: MahjongFace }
  | { t: 'hu' }
  | { t: 'kong' }
  | { t: 'pong' }
  | { t: 'chow'; tiles: [MahjongTileId, MahjongTileId] }
  | { t: 'pass' };

export interface MahjongView {
  ruleset: MahjongRulesetKind;
  seat: SeatId | null;
  dealer: SeatId;
  roundWind: MahjongWindFace;
  seatWinds: MahjongWindFace[];
  turn: SeatId;
  hand: MahjongTileId[] | null;
  hands: MahjongTileId[][] | null;
  handCounts: number[];
  revealedHands: Record<SeatId, MahjongTileId[]>;
  melds: MeldEntry[][];
  liveWallCount: number;
  deadWallHiddenCount: number;
  doraIndicators: MahjongTileId[];
  discardsBySeat: MahjongTileId[][];
  discardHistory: MahjongFace[][];
  riichi: boolean[];
  riichiTileIds: Array<MahjongTileId | null>;
  scores: number[];
  /** 只有當前行動者本人或全知視角可見；其餘視角必為 null */
  lastDrawnTile: MahjongTileId | null;
  lastDrawWasKong: boolean;
  canSelfAction: boolean;
  totalKongs: number;
  /** 窗口未結算前僅公開待回應座位清單，絕不公開已緩衝之宣告內容 */
  window: {
    id: string;
    discarder: SeatId;
    tile: MahjongTileId;
    waiting: SeatId[];
  } | null;
  done: boolean;
  result: MahjongWinResult | null;
}

export type MahjongEvent =
  | {
      t: 'drew';
      seat: SeatId;
      tile: MahjongTileId | null;
      count?: number;
      isKongReplacement: boolean;
    }
  | {
      t: 'discarded';
      seat: SeatId;
      tile: MahjongTileId;
      riichi: boolean;
    }
  | {
      t: 'claimed';
      seat: SeatId;
      fromSeat: SeatId;
      kind: 'chow' | 'pong' | 'openKong';
      tiles: MahjongTileId[];
      claimedTile: MahjongTileId;
    }
  | {
      t: 'kong';
      seat: SeatId;
      kind: 'closedKong' | 'addedKong';
      tiles: MahjongTileId[];
    }
  | {
      t: 'riichi';
      seat: SeatId;
    }
  | {
      t: 'won';
      seat: SeatId;
      fromSeat: SeatId | null;
      winTile: MahjongTileId;
      totalUnits: number;
      unitKind: 'tai' | 'han';
      items: ScoreBreakdownItem[];
      doraCount: number;
      scoreDelta: number[];
    }
  | {
      t: 'drawGame';
      reason: 'exhaustive';
      tenpaiSeats: SeatId[];
      scoreDelta: number[];
    };
