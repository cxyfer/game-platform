import { z } from 'zod';

/**
 * 平台 wire 協定（SPEC §6、docs/platform/API.md）。
 * 所有訊息都用 strict schema：有未知欄位就拒絕（P-RT-01）。
 * 遊戲內容（view、events、payload）在這一層是不透明的 unknown，由遊戲模組定義。
 */

export const BOT_LEVELS = ['easy', 'normal', 'hard'] as const;
export const TIMING_PRESETS = ['fast', 'standard', 'relaxed', 'untimed'] as const;
export const LOCALES = ['zh-TW', 'en'] as const;

export const id = z.string().min(1).max(64);
export const seat = z.number().int().min(0).max(15);
export const botLevel = z.enum(BOT_LEVELS);

export const roomSettings = z.strictObject({
  gameId: z.string().min(1).max(32),
  rulesetId: z.string().min(1).max(64),
  seats: z.number().int().min(2).max(12),
  visibility: z.enum(['public', 'private']),
  ranked: z.boolean(),
  timing: z.enum(TIMING_PRESETS),
  /** standard＝防洩漏；turbo＝沒有人能回應時直接跳過（休閒限定，P-MATCH-16） */
  windowMode: z.enum(['standard', 'turbo']),
  /** 開始時空位由電腦補上；null＝不補 */
  botFill: botLevel.nullable(),
  spectators: z.boolean(),
  gameOptions: z.record(z.string(), z.unknown()),
});
export type RoomSettings = z.infer<typeof roomSettings>;

export const userPublic = z.strictObject({
  id,
  name: z.string(),
  kind: z.enum(['guest', 'member']),
});
export type UserPublic = z.infer<typeof userPublic>;

export interface RoomSeatState {
  seat: number;
  user: UserPublic | null;
  bot: (typeof BOT_LEVELS)[number] | null;
  ready: boolean;
  connected: boolean;
  /** 房間座位自訂資料（SDK 6.1）；未設定時省略 */
  meta?: Record<string, unknown>;
}

export interface RoomState {
  id: string;
  code: string;
  hostId: string;
  settings: RoomSettings;
  state: 'waiting' | 'playing' | 'finished' | 'closed';
  seats: RoomSeatState[];
  spectators: UserPublic[];
  matchId: string | null;
  lastMatchId: string | null;
  /** 開始條件不滿足的原因（i18n key）；可以開始時為 null */
  blockedKey: string | null;
  quick: boolean;
  /** 續玩房（MATCH-36）：暫存對局的 id 與保留的真人座位；一般房間是 null */
  resume: { matchId: string; reserved: Array<{ seat: number; userId: string; name: string }> } | null;
}

export interface RoomSummary {
  id: string;
  code: string | null;
  gameId: string;
  rulesetId: string;
  ranked: boolean;
  seats: number;
  taken: number;
  state: RoomState['state'];
  hostName: string;
  spectators: boolean;
}

export interface PendingPublic {
  seat: number;
  kind: string;
  window?: 'response';
  windowId?: string;
  timeoutClass: 'turn' | 'decision' | 'response';
  /** 選答型待決行動（SDK-11） */
  optional?: true;
}

export interface PresenceSeat {
  seat: number;
  connected: boolean;
  /** 代打中（P-MATCH-21） */
  autopilot: boolean;
  /** 已離開房間，由電腦代打到結束（P-ROOM-09） */
  left: boolean;
}

export interface MatchSeatPublic {
  seat: number;
  name: string;
  userId: string | null;
  bot: (typeof BOT_LEVELS)[number] | null;
  /** 開局快照的座位自訂資料（SDK 6.1）；未設定時省略 */
  meta?: Record<string, unknown>;
}

export interface RatingChange {
  userId: string;
  ladderId: string;
  before: number;
  after: number;
  provisional: boolean;
}

// ─── Client → Server ─────────────────────────────────────

