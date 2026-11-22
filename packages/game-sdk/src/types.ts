import type { ZodType } from 'zod';
import type { Rng } from './rng';

/** 0..n-1，依座位順序 */
export type SeatId = number;

export type Viewer =
  | { kind: 'seat'; seat: SeatId }
  | { kind: 'spectator' }
  /** 只用於賽後重播和測試 */
  | { kind: 'omniscient' };

export const seatViewer = (seat: SeatId): Viewer => ({ kind: 'seat', seat });
export const SPECTATOR: Viewer = { kind: 'spectator' };
export const OMNISCIENT: Viewer = { kind: 'omniscient' };

/** 玩家性別（選填）；平台只負責存放與快照，用途由遊戲自行決定 */
export type Gender = 'male' | 'female';

/**
 * 開局時每個座位的初始資訊（平台在開局時快照，與 seed 一起決定 setup 的結果）。
 * 目前只有性別；電腦座位與未填的玩家為 null。
 */
export interface SeatInit {
  gender: Gender | null;
}

export interface RulesetDef {
  /** 例如 'sample/solo@1' */
  id: string;
  /** 排行榜的分榜依據，例如 'sample/solo' */
  family: string;
  /** i18n key */
  nameKey: string;
  seats: { min: number; max: number };
  /** 房主可以調整的選項 */
  options: ZodType;
  rankedEligible: boolean;
}

export type TimeoutClass = 'turn' | 'decision' | 'response';

export interface Pending {
  seat: SeatId;
  /** 例如 'main' | 'respond' | 'receive' */
  kind: string;
  /** 平台依此套用 P-MATCH-12～16 */
  window?: 'response';
  /**
   * 同一個回應窗口的所有 pending 共用同一個 id。
   * 平台用它辨認「同一窗口」與「新窗口」，以套用最短持續時間（D-SDK-02）。
   */
  windowId?: string;
  /** 平台依計時檔位換算成秒數 */
  timeoutClass: TimeoutClass;
}

export interface OutcomeSeat {
  seat: SeatId;
  result: 'win' | 'loss' | 'draw';
  /** 隊伍代號：同隊者相同；獨立者各自唯一 */
  team: string;
}

export interface Outcome {
  seats: OutcomeSeat[];
  /** 例如陣營、人物 */
  stats?: Record<SeatId, Record<string, string | number>>;
  summaryKey: string;
}

export type ApplyResult<S, E> =
  | { ok: true; state: S; events: E[] }
  | { ok: false; code: string; messageKey: string };

/**
 * 一項隱藏資訊。`token` 是一個在 view／事件 JSON 中可被搜尋的字串值，
 * `visibleTo` 列出可以看到它的座位；觀戰者一律看不到，全知視角一律看得到。
 */
export interface HiddenFact {
  id: string;
  token: string;
  visibleTo: SeatId[];
}

export interface GameModule<S, C, V, E> {
  id: string;
  rulesVersion: string;
  rulesets: RulesetDef[];
  commandSchema: ZodType<C>;

  /**
   * `seats` 長度等於 `seatCount`，由平台在開局時快照；沒有傳入（舊呼叫端、測試）時視為全部座位未填。
   * 重播與狀態重建必須傳入同一份快照，確保結果一致（SDK-INV-02）。
   */
  setup(rulesetId: string, options: unknown, seatCount: number, seed: Uint8Array, seats?: SeatInit[]): S;
  pending(s: S): Pending[];
  apply(s: S, seat: SeatId, cmd: C): ApplyResult<S, E>;
  view(s: S, viewer: Viewer): V;
  redact(e: E, viewer: Viewer): E | null;
  /** 只吃行動者自己的 view */
  legal(v: V, seat: SeatId): C[];
  onTimeout(s: S, p: Pending): C;
  outcome(s: S): Outcome | null;

  /** 測試用：列出每項隱藏資訊，以及哪些 viewer 可以看 */
  hiddenFacts(s: S): HiddenFact[];
  /** 選用：依 view 抽一個一致的世界，給高級電腦用 */
  sampleWorld?(v: V, seat: SeatId, rng: Rng): S;
}

export type BotLevel = 'easy' | 'normal' | 'hard';

export interface BotInput<V, C> {
  view: V;
  seat: SeatId;
  legal: C[];
  budgetMs: number;
  rng: Rng;
}

export interface BotPolicy<V, C> {
  level: BotLevel;
  decide(input: BotInput<V, C>): C;
}

/** 平台依（遊戲 id、等級）取得策略 */
export interface BotProvider<V, C> {
  gameId: string;
  policies: Partial<Record<BotLevel, BotPolicy<V, C>>>;
}
