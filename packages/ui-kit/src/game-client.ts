import type { BotLevel, GameModule, Outcome, Pending, SeatId, SeatMeta, TimingPreset, Viewer } from '@platform/game-sdk';
import type { ComponentType } from 'react';

export type Locale = 'zh-TW' | 'en';

/** 遊戲專屬 i18n 字串：扁平 key → 文字，支援 {name} 參數 */
export type Messages = Record<string, string>;

export type ConnectionState = 'connecting' | 'open' | 'reconnecting' | 'closed';

/** 座位上的玩家（平台提供，遊戲只拿來顯示） */
export interface TableSeat {
  seat: SeatId;
  name: string;
  userId: string | null;
  bot: BotLevel | null;
  connected: boolean;
  autopilot: boolean;
  left: boolean;
  /** 開局快照的座位自訂資料（SDK 6.1）；未設定時省略 */
  meta?: SeatMeta;
}

export type SendResult = { ok: true; queued?: boolean } | { ok: false; messageKey: string };

/**
 * GAME_MODULE §6 的 TableProps，另外加上 seats、locale、t、serverNow、banks、queued、mode（D-UI-02）：
 * 牌桌需要玩家名稱與連線狀態、伺服器時鐘（計時環）、自己在窗口已送出的指令，以及重播模式。
 */
export interface TableProps<V = unknown, C = unknown, E = unknown> {
  view: V;
  viewer: Viewer;
  legal: C[];
  /** 只包含跟此觀看者有關的項目 */
  pending: Pending[];
  /** 各座位的截止時間（伺服器 epoch ms，不含時間庫） */
  deadlines: Record<SeatId, number>;
  /** 各座位剩下的時間庫（ms） */
  banks: Record<SeatId, number>;
  /** 本局時間銀行上限（ms，MATCH-43）；省略時由 TimerRing 預設為 60_000 */
  timeBankMs?: number;
  /**
   * 只用來播動畫與寫日誌。live：本次更新的新事件；
   * replay：從開局到目前步驟的完整歷史（可任意跳步，牌桌應整個重建日誌）
   */
  events: E[];
  /** 事件流水號：每次有新事件就遞增，讓牌桌知道要播哪一批 */
  eventSeq: number;
  /** 自己在目前回應窗口已提交、尚未結算的指令 */
  queued: C | null;
  seats: TableSeat[];
  locale: Locale;
  /** 平台＋遊戲字串翻譯 */
  t: (key: string, params?: Record<string, string | number>) => string;
  /** 換算成伺服器時間的現在時刻 */
  serverNow: () => number;
  send(cmd: C): Promise<SendResult>;
  /** live：線上對局；replay：重播（不能操作） */
  mode: 'live' | 'replay';
}

export interface OptionSelectChoice {
  value: string;
  labelKey: string;
  /** 若宣告，只在選取這些規則組時才顯示此選項值（ROOM-11b） */
  rulesets?: readonly string[];
}

export type OptionFieldDef =
  | {
      key: string;
      labelKey: string;
      type?: 'boolean';
      default: boolean;
      /** 依規則組指定的預設值；未宣告時退回 default */
      defaultsByRuleset?: Readonly<Record<string, boolean>>;
      /** 若宣告，只在選取這些規則組時才顯示此欄位（ROOM-11b） */
      rulesets?: readonly string[];
    }
  | {
      key: string;
      labelKey: string;
      type: 'select';
      options: readonly OptionSelectChoice[];
      default: string;
      /** 依規則組指定的預設值；未宣告時退回 default */
      defaultsByRuleset?: Readonly<Record<string, string>>;
      /** 若宣告，只在選取這些規則組時才顯示此欄位（ROOM-11b） */
      rulesets?: readonly string[];
    };

export interface ResultsSummarySeat {
  seat: SeatId;
  name: string;
  userId: string | null;
  bot: BotLevel | null;
  /** 開局快照的座位自訂資料（SDK 6.1）；未設定時省略 */
  meta?: SeatMeta;
}

// ─── SDK 6.1: UI Presets & Headless Controllers ───

export type UiPreset = 'shell' | 'immersive' | 'custom';

export interface ChatMessageView {
  id: string;
  userId: string;
  name: string;
  text: string | null;
  phrase: string | null;
  at: number;
}

export interface ChatController {
  messages: readonly ChatMessageView[];
  unreadCount: number;
  markRead(): void;
  quickPhrases: readonly string[];
  phraseText?(phrase: string): string;
  sendText(text: string): void;
  sendPhrase(phrase: string): void;
  muted: readonly string[];
  toggleMute(userId: string): void;
  report(target: { userId: string; name: string; messageId?: string }, reason: string): Promise<boolean>;
}