export const clientMsg = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('hello'),
    resume: z.strictObject({ matchId: id, lastVersion: z.number().int().min(0) }).optional(),
  }),
  z.strictObject({ type: z.literal('ping'), t: z.number() }),
  z.strictObject({ type: z.literal('room.join'), roomId: id, as: z.enum(['player', 'spectator']).optional() }),
  z.strictObject({ type: z.literal('room.leave'), roomId: id }),
  z.strictObject({ type: z.literal('room.sit'), roomId: id, seat }),
  z.strictObject({ type: z.literal('room.stand'), roomId: id }),
  z.strictObject({ type: z.literal('room.ready'), roomId: id, ready: z.boolean() }),
  z.strictObject({ type: z.literal('room.settings'), roomId: id, settings: roomSettings.partial() }),
  z.strictObject({ type: z.literal('room.kick'), roomId: id, userId: id }),
  z.strictObject({ type: z.literal('room.transfer'), roomId: id, userId: id }),
  z.strictObject({ type: z.literal('room.bot'), roomId: id, seat, level: botLevel.nullable() }),
  z.strictObject({ type: z.literal('room.seatMeta'), roomId: id, seat, meta: z.record(z.string(), z.unknown()).nullable() }),
  z.strictObject({ type: z.literal('room.start'), roomId: id }),
  z.strictObject({ type: z.literal('room.rematch'), roomId: id }),
  z.strictObject({ type: z.literal('queue.join'), gameId: id, rulesetId: id, ranked: z.boolean() }),
  z.strictObject({ type: z.literal('queue.leave') }),
  z.strictObject({ type: z.literal('match.watch'), matchId: id }),
  z.strictObject({ type: z.literal('match.unwatch'), matchId: id }),
  z.strictObject({
    type: z.literal('cmd'),
    commandId: z.uuid(),
    matchId: id,
    expectedVersion: z.number().int().min(0),
    payload: z.unknown(),
  }),
  z.strictObject({ type: z.literal('match.autopass'), matchId: id, on: z.boolean() }),
  /** 暫存提案與表決（MATCH-32、MATCH-32a）：發起、同意、拒絕、發起者撤回 */
  z.strictObject({ type: z.literal('match.suspend'), matchId: id, action: z.enum(['propose', 'agree', 'decline', 'cancel']) }),
  z.strictObject({
    type: z.literal('chat'),
    roomId: id,
    text: z.string().min(1).max(200).optional(),
    phrase: z.string().min(1).max(32).optional(),
  }),
]);
export type ClientMsg = z.infer<typeof clientMsg>;

// ─── Server → Client ─────────────────────────────────────

export type ServerMsg =
  | { type: 'welcome'; user: UserPublic; serverTime: number; activeMatch: { matchId: string; roomId: string } | null }
  | { type: 'pong'; t: number; serverTime: number }
  | { type: 'room.state'; room: RoomState }
  | { type: 'room.closed'; roomId: string; reason: string }
  | { type: 'queue.state'; queued: boolean; gameId?: string; rulesetId?: string; ranked?: boolean; since?: number }
  | {
      type: 'view';
      matchId: string;
      roomId: string;
      gameId: string;
      /** 對局固定在開局時的規則版本（P-MATCH-06）；前端用同一版本算 legal */
      rulesVersion: string;
      rulesetId: string;
      version: number;
      viewer: { kind: 'seat'; seat: number } | { kind: 'spectator' };
      view: unknown;
      /** 只包含跟此觀看者有關的 pending */
      pending: PendingPublic[];
      /** 每個有 pending 的座位的截止時間（epoch ms，不含時間銀行） */
      deadlines: Record<number, number>;
      /** 每個座位剩下的時間銀行（ms） */
      banks: Record<number, number>;
      /** 本局計時時間銀行上限（ms，MATCH-43）；省略時視為 60_000 */
      timeBankMs?: number;
      /** 本人在目前回應窗口已提交、尚未結算的指令 */
      queued: unknown | null;
      autopass: boolean;
      presence: PresenceSeat[];
      seats: MatchSeatPublic[];
      status: 'playing' | 'finished' | 'aborted' | 'paused' | 'suspended';
    }
  | { type: 'events'; matchId: string; fromVersion: number; toVersion: number; events: unknown[] }
  | { type: 'ack'; commandId: string; version: number }
  /** 回應窗口的提交已收到，窗口關閉時才會結算 */
  | { type: 'queued'; commandId: string }
  | { type: 'reject'; commandId: string; code: string; messageKey: string; resync: boolean }
  | { type: 'presence'; matchId: string; seats: PresenceSeat[] }
  | {
      type: 'match.end';
      matchId: string;
      status: 'finished' | 'aborted';
      outcome: unknown | null;
      ratings: RatingChange[] | null;
      /** 收到這則訊息的玩家在這場對局解鎖的成就（ACH-10）；觀戰者與作廢的對局是空陣列 */
      achievements: AchievementNotice[];
    }
  | {
      type: 'chat';
      roomId: string;
      message: { id: string; userId: string; name: string; text: string | null; phrase: string | null; at: number };
    }
  /** 暫存提案的狀態；`proposal` 為 null 表示沒有提案，`reason` 是提案被取消的原因 */
  | { type: 'match.suspend.state'; matchId: string; proposal: SuspendProposal | null; reason?: 'declined' | 'withdrawn' | 'expired' | 'absent' }
  /** 對局已暫存（MATCH-34）：之後在個人頁續玩 */
  | { type: 'match.suspended'; matchId: string }
  | { type: 'error'; code: string; messageKey: string };

