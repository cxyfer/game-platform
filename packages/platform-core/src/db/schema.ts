import type { Generated, Insertable, Kysely, Selectable, Transaction } from 'kysely';

/**
 * 邏輯模型（SPEC §12）。為了讓 SQLite 與 Postgres 共用同一份程式：
 * - id 一律是 text（UUID）
 * - 時間一律是 epoch 毫秒（bigint；Postgres 端在連線層轉回 number）
 * - 布林一律是 integer 0／1
 * - JSON 一律存成 text
 */
export interface UsersTable {
  id: string;
  display_name: string;
  kind: 'guest' | 'member';
  role: 'user' | 'admin';
  created_at: number;
  banned_at: number | null;
  /** 重設密碼時加 1；密碼登入發 session 前比對（ID-04j、design Decision 4a，migration 0008） */
  auth_epoch: Generated<number>;
}

/** 玩家在某款遊戲的資料欄位值（ID-11、ID-11a）；只有本人看得到，開局時快照進 match_seats.attributes */
export interface UserGameAttributesTable {
  user_id: string;
  game_id: string;
  key: string;
  value: string;
}

export interface CredentialsTable {
  id: string;
  user_id: string;
  type: 'password' | 'google' | 'discord';
  /** Email（小寫）或 provider 的穩定 user id */
  subject: string;
  secret_hash: string | null;
  verified_at: number | null;
  created_at: number;
}

export interface SessionsTable {
  token_hash: string;
  user_id: string;
  created_at: number;
  last_seen_at: number;
  expires_at: number;
  user_agent: string | null;
}

export interface EmailTokensTable {
  token_hash: string;
  user_id: string;
  purpose: 'verify' | 'reset' | 'register';
  /** verify、register：要驗證的 Email */
  subject: string;
  expires_at: number;
  used_at: number | null;
  /** register：申請時設定的密碼雜湊，完成驗證時才寫成憑證（design Decision 5，migration 0008）；其他用途為空 */
  secret_hash: string | null;
}

export interface RoomsTable {
  id: string;
  invite_code: string;
  host_user_id: string;
  game_id: string;
  ruleset_id: string;
  /** RoomSettings JSON */
  options: string;
  visibility: 'public' | 'private';
  ranked: number;
  state: 'waiting' | 'playing' | 'finished' | 'closed';
  created_at: number;
  updated_at: number;
}

export interface RoomSeatsTable {
  room_id: string;
  seat: number;
  user_id: string | null;
  bot_level: string | null;
  ready: number;
  /** 房間座位自訂資料 JSON（SDK 6.1，migration 0009）；未設定時為 null */
  meta: Generated<string | null>;
}

export interface MatchesTable {
  id: string;
  room_id: string;
  game_id: string;
  rules_version: string;
  ruleset_id: string;
  /** { settings, gameOptions } JSON */
  options: string;
  /** AES-256-GCM 加密後的 seed（base64） */
  seed: string;
  status: 'playing' | 'finished' | 'aborted' | 'paused' | 'suspended';
  ranked: number;
  /** 積分局開局時決定的天梯（REPORT-02a）；休閒局為 null */
  ladder_id: string | null;
  version: number;
  outcome: string | null;
  started_at: number;
  ended_at: number | null;
  /** 目前暫存的起算時間（MATCH-35）；不是暫存中的對局為 null */
  suspended_at: number | null;
}

export interface MatchSeatsTable {
  match_id: string;
  seat: number;
  user_id: string | null;
  bot_level: string | null;
  name: string;
  /** 舊欄位：變更 add-match-report 起不再寫入（結果以報告為準），只供從舊資料庫搬資料時保留 */
  result: string | null;
  /** 同上 */
  team: string | null;
  /** 同上 */
  stats: string | null;
  /** 開局時的玩家資料快照（REC-06）：JSON 物件，只含遊戲宣告過、玩家有設定的欄位；電腦與未設定為 {}。重播與重建只讀這一欄 */
  attributes: string;
  /** 開局時的座位自訂資料快照 JSON（SDK 6.1，migration 0009）；未設定時為 null */
  meta: Generated<string | null>;
}

export interface MatchCommandsTable {
  match_id: string;
  version: number;
  seat: number;
  /** auto＝伺服器自動略過（沒有合法回應，或玩家開了自動略過） */
  source: 'player' | 'bot' | 'timeout' | 'autopilot' | 'auto';
  command_id: string | null;
  payload: string;
  created_at: number;
}

export interface MatchSnapshotsTable {
  match_id: string;
  version: number;
  state: string;
}

export interface SeasonsTable {
  id: string;
  game_id: string;
  name: string;
  started_at: number;
  ended_at: number | null;
  active: number;
  /** 核可的規則組 family 清單 JSON（P-ROOM-06） */
  approved: string;
}

export interface LaddersTable {
  id: string;
  game_id: string;
  family: string;
  season_id: string;
}

export interface RatingsTable {
  user_id: string;
  ladder_id: string;
  mu: number;
  sigma: number;
  games: number;
  wins: number;
  updated_at: number;
}

export interface RatingEventsTable {
  /** 結算序號（REPORT-12）；0＝沒有對應報告的舊紀錄（REPORT-09a） */
  seq: number;
  /** 該玩家在這個天梯結算後的局數 */
  games_after: number;
  match_id: string;
  user_id: string;
  ladder_id: string;
  mu_before: number;
  sigma_before: number;
  mu_after: number;
  sigma_after: number;
  created_at: number;
}