export interface ReplaySuspensionView {
  suspendedAt: number;
  resumedAt: number | null;
  reason: 'agreed' | 'abandoned';
}

export interface ReplayController {
  step: number;
  maxStep: number;
  playing: boolean;
  speed: number;
  viewerKey: string;
  viewerOptions: ReadonlyArray<{ value: string; label: string }>;
  suspensions: readonly ReplaySuspensionView[];
  seek(step: number): void;
  first(): void;
  prev(): void;
  next(): void;
  last(): void;
  togglePlay(): void;
  setSpeed(speed: number): void;
  setViewerKey(key: string): void;
}

export interface RoomUserView {
  id: string;
  name: string;
  kind: 'guest' | 'member';
}

export interface RoomSeatView {
  seat: SeatId;
  user: RoomUserView | null;
  bot: BotLevel | null;
  ready: boolean;
  connected: boolean;
  meta?: SeatMeta;
}

export interface RoomSettingsView {
  gameId: string;
  rulesetId: string;
  seats: number;
  visibility: 'public' | 'private';
  ranked: boolean;
  timing: TimingPreset;
  windowMode: 'standard' | 'turbo';
  botFill: BotLevel | null;
  spectators: boolean;
  gameOptions: Record<string, unknown>;
}

export interface RoomRulesetSummary {
  id: string;
  family: string;
  nameKey: string;
  seats: { min: number; max: number };
  rankedEligible: boolean;
  groupKey?: string;
  quickMatchEligible?: boolean;
  botLevels?: readonly BotLevel[];
  defaultTiming?: TimingPreset;
  timeBankMs?: number;
}

export interface RoomView {
  id: string;
  code: string;
  hostId: string;
  state: 'waiting' | 'playing' | 'finished' | 'closed';
  settings: RoomSettingsView;
  seats: readonly RoomSeatView[];
  spectators: readonly RoomUserView[];
  matchId: string | null;
  lastMatchId: string | null;
  blockedKey: string | null;
  quick: boolean;
  resume: { matchId: string; reserved: ReadonlyArray<{ seat: number; userId: string; name: string }> } | null;
}

export interface RoomController {
  room: RoomView;
  me: RoomUserView;
  selfSeat: RoomSeatView | null;
  isHost: boolean;
  canRanked: boolean;
  canStart: boolean;
  startBlockers: readonly string[];
  availableRulesets: readonly RoomRulesetSummary[];
  botLevelsForCurrentRuleset: readonly BotLevel[];
  connectionState: ConnectionState;
  chat: ChatController;
  inviteUrl: string;
  locale: Locale;
  t: TableProps['t'];
  setRuleset(rulesetId: string): void;
  setSeats(n: number): void;
  setSettings(patch: Partial<RoomSettingsView>): void;
  setOptions(patch: Record<string, unknown>): void;
  setTiming(timing: TimingPreset): void;
  setSeatMeta(seat: SeatId, meta: SeatMeta | null): void;
  sit(seat: SeatId): void;
  stand(): void;
  toggleReady(): void;
  setReady(ready: boolean): void;
  addBot(seat: SeatId, level: BotLevel): void;
  removeBot(seat: SeatId): void;
  kick(userId: string): void;
  transferHost(userId: string): void;
  startMatch(): void;
  rematch(): void;
  leaveRoom(): void;
  copyInviteCode(): Promise<void>;
  copyInviteLink(): Promise<void>;
}

export interface SuspendProposalView {
  proposedBy: string;
  agreed: readonly string[];
  required: readonly string[];
  expiresAt: number;
}

export interface MatchRatingChangeView {
  userId: string;
  ladderId: string;
  before: number;
  after: number;
  provisional: boolean;
}

export interface MatchAchievementNoticeView {
  achievementId: string;
  scope: 'platform' | 'game';
  gameId: string | null;
  nameKey: string;
  tier: number;
  tiers: number;
}

export interface MatchEndInfo<V = unknown> {
  matchId: string;
  status: 'finished' | 'aborted';
  outcome: Outcome | null;
  ratings: readonly MatchRatingChangeView[] | null;
  achievements: readonly MatchAchievementNoticeView[];
  view?: V;
}

