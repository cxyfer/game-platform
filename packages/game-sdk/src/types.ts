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

/**
 * 遊戲宣告的單選玩家資料欄位（SDK-06）：平台負責保存、設定介面與開局快照，用途由遊戲自行決定。
 * 沒有值（玩家未設定）不是選項。i18n：`labelKey` 是欄位標題、`hintKey` 是用途說明，
 * 選項 `x` 的顯示文字是 `${labelKey}.${x}`，字串都放在遊戲前端的 messages。
 */
export interface PlayerFieldDef {
  key: string;
  options: readonly string[];
  labelKey: string;
  hintKey: string;
}

/** 玩家在某款遊戲的資料：只含該遊戲宣告過、且玩家有設定的欄位（鍵 → 選項） */
export type SeatAttributes = Record<string, string>;

/** 房間座位自訂資料（SDK 6.1）：例如棋子顏色、陣營偏好等，由遊戲宣告的 `seatMetaSchema` 驗證 */
export type SeatMeta = Record<string, unknown>;

/**
 * 開局時每個座位的初始資訊（平台在開局時快照，與 seed 一起決定 setup 的結果，SDK-06a）。
 * 電腦座位與沒有設定任何欄位的玩家，`attributes` 是空物件。
 */
export interface SeatInit {
  attributes: SeatAttributes;
  /** 選用（SDK 6.1）：開局快照的房間座位自訂資料（如棋子顏色），未設定時省略 */
  meta?: SeatMeta;
}

/**
 * 遊戲宣告的統計鍵種類（SDK-07）：
 * `category`＝字串類別（例如陣營，個人戰績依各值分項）；`number`＝有限數字（例如得分，成就的計數器用）。
 */
export type StatKind = 'category' | 'number';

/**
 * 遊戲宣告的統計鍵（SDK-07）：對局結果與結算報告裡的統計只能用宣告過的鍵，值的種類要與宣告相符。
 * `labelKey` 是顯示名稱的 i18n key（放在遊戲前端的 messages）；類別值的顯示文字沿用遊戲前端的 `formatStat`。
 */
export interface StatKeyDef {
  key: string;
  kind: StatKind;
  labelKey: string;
}

export type StatValue = string | number;

/** 成就看的對局分類（REPORT-07、ACH-04）：`versus`＝至少兩位真人且沒有電腦座位，`other`＝其餘 */
export type AchievementCategory = 'versus' | 'other';

/** 成就計數器的條件（SDK-08）：座位的結果，或類別統計鍵等於某值 */
export type AchievementCondition = { result: 'win' | 'loss' | 'draw' } | { stat: string; equals: string };

/**
 * 遊戲宣告的成就計數器（SDK-08）：
 * `count`＝符合條件（沒有條件就是每局）的對局數；`sum`＝數值統計鍵逐局加總；`best`＝數值統計鍵的單局最大值；
 * `streak`＝連續符合條件的對局數。去重型（玩過的遊戲數、活躍天數）只有平台成就能用，不在遊戲可宣告的範圍內。
 */
export type AchievementCounter =
  | { kind: 'count'; when?: AchievementCondition }
  | { kind: 'sum'; stat: string }
  | { kind: 'best'; stat: string }
  | { kind: 'streak'; when: AchievementCondition };

/**
 * 遊戲宣告的成就（SDK-08）。`id` 在遊戲內唯一，全平台識別字是 `<遊戲 id>:<id>`；
 * `nameKey`、`descriptionKey` 是 i18n key（放在遊戲前端的 messages）；`tiers` 是由小到大的正數門檻，每一級各自解鎖。
 */
export interface AchievementDef {
  id: string;
  nameKey: string;
  descriptionKey: string;
  categories: readonly AchievementCategory[];
  counter: AchievementCounter;
  tiers: readonly number[];
}

export type TimedPreset = 'fast' | 'standard' | 'relaxed';
export type TimingPreset = TimedPreset | 'untimed';
export type BotLevel = 'easy' | 'normal' | 'hard';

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
  /** 選用：規則組所屬分組顯示鍵（SDK-13） */
  groupKey?: string;
  /** 選用：是否允許快速配對；省略時視為允許（SDK-13） */
  quickMatchEligible?: boolean;
  /** 選用：支援的電腦難度等級；省略時視為支援全部等級（SDK-13） */
  botLevels?: readonly BotLevel[];
  /** 選用：預設計時檔位；省略時沿用平台預設（SDK-13a） */
  defaultTiming?: TimingPreset;
  /** 選用：開局時間銀行上限（毫秒）；省略時沿用平台預設 60_000（SDK-13a） */
  timeBankMs?: number;
  /** 選用：玩家斷線寬限期（毫秒）；省略時沿用平台預設 30_000（SDK-13a） */
  graceMs?: number;
  /** 選用（SDK 6.1）：房間座位自訂資料 schema；優先於 GameModule.seatMetaSchema */
  seatMetaSchema?: ZodType;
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
  /** 選答型待決行動（SDK-11）：true 表示可主動互動但不計時、不扣銀行、不觸發逾時 */
  optional?: true;
}