export interface SuspendProposal {
  proposedBy: string;
  /** 已同意的使用者 id（含發起者） */
  agreed: string[];
  /** 需要同意的使用者 id：所有沒有離開房間的真人 */
  required: string[];
  expiresAt: number;
}

/** 快捷短語（P-CHAT-02）；文字在前端 i18n */
export { QUICK_PHRASES } from './phrases';
export { PLATFORM_PATHS } from './routes';
export * from './report';
export * from './external';
export * from './next';

// ─── HTTP ───────────────────────────────────────────────

export const nickname = z
  .string()
  .trim()
  .min(2)
  .max(16)
  .regex(/^[\p{L}\p{N}_\- ·]+$/u);

/**
 * 玩家資料的修改：`{ [遊戲 id]: { [欄位鍵]: 選項 | null } }`，`null` 表示清除（ID-11）。
 * 遊戲、欄位與選項是否存在由伺服器依遊戲的宣告驗證。
 */
export const attributesPatch = z.record(z.string().min(1).max(32), z.record(z.string().min(1).max(32), z.string().min(1).max(64).nullable()));

/**
 * 修改個人資料：暱稱與玩家資料至少給一個，沒給的欄位維持原值（ID-11）。
 */
export const patchMeBody = z
  .strictObject({ name: z.string().max(64).optional(), attributes: attributesPatch.optional() })
  .refine((b) => b.name !== undefined || b.attributes !== undefined);

export const credentialsBody = z.strictObject({
  email: z.email().max(254),
  password: z.string().min(8).max(128),
});

/**
 * 發起 OAuth（ID-08b）：`mode` 省略時是登入；`next` 是登入成功後要導回的路徑，callback 依 ID-04p 檢查。
 * 回應是 {@link OAuthStartResponse}，前端拿到網址後自行前往 provider。
 * `next` 的上限放寬到 8192 只為了擋下異常的輸入：放不進交易 cookie 的站內路徑由伺服器改成首頁（ID-04p），不拒絕發起。
 */
export const oauthStartBody = z.strictObject({
  mode: z.literal('bind').optional(),
  next: z.string().max(8192).optional(),
});

export interface OAuthStartResponse {
  url: string;
}

export const createRoomBody = z.strictObject({ settings: roomSettings });

export const reportBody = z.strictObject({
  targetUserId: id,
  matchId: id.optional(),
  messageId: id.optional(),
  reason: z.string().min(1).max(500),
});

export interface PublicConfig {
  /** 平台品牌（PLATFORM_NAME，D-PLAT-36） */
  platform: { name: string };
  oauth: { google: boolean; discord: boolean };
  email: boolean;
  games: Array<{
    id: string;
    rulesVersion: string;
    rulesets: Array<{
      id: string;
      family: string;
      nameKey: string;
      seats: { min: number; max: number };
      rankedEligible: boolean;
      groupKey?: string;
      quickMatchEligible?: boolean;
      botLevels?: Array<(typeof BOT_LEVELS)[number]>;
      defaultTiming?: (typeof TIMING_PRESETS)[number];
      timeBankMs?: number;
    }>;
    /** 遊戲宣告的玩家資料欄位（SDK-06）；沒有宣告就是空陣列 */
    playerFields: Array<{ key: string; options: string[]; labelKey: string; hintKey: string }>;
    /** 遊戲宣告的統計鍵（SDK-07）；沒有宣告就是空陣列 */
    statKeys: Array<{ key: string; kind: 'category' | 'number'; labelKey: string }>;
    /** 該遊戲進行中的賽季（RATE-03b）；無積分局或未開季時為 null */
    season: { id: string; name: string } | null;
    /** 選用：遊戲專屬快捷短語鍵（CHAT-02a） */
    quickPhrases?: string[];
    /** 外接遊戲（EXT-01）：玩家頁面網址與自帶的繁中、英文字串；託管遊戲是 null */
    external: { playUrl: string; messages: { 'zh-TW': Record<string, string>; en: Record<string, string> } } | null;
  }>;
}