export interface MatchController<V = unknown, C = unknown, E = unknown> extends TableProps<V, C, E> {
  matchId: string;
  roomId: string;
  gameId: string;
  rulesetId: string;
  rulesVersion: string;
  status: 'playing' | 'finished' | 'aborted' | 'paused' | 'suspended';
  ranked: boolean;
  isHost: boolean;
  seated: boolean;
  meId: string | null;
  connectionState: ConnectionState;
  autopass: boolean;
  supportsAutopass: boolean;
  setAutopass(on: boolean): void;
  suspend: {
    canSuspend: boolean;
    proposal: SuspendProposalView | null;
    nameOf(userId: string): string;
    propose(): void;
    agree(): void;
    decline(): void;
    cancel(): void;
  };
  chat: ChatController | null;
  replay: ReplayController | null;
  end: MatchEndInfo<V> | null;
  actions: {
    leave(): void;
    requestLeave(): void;
    openRules(): void;
    openChat(): void;
    reportPlayer(target: { userId: string; name: string }): void;
    rematch(): void;
    openReplay(): void;
    returnToLobby(): void;
    dismissResults(): void;
  };
}

export interface ResultsPageProps<V = unknown> {
  end: MatchEndInfo<V>;
  outcome: Outcome | null;
  seats: readonly ResultsSummarySeat[];
  view?: V;
  isHost: boolean;
  meId: string | null;
  statKeys: ReadonlyArray<{ key: string; kind: 'category' | 'number'; labelKey: string }>;
  locale: Locale;
  t: TableProps['t'];
  onRematch?: () => void;
  onReplay: () => void;
  onReturnToLobby: () => void;
  onLeaveRoom: () => void;
}

export interface GameUiConfig<V = unknown, C = unknown, E = unknown> {
  /** UI 整合層級（SDK 6.1）：預設 'shell' */
  preset?: UiPreset;
  /** Level 1 ('immersive') 選用插槽 */
  RoomOptionsPanel?: ComponentType<{ controller: RoomController }>;
  SeatControl?: ComponentType<{ seat: RoomSeatView; controller: RoomController }>;
  theme?: { accent?: string; surface?: string; fontFamily?: string };
  /** Level 2 ('custom') 頁面覆寫；任何省略的頁面自動退回平台預設（immersive / shell） */
  RoomPage?: ComponentType<{ controller: RoomController }>;
  MatchPage?: ComponentType<{ controller: MatchController<V, C, E> }>;
  ResultsPage?: ComponentType<ResultsPageProps<V>>;
  /** 'custom' 下若遊戲已在 MatchPage 自繪重播控制列，可設 true 隱藏平台預設浮動重播列 */
  handlesReplayControls?: boolean;
}

export interface GameClientModule<V = unknown, C = unknown, E = unknown> {
  id: string;
  /** 遊戲名稱與一句話介紹的字串 key（在 messages 裡）；平台首頁的遊戲列表與遊戲大廳使用 */
  nameKey: string;
  taglineKey?: string;
  Table: ComponentType<TableProps<V, C, E>>;
  RulesHelp: ComponentType<{ locale: Locale; t: TableProps['t'] }>;
  messages: Record<Locale, Messages>;
  /** 預先載入字型與圖像 */
  preload(): Promise<void>;
  /** 房主可以調整的規則組選項（布林或單選列舉）；積分局一律用預設值（D-PLAT-03、ROOM-11a/b） */
  optionFields?: readonly OptionFieldDef[];
  /** 把 outcome.stats 的值翻成顯示文字（例如陣營、人物代碼 → 名稱）；平台的結算頁與個人頁使用 */
  formatStat?(key: string, value: string | number, locale: Locale): string;
  /** 選用：結算對話框上方的自訂結算摘要插槽（PKG-06b） */
  ResultsSummary?: ComponentType<{ outcome: Outcome; seats: ResultsSummarySeat[]; view?: V; locale: Locale; t: TableProps['t'] }>;
  /** 從遊戲的 view 取得規則組 key（頂欄顯示用） */
  summary?(view: V, t: TableProps['t']): { title: string; detail: string };
  /** 選用：是否支援平台自動略過回應開關（PKG-06c）；未宣告時不顯示 */
  supportsAutopass?: boolean;
  /** 選用：遊戲專屬聊天快捷短語鍵（CHAT-02a） */
  quickPhrases?: readonly string[];
  /** 開發用素材總覽（ART A-06）；平台的 /dev/assets 會列出每款遊戲提供的這一頁 */
  AssetGallery?: ComponentType<{ locale: Locale }>;
  /** 選用（SDK 6.1）：UI Preset（'shell' | 'immersive' | 'custom'）與頁面/插槽覆寫 */
  ui?: GameUiConfig<V, C, E>;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * 遊戲套件前端入口的 default export（GAME_MODULE §9）。
 * rules 給前端算 legal 與重播（D-PLAT-14），依規則版本由舊到新，最後一個是最新版。
 */
export interface GameClientEntry {
  client: GameClientModule<any, any, any>;
  rules: GameModule<any, any, any, any>[];
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export function interpolate(text: string, params?: Record<string, string | number>): string {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}