export interface OutcomeSeat {
  seat: SeatId;
  result: 'win' | 'loss' | 'draw';
  /** 隊伍代號：同隊者相同；獨立者各自唯一 */
  team: string;
}

export interface Outcome {
  seats: OutcomeSeat[];
  /** 每個座位的統計；鍵必須是 `GameModule.statKeys` 宣告過的，值的種類要相符（SDK-07、SDK-07a） */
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

/** 續玩層級；`substitute` 保留給之後的補位續玩，目前不能宣告 */
export type ResumeLevel = 'none' | 'suspend' | 'substitute';

export interface GameModule<S, C, V, E> {
  id: string;
  rulesVersion: string;
  rulesets: RulesetDef[];
  /** 選用：宣告玩家資料欄位（SDK-06）；沒有宣告就沒有任何設定介面 */
  playerFields?: readonly PlayerFieldDef[];
  /** 選用：宣告對局結果會回報哪些統計鍵（SDK-07）；沒有宣告就不能帶任何統計 */
  statKeys?: readonly StatKeyDef[];
  /** 遊戲成就（SDK-08）；計數器引用的統計鍵必須是 `statKeys` 宣告過的 */
  achievements?: readonly AchievementDef[];
  /**
   * 對局支援的續玩層級（SDK-09）：`none`（預設）只有打完與作廢；`suspend` 的休閒局可以暫存、以後由同一批真人續玩。
   * `substitute`（補位續玩）是保留的名稱，宣告它的遊戲在載入時被拒絕（SDK-09a）。
   */
  resume?: ResumeLevel;
  /** 選用：遊戲專屬聊天快捷短語鍵（CHAT-02a）；未宣告時由平台通用短語清單負責 */
  quickPhrases?: readonly string[];
  /** 選用（SDK 6.1）：房間座位自訂資料 schema（解析順序：ruleset.seatMetaSchema ?? module.seatMetaSchema） */
  seatMetaSchema?: ZodType;
  /** 選用（SDK 6.1）：跨座位不變量驗證（例如棋子顏色防撞），回傳 i18n error key 或 null；`phase` 區分單座編輯（`'edit'`）與開局完整名單檢查（`'start'`） */
  validateSeatMeta?(
    seats: ReadonlyArray<{ seat: SeatId; occupied: boolean; meta: SeatMeta | undefined }>,
    rulesetId: string,
    phase?: 'edit' | 'start',
  ): string | null;
  commandSchema: ZodType<C>;

  /**
   * `seats` 長度等於 `seatCount`，由平台在開局時快照；沒有傳入（舊呼叫端、測試）時視為全部座位未設定任何欄位。
   * 重播與狀態重建必須傳入同一份快照，確保結果一致（SDK-INV-02）。
   */
  setup(rulesetId: string, options: unknown, seatCount: number, seed: Uint8Array, seats?: SeatInit[]): S;
  pending(s: S): Pending[];
  apply(s: S, seat: SeatId, cmd: C): ApplyResult<S, E>;
  view(s: S, viewer: Viewer): V;
  redact(e: E, viewer: Viewer): E | null;
  /** 選用（SDK-10）：只吃行動者自己的 view；非枚舉指令空間可省略並改提供 `sampleCommand` */
  legal?(v: V, seat: SeatId): C[];
  /** 選用（SDK-10）：非枚舉指令空間供測試工具依可見畫面與亂數抽樣合法指令 */
  sampleCommand?(v: V, seat: SeatId, rng: Rng): C | null;
  onTimeout(s: S, p: Pending): C;
  outcome(s: S): Outcome | null;

  /** 測試用：列出每項隱藏資訊，以及哪些 viewer 可以看 */
  hiddenFacts(s: S): HiddenFact[];
  /** 選用：依 view 抽一個一致的世界，給高級電腦用 */
  sampleWorld?(v: V, seat: SeatId, rng: Rng): S;
}

export type BotDecision<C> = C | { cmd: C | null; recheckAfterMs?: number };

export interface BotInput<V, C, E = unknown> {
  view: V;
  seat: SeatId;
  legal: C[];
  budgetMs: number;
  rng: Rng;
  /** 選用（SDK-12）：該電腦座位依 `redact` 權限可見的歷史事件紀錄 */
  events?: readonly E[];
  /** 選用（SDK-12a）：同一狀態版本下連續延遲重查的次數（初次呼叫為 0，每次重查遞增 1） */
  recheckAttempt?: number;
}

/** `D` 預設為 `C`，讓既有唯同步回傳指令的遊戲零修改相容；需要延遲重查的策略可宣告 `BotPolicy<V, C, E, BotDecision<C>>` 或直接放入 `BotProvider` */
export interface BotPolicy<V, C, E = unknown, D extends BotDecision<C> = C> {
  level: BotLevel;
  decide(input: BotInput<V, C, E>): D;
}

/** 平台依（遊戲 id、等級）取得策略 */
export interface BotProvider<V, C, E = unknown> {
  gameId: string;
  policies: Partial<Record<BotLevel, BotPolicy<V, C, E, BotDecision<C>>>>;
}