/** 結算報告（REPORT-02～13）：`body` 是報告內容的穩定序列化 JSON，其他欄位是為了查詢而冗餘；永久保存，不設外鍵到 matches */
export interface MatchReportsTable {
  match_id: string;
  format: number;
  /** 結算序號：與 season_changes 共用同一個序列（REPORT-12、REPORT-13） */
  seq: number;
  settled_at: number;
  game_id: string;
  ranked: number;
  void: number;
  ladder_id: string | null;
  category: 'versus' | 'other';
  ended_at: number;
  body: string;
}

/** `body` 座位的投影，戰績查詢用（RATE-08） */
export interface ReportSeatsTable {
  match_id: string;
  seat: number;
  user_id: string | null;
  bot_level: string | null;
  result: 'win' | 'loss' | 'draw' | 'none';
  team: string | null;
  /** JSON 物件：統計鍵 → 值 */
  stats: string;
}

/** 換季紀錄（REPORT-13） */
export interface SeasonChangesTable {
  seq: number;
  game_id: string;
  from_season_id: string | null;
  to_season_id: string;
  at: number;
}

/** 計數器；`settlement` 是結算序號，更新它同時是結算交易的全域鎖（settlement.ts） */
export interface PlatformCountersTable {
  name: string;
  value: number;
}

/** 每位玩家每個成就的計數狀態（ACH-02）；`state` 是 `AchState` 的 JSON */
export interface AchievementProgressTable {
  user_id: string;
  /** 全平台識別字：`platform:<id>` 或 `<遊戲 id>:<id>`（ACH-01） */
  achievement_id: string;
  state: string;
  updated_seq: number;
}

/** 解鎖紀錄（ACH-07）：每一級一列；重算時與歷史取聯集，不撤銷（ACH-11a） */
export interface AchievementUnlocksTable {
  user_id: string;
  achievement_id: string;
  tier: number;
  match_id: string;
  seq: number;
  unlocked_at: number;
}

/** 成就的中繼資料；`fingerprint` 是目前成就定義的指紋（ACH-12） */
export interface AchievementMetaTable {
  name: string;
  value: string;
}

/** 每一次暫存與續玩（MATCH-38）；`left_seats` 與 `banks` 是續玩時要還原的狀態（MATCH-37） */
export interface MatchSuspensionsTable {
  id: string;
  match_id: string;
  suspended_at: number;
  reason: 'agreed' | 'abandoned';
  /** 續玩的時間；還沒續玩（或到期作廢）為 null */
  resumed_at: number | null;
  /** JSON：暫存時已離開房間的座位 `number[]` */
  left_seats: string;
  /** JSON：暫存時各座位剩餘的時間銀行（毫秒）`number[]` */
  banks: string;
}

/** 外接遊戲伺服器的對局（EXT-04）；狀態：starting → playing → finished／aborted，開局通知失敗是 failed */
export interface ExternalMatchesTable {
  id: string;
  room_id: string;
  game_id: string;
  /** 被指派的遊戲伺服器（REPORT-11） */
  server_id: string;
  rules_version: string;
  ruleset_id: string;
  /** canonical JSON */
  options: string;
  category: 'versus' | 'other';
  /** JSON：`[{ seat, userId, name }]` */
  seats: string;
  started_at: number;
  /** 這個時間之前沒有報告，平台就把對局作廢（EXT-09） */
  expires_at: number;
  status: 'starting' | 'playing' | 'finished' | 'aborted' | 'failed';
  ended_at: number | null;
}

export interface ChatMessagesTable {
  id: string;
  room_id: string;
  match_id: string | null;
  user_id: string;
  text: string | null;
  phrase: string | null;
  created_at: number;
}

export interface ReportsTable {
  id: string;
  reporter_id: string;
  target_user_id: string;
  match_id: string | null;
  message_id: string | null;
  reason: string;
  status: 'open' | 'resolved';
  created_at: number;
  handled_by: string | null;
}

export interface AuditLogTable {
  id: string;
  actor_id: string | null;
  action: string;
  detail: string;
  created_at: number;
}

export interface DB {
  users: UsersTable;
  user_game_attributes: UserGameAttributesTable;
  credentials: CredentialsTable;
  sessions: SessionsTable;
  email_tokens: EmailTokensTable;
  rooms: RoomsTable;
  room_seats: RoomSeatsTable;
  matches: MatchesTable;
  match_seats: MatchSeatsTable;
  match_commands: MatchCommandsTable;
  match_snapshots: MatchSnapshotsTable;
  match_suspensions: MatchSuspensionsTable;
  seasons: SeasonsTable;
  ladders: LaddersTable;
  ratings: RatingsTable;
  rating_events: RatingEventsTable;
  match_reports: MatchReportsTable;
  report_seats: ReportSeatsTable;
  season_changes: SeasonChangesTable;
  platform_counters: PlatformCountersTable;
  achievement_progress: AchievementProgressTable;
  achievement_unlocks: AchievementUnlocksTable;
  achievement_meta: AchievementMetaTable;
  external_matches: ExternalMatchesTable;
  chat_messages: ChatMessagesTable;
  reports: ReportsTable;
  audit_log: AuditLogTable;
}

export type Db = Kysely<DB>;
export type Tx = Transaction<DB>;
export type DbOrTx = Kysely<DB> | Transaction<DB>;
export type UserRow = Selectable<UsersTable>;
export type NewUser = Insertable<UsersTable>;
export type MatchRow = Selectable<MatchesTable>;