export interface MeResponse {
  user: UserPublic & {
    role: 'user' | 'admin';
    emailVerified: boolean;
    credentials: Array<'password' | 'google' | 'discord'>;
    /** 申請中、仍有效的 Email 註冊（ID-04、ID-04r）；沒有申請中的註冊，或申請被帳號信件上限擋下且沒有先前的有效申請時是 null */
    pendingEmail: string | null;
    /** 玩家資料 `{ [遊戲 id]: { [欄位鍵]: 選項 } }`，只含目前宣告的欄位；只有本人看得到，不出現在 UserPublic、公開個人頁、排行榜與房間座位（ID-11b） */
    attributes: Record<string, Record<string, string>>;
  };
}

export interface LeaderboardRow {
  rank: number;
  userId: string;
  name: string;
  score: number;
  games: number;
  wins: number;
  mu: number;
  sigma: number;
}

/** 對局結束時通知玩家的一筆成就解鎖（ACH-10）；`nameKey` 是 i18n key（平台成就在前端，遊戲成就在遊戲前端） */
export interface AchievementNotice {
  achievementId: string;
  scope: 'platform' | 'game';
  gameId: string | null;
  nameKey: string;
  /** 解鎖的是第幾級（從 1 起）與該成就總共幾級 */
  tier: number;
  tiers: number;
}

/** 個人頁的一個成就（ACH-09）：目前進度與各級的解鎖；連續型的進度是目前的連續數 */
export interface ProfileAchievement {
  id: string;
  scope: 'platform' | 'game';
  gameId: string | null;
  nameKey: string;
  descriptionKey: string;
  progress: number;
  tiers: Array<{ threshold: number; unlockedAt: number | null; matchId: string | null }>;
}

export interface ProfileResponse {
  user: UserPublic;
  /** 不含作廢的對局（REPORT-08） */
  totals: { games: number; wins: number };
  /** 遊戲宣告的每個類別統計鍵、每個值的局數與勝場（RATE-08）；沒有宣告類別鍵的遊戲沒有分項 */
  byStat: Array<{ gameId: string; key: string; labelKey: string; values: Record<string, { games: number; wins: number }> }>;
  ratings: Array<{ ladderId: string; family: string; season: string; score: number; games: number; provisional: boolean }>;
  /** 目前載入的所有成就（含還沒有進度的）；定義已經不存在的成就不列出（ACH-11a） */
  achievements: ProfileAchievement[];
  /** 最近 20 場，含作廢的對局（`status` 為 `aborted`，沒有結果） */
  recent: Array<{
    matchId: string;
    gameId: string;
    rulesetId: string;
    endedAt: number | null;
    result: string | null;
    ranked: boolean;
    status: 'finished' | 'aborted';
    /** 平台有重播資料；外接對局由遊戲伺服器執行，平台沒有重播（EXT-10） */
    replayable: boolean;
  }>;
}

/** 自己暫存中的對局（REC-07） */
export interface SuspendedMatch {
  matchId: string;
  gameId: string;
  rulesetId: string;
  suspendedAt: number;
  /** 超過這個時間沒有續玩就作廢（MATCH-35） */
  expiresAt: number;
  reason: 'agreed' | 'abandoned';
  /** 同桌：真人與電腦；已離開房間的座位以電腦代打標示 */
  seats: Array<{ seat: number; name: string; userId: string | null; bot: 'easy' | 'normal' | 'hard' | null; left: boolean }>;
  /** 目前是否已有人開了續玩房（記憶體狀態，由伺服器補上） */
  roomId: string | null;
}

export interface ReplayResponse {
  /** 暫存與續玩的時間與原因（MATCH-38）；沒有暫存過是空陣列 */
  suspensions: Array<{ suspendedAt: number; resumedAt: number | null; reason: 'agreed' | 'abandoned' }>;
  matchId: string;
  gameId: string;
  rulesVersion: string;
  rulesetId: string;
  options: unknown;
  seatCount: number;
  /** base64，只在對局結束後提供（P-REC-02） */
  seed: string;
  seats: MatchSeatPublic[];
  /**
   * 開局時的座位快照，重算時傳給 `GameModule.setup` 的第 5 個參數（REC-06）。
   * 刻意與 `seats` 分開：公開座位資訊不含玩家資料，由遊戲自己決定怎麼公開。
   */
  seatInit: Array<{ attributes: Record<string, string>; meta?: Record<string, unknown> }>;
  commands: Array<{ version: number; seat: number; source: string; payload: unknown; at: number }>;
  outcome: unknown | null;
  status: string;
  /** 本局規則組的時間銀行上限（ms，MATCH-43）；省略時視為 60_000 */
  timeBankMs?: number;
}
