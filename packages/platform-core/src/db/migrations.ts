import { sql, type Kysely } from 'kysely';
import { Migrator, type Migration, type MigrationProvider } from 'kysely/migration';

/** 方言中立的 migration：只用 text、integer、bigint、double precision */
const m0001: Migration = {
  async up(db: Kysely<any>) {
    await db.schema
      .createTable('users')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('display_name', 'text', (c) => c.notNull())
      .addColumn('kind', 'text', (c) => c.notNull())
      .addColumn('role', 'text', (c) => c.notNull().defaultTo('user'))
      .addColumn('created_at', 'bigint', (c) => c.notNull())
      .addColumn('banned_at', 'bigint')
      .execute();

    await db.schema
      .createTable('credentials')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('user_id', 'text', (c) => c.notNull().references('users.id'))
      .addColumn('type', 'text', (c) => c.notNull())
      .addColumn('subject', 'text', (c) => c.notNull())
      .addColumn('secret_hash', 'text')
      .addColumn('verified_at', 'bigint')
      .addColumn('created_at', 'bigint', (c) => c.notNull())
      .addUniqueConstraint('credentials_type_subject', ['type', 'subject'])
      .execute();
    await db.schema.createIndex('credentials_user').on('credentials').column('user_id').execute();

    await db.schema
      .createTable('sessions')
      .addColumn('token_hash', 'text', (c) => c.primaryKey())
      .addColumn('user_id', 'text', (c) => c.notNull().references('users.id'))
      .addColumn('created_at', 'bigint', (c) => c.notNull())
      .addColumn('last_seen_at', 'bigint', (c) => c.notNull())
      .addColumn('expires_at', 'bigint', (c) => c.notNull())
      .addColumn('user_agent', 'text')
      .execute();
    await db.schema.createIndex('sessions_user').on('sessions').column('user_id').execute();

    await db.schema
      .createTable('email_tokens')
      .addColumn('token_hash', 'text', (c) => c.primaryKey())
      .addColumn('user_id', 'text', (c) => c.notNull().references('users.id'))
      .addColumn('purpose', 'text', (c) => c.notNull())
      .addColumn('subject', 'text', (c) => c.notNull())
      .addColumn('expires_at', 'bigint', (c) => c.notNull())
      .addColumn('used_at', 'bigint')
      .execute();

    await db.schema
      .createTable('rooms')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('invite_code', 'text', (c) => c.notNull())
      .addColumn('host_user_id', 'text', (c) => c.notNull())
      .addColumn('game_id', 'text', (c) => c.notNull())
      .addColumn('ruleset_id', 'text', (c) => c.notNull())
      .addColumn('options', 'text', (c) => c.notNull())
      .addColumn('visibility', 'text', (c) => c.notNull())
      .addColumn('ranked', 'integer', (c) => c.notNull())
      .addColumn('state', 'text', (c) => c.notNull())
      .addColumn('created_at', 'bigint', (c) => c.notNull())
      .addColumn('updated_at', 'bigint', (c) => c.notNull())
      .execute();
    await db.schema.createIndex('rooms_state').on('rooms').column('state').execute();

    await db.schema
      .createTable('room_seats')
      .addColumn('room_id', 'text', (c) => c.notNull().references('rooms.id'))
      .addColumn('seat', 'integer', (c) => c.notNull())
      .addColumn('user_id', 'text')
      .addColumn('bot_level', 'text')
      .addColumn('ready', 'integer', (c) => c.notNull())
      .addPrimaryKeyConstraint('room_seats_pk', ['room_id', 'seat'])
      .execute();

    await db.schema
      .createTable('matches')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('room_id', 'text', (c) => c.notNull())
      .addColumn('game_id', 'text', (c) => c.notNull())
      .addColumn('rules_version', 'text', (c) => c.notNull())
      .addColumn('ruleset_id', 'text', (c) => c.notNull())
      .addColumn('options', 'text', (c) => c.notNull())
      .addColumn('seed', 'text', (c) => c.notNull())
      .addColumn('status', 'text', (c) => c.notNull())
      .addColumn('ranked', 'integer', (c) => c.notNull())
      .addColumn('version', 'integer', (c) => c.notNull())
      .addColumn('outcome', 'text')
      .addColumn('started_at', 'bigint', (c) => c.notNull())
      .addColumn('ended_at', 'bigint')
      .execute();
    await db.schema.createIndex('matches_status').on('matches').column('status').execute();

    await db.schema
      .createTable('match_seats')
      .addColumn('match_id', 'text', (c) => c.notNull().references('matches.id'))
      .addColumn('seat', 'integer', (c) => c.notNull())
      .addColumn('user_id', 'text')
      .addColumn('bot_level', 'text')
      .addColumn('name', 'text', (c) => c.notNull())
      .addColumn('result', 'text')
      .addColumn('team', 'text')
      .addColumn('stats', 'text')
      .addPrimaryKeyConstraint('match_seats_pk', ['match_id', 'seat'])
      .execute();
    await db.schema.createIndex('match_seats_user').on('match_seats').column('user_id').execute();

    await db.schema
      .createTable('match_commands')
      .addColumn('match_id', 'text', (c) => c.notNull().references('matches.id'))
      .addColumn('version', 'integer', (c) => c.notNull())
      .addColumn('seat', 'integer', (c) => c.notNull())
      .addColumn('source', 'text', (c) => c.notNull())
      .addColumn('command_id', 'text')
      .addColumn('payload', 'text', (c) => c.notNull())
      .addColumn('created_at', 'bigint', (c) => c.notNull())
      .addPrimaryKeyConstraint('match_commands_pk', ['match_id', 'version'])
      .execute();
    await db.schema
      .createIndex('match_commands_cid')
      .on('match_commands')
      .columns(['match_id', 'command_id'])
      .unique()
      .execute();

    await db.schema
      .createTable('match_snapshots')
      .addColumn('match_id', 'text', (c) => c.notNull().references('matches.id'))
      .addColumn('version', 'integer', (c) => c.notNull())
      .addColumn('state', 'text', (c) => c.notNull())
      .addPrimaryKeyConstraint('match_snapshots_pk', ['match_id', 'version'])
      .execute();

    await db.schema
      .createTable('seasons')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('game_id', 'text', (c) => c.notNull())
      .addColumn('name', 'text', (c) => c.notNull())
      .addColumn('started_at', 'bigint', (c) => c.notNull())
      .addColumn('ended_at', 'bigint')
      .addColumn('active', 'integer', (c) => c.notNull())
      .addColumn('approved', 'text', (c) => c.notNull())
      .execute();

    await db.schema
      .createTable('ladders')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('game_id', 'text', (c) => c.notNull())
      .addColumn('family', 'text', (c) => c.notNull())
      .addColumn('season_id', 'text', (c) => c.notNull().references('seasons.id'))
      .execute();

    await db.schema
      .createTable('ratings')
      .addColumn('user_id', 'text', (c) => c.notNull().references('users.id'))
      .addColumn('ladder_id', 'text', (c) => c.notNull().references('ladders.id'))
      .addColumn('mu', 'double precision', (c) => c.notNull())
      .addColumn('sigma', 'double precision', (c) => c.notNull())
      .addColumn('games', 'integer', (c) => c.notNull())
      .addColumn('wins', 'integer', (c) => c.notNull())
      .addColumn('updated_at', 'bigint', (c) => c.notNull())
      .addPrimaryKeyConstraint('ratings_pk', ['user_id', 'ladder_id'])
      .execute();
    await db.schema.createIndex('ratings_ladder').on('ratings').column('ladder_id').execute();

    await db.schema
      .createTable('rating_events')
      .addColumn('match_id', 'text', (c) => c.notNull())
      .addColumn('user_id', 'text', (c) => c.notNull())
      .addColumn('ladder_id', 'text', (c) => c.notNull())
      .addColumn('mu_before', 'double precision', (c) => c.notNull())
      .addColumn('sigma_before', 'double precision', (c) => c.notNull())
      .addColumn('mu_after', 'double precision', (c) => c.notNull())
      .addColumn('sigma_after', 'double precision', (c) => c.notNull())
      .addColumn('created_at', 'bigint', (c) => c.notNull())
      .addPrimaryKeyConstraint('rating_events_pk', ['match_id', 'user_id'])
      .execute();

    await db.schema
      .createTable('chat_messages')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('room_id', 'text', (c) => c.notNull())
      .addColumn('match_id', 'text')
      .addColumn('user_id', 'text', (c) => c.notNull())
      .addColumn('text', 'text')
      .addColumn('phrase', 'text')
      .addColumn('created_at', 'bigint', (c) => c.notNull())
      .execute();

    await db.schema
      .createTable('reports')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('reporter_id', 'text', (c) => c.notNull())
      .addColumn('target_user_id', 'text', (c) => c.notNull())
      .addColumn('match_id', 'text')
      .addColumn('message_id', 'text')
      .addColumn('reason', 'text', (c) => c.notNull())
      .addColumn('status', 'text', (c) => c.notNull())
      .addColumn('created_at', 'bigint', (c) => c.notNull())
      .addColumn('handled_by', 'text')
      .execute();

    await db.schema
      .createTable('audit_log')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('actor_id', 'text')
      .addColumn('action', 'text', (c) => c.notNull())
      .addColumn('detail', 'text', (c) => c.notNull())
      .addColumn('created_at', 'bigint', (c) => c.notNull())
      .execute();
  },
  async down(db: Kysely<any>) {
    for (const t of [
      'audit_log',
      'reports',
      'chat_messages',
      'rating_events',
      'ratings',
      'ladders',
      'seasons',
      'match_snapshots',
      'match_commands',
      'match_seats',
      'matches',
      'room_seats',
      'rooms',
      'email_tokens',
      'sessions',
      'credentials',
      'users',
    ])
      await db.schema.dropTable(t).execute();
  },
};

/**
 * 玩家性別（選填，P-ID-11、P-REC-06）：
 * - users.gender：目前的設定，訪客與會員都存在這一欄（訪客升級為會員時 user id 不變，所以會保留）
 * - match_seats.gender：開局時的快照，重播與狀態重建都只讀這一欄，之後改設定不影響已開始的對局
 * 兩欄都可為 null（未填、電腦座位、舊對局）。
 */
const m0002: Migration = {
  async up(db: Kysely<any>) {
    await db.schema.alterTable('users').addColumn('gender', 'text').execute();
    await db.schema.alterTable('match_seats').addColumn('gender', 'text').execute();
  },
  async down(db: Kysely<any>) {
    await db.schema.alterTable('match_seats').dropColumn('gender').execute();
    await db.schema.alterTable('users').dropColumn('gender').execute();
  },
};

/** 從 0002 搬資料時，舊的性別欄位對應到的遊戲 id（只在資料搬移用；平台其他地方不認識它） */
const LEGACY_GENDER_GAME = 'fogport';

/**
 * 玩家資料由遊戲宣告（ID-11、REC-06）：
 * - user_game_attributes：每位使用者在每款遊戲的欄位值（鍵 → 單一選項）；清除就是刪列
 * - match_seats.attributes：開局時的快照（JSON 文字，只含遊戲宣告過、玩家有設定的欄位），重播與重建只讀這一欄
 * 取代 0002 的 users.gender 與 match_seats.gender：舊的性別值搬成 fogport 的 gender 欄位。
 */
const m0003: Migration = {
  async up(db: Kysely<any>) {
    await db.schema
      .createTable('user_game_attributes')
      .addColumn('user_id', 'text', (c) => c.notNull().references('users.id'))
      .addColumn('game_id', 'text', (c) => c.notNull())
      .addColumn('key', 'text', (c) => c.notNull())
      .addColumn('value', 'text', (c) => c.notNull())
      .addPrimaryKeyConstraint('user_game_attributes_pk', ['user_id', 'game_id', 'key'])
      .execute();
    await db.schema.alterTable('match_seats').addColumn('attributes', 'text', (c) => c.notNull().defaultTo('{}')).execute();
    await sql`insert into user_game_attributes (user_id, game_id, "key", "value") select id, ${sql.lit(LEGACY_GENDER_GAME)}, 'gender', gender from users where gender is not null`.execute(db);
    // 性別只有 male／female 兩個值，直接拼 JSON 即可
    await sql`update match_seats set attributes = '{"gender":"' || gender || '"}' where gender is not null`.execute(db);
    await db.schema.alterTable('match_seats').dropColumn('gender').execute();
    await db.schema.alterTable('users').dropColumn('gender').execute();
  },
  async down(db: Kysely<any>) {
    await db.schema.alterTable('users').addColumn('gender', 'text').execute();
    await db.schema.alterTable('match_seats').addColumn('gender', 'text').execute();
    // 只有 fogport 的 gender 能還原；其他遊戲的欄位在 down 時會被丟棄
    await sql`update users set gender = (select a."value" from user_game_attributes a where a.user_id = users.id and a.game_id = ${sql.lit(LEGACY_GENDER_GAME)} and a."key" = 'gender')`.execute(db);
    const rows = await db.selectFrom('match_seats').select(['match_id', 'seat', 'attributes']).where('attributes', '!=', '{}').execute();
    for (const r of rows) {
      const gender = (JSON.parse(r.attributes) as Record<string, unknown>).gender;
      if (typeof gender === 'string') await db.updateTable('match_seats').set({ gender }).where('match_id', '=', r.match_id).where('seat', '=', r.seat).execute();
    }
    await db.schema.alterTable('match_seats').dropColumn('attributes').execute();
    await db.schema.dropTable('user_game_attributes').execute();
  },
};

/**
 * 結算報告（ADR-0003、REPORT-02～13）：
 * - match_reports：每場對局一份報告；`body` 是報告內容的穩定序列化 JSON（真正的來源），其他欄位是為了查詢而冗餘。
 *   **不設外鍵到 matches**：休閒局的對局資料 90 天後會被清除，報告要永久保存（REC-05a）。
 * - report_seats：`body` 座位的投影，讓「某位玩家的戰績」可以用索引查；與 body 在同一個交易寫入。
 * - season_changes：換季紀錄，與報告共用結算序號（REPORT-13）。
 * - platform_counters：結算序號的計數器；同時是結算交易的全域鎖（見 settlement.ts）。
 * - matches.ladder_id：積分局開局時決定的天梯（REPORT-02a）；rating_events 加結算序號與結算後局數。
 * match_seats.result／team／stats 不再寫入，但不刪除：從舊資料庫搬來的資料裡，那是舊對局結果的唯一副本（design 第 8 點）。
 */
const m0004: Migration = {
  async up(db: Kysely<any>) {
    await db.schema
      .createTable('match_reports')
      .addColumn('match_id', 'text', (c) => c.primaryKey())
      .addColumn('format', 'integer', (c) => c.notNull())
      .addColumn('seq', 'bigint', (c) => c.notNull())
      .addColumn('settled_at', 'bigint', (c) => c.notNull())
      .addColumn('game_id', 'text', (c) => c.notNull())
      .addColumn('ranked', 'integer', (c) => c.notNull())
      .addColumn('void', 'integer', (c) => c.notNull())
      .addColumn('ladder_id', 'text')
      .addColumn('category', 'text', (c) => c.notNull())
      .addColumn('ended_at', 'bigint', (c) => c.notNull())
      .addColumn('body', 'text', (c) => c.notNull())
      .addUniqueConstraint('match_reports_seq', ['seq'])
      .execute();

    await db.schema
      .createTable('report_seats')
      .addColumn('match_id', 'text', (c) => c.notNull())
      .addColumn('seat', 'integer', (c) => c.notNull())
      .addColumn('user_id', 'text')
      .addColumn('bot_level', 'text')
      .addColumn('result', 'text', (c) => c.notNull())
      .addColumn('team', 'text')
      .addColumn('stats', 'text', (c) => c.notNull())
      .addPrimaryKeyConstraint('report_seats_pk', ['match_id', 'seat'])
      .execute();
    await db.schema.createIndex('report_seats_user').on('report_seats').column('user_id').execute();

    await db.schema
      .createTable('season_changes')
      .addColumn('seq', 'bigint', (c) => c.primaryKey())
      .addColumn('game_id', 'text', (c) => c.notNull())
      .addColumn('from_season_id', 'text')
      .addColumn('to_season_id', 'text', (c) => c.notNull())
      .addColumn('at', 'bigint', (c) => c.notNull())
      .execute();

    await db.schema
      .createTable('platform_counters')
      .addColumn('name', 'text', (c) => c.primaryKey())
      .addColumn('value', 'bigint', (c) => c.notNull())
      .execute();
    await db.insertInto('platform_counters').values({ name: 'settlement', value: 0 }).execute();

    await db.schema.alterTable('matches').addColumn('ladder_id', 'text').execute();
    await db.schema.alterTable('rating_events').addColumn('seq', 'bigint', (c) => c.notNull().defaultTo(0)).execute();
    await db.schema.alterTable('rating_events').addColumn('games_after', 'integer', (c) => c.notNull().defaultTo(0)).execute();
  },
  async down(db: Kysely<any>) {
    await db.schema.alterTable('rating_events').dropColumn('games_after').execute();
    await db.schema.alterTable('rating_events').dropColumn('seq').execute();
    await db.schema.alterTable('matches').dropColumn('ladder_id').execute();
    await db.schema.dropTable('platform_counters').execute();
    await db.schema.dropTable('season_changes').execute();
    await db.schema.dropTable('report_seats').execute();
    await db.schema.dropTable('match_reports').execute();
  },
};

/**
 * 0005：成就（ACH-01～14）。
 * `achievement_progress`＝每位玩家每個成就的計數狀態；`achievement_unlocks`＝解鎖紀錄（每一級一列，不能只靠報告重建，ACH-11a）；
 * `achievement_meta`＝目前成就定義的指紋（ACH-12）。不設外鍵：報告的座位也不對 `users` 設外鍵（外接報告可能帶平台還不認識的玩家 id，結算不能因此失敗）；休閒局的對局資料會被清除，報告與解鎖要保留。
 */
const m0005: Migration = {
  async up(db: Kysely<any>) {
    await db.schema
      .createTable('achievement_progress')
      .addColumn('user_id', 'text', (c) => c.notNull())
      .addColumn('achievement_id', 'text', (c) => c.notNull())
      .addColumn('state', 'text', (c) => c.notNull())
      .addColumn('updated_seq', 'bigint', (c) => c.notNull())
      .addPrimaryKeyConstraint('achievement_progress_pk', ['user_id', 'achievement_id'])
      .execute();

    await db.schema
      .createTable('achievement_unlocks')
      .addColumn('user_id', 'text', (c) => c.notNull())
      .addColumn('achievement_id', 'text', (c) => c.notNull())
      .addColumn('tier', 'integer', (c) => c.notNull())
      .addColumn('match_id', 'text', (c) => c.notNull())
      .addColumn('seq', 'bigint', (c) => c.notNull())
      .addColumn('unlocked_at', 'bigint', (c) => c.notNull())
      .addPrimaryKeyConstraint('achievement_unlocks_pk', ['user_id', 'achievement_id', 'tier'])
      .execute();
    await db.schema.createIndex('achievement_unlocks_match').on('achievement_unlocks').column('match_id').execute();

    await db.schema
      .createTable('achievement_meta')
      .addColumn('name', 'text', (c) => c.primaryKey())
      .addColumn('value', 'text', (c) => c.notNull())
      .execute();
  },
  async down(db: Kysely<any>) {
    await db.schema.dropTable('achievement_meta').execute();
    await db.schema.dropTable('achievement_unlocks').execute();
    await db.schema.dropTable('achievement_progress').execute();
  },
};

/**
 * 0006：外接遊戲伺服器的對局（EXT-04）。不放進 `matches`：那張表會被重啟恢復（為每個進行中的列建立 actor）、
 * `seed` 不可為空、重播與清除流程都假設有指令日誌。座位名單在開局時就固定（外接遊戲沒有電腦座位），
 * 報告送入時要與它完全一致（REPORT-11a）；`options` 是 canonical JSON，可以直接比對。
 */
const m0006: Migration = {
  async up(db: Kysely<any>) {
    await db.schema
      .createTable('external_matches')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('room_id', 'text', (c) => c.notNull())
      .addColumn('game_id', 'text', (c) => c.notNull())
      .addColumn('server_id', 'text', (c) => c.notNull())
      .addColumn('rules_version', 'text', (c) => c.notNull())
      .addColumn('ruleset_id', 'text', (c) => c.notNull())
      .addColumn('options', 'text', (c) => c.notNull())
      .addColumn('category', 'text', (c) => c.notNull())
      .addColumn('seats', 'text', (c) => c.notNull())
      .addColumn('started_at', 'bigint', (c) => c.notNull())
      .addColumn('expires_at', 'bigint', (c) => c.notNull())
      .addColumn('status', 'text', (c) => c.notNull())
      .addColumn('ended_at', 'bigint')
      .execute();
    await db.schema.createIndex('external_matches_status').on('external_matches').columns(['status', 'expires_at']).execute();
  },
  async down(db: Kysely<any>) {
    await db.schema.dropTable('external_matches').execute();
  },
};

/**
 * 0007：暫存續玩（MATCH-32～38）。`matches.suspended_at` 是目前暫存的起算時間（保存期限從這裡算，MATCH-35），
 * 不是暫存的人沒有值；`match_suspensions` 是每一次暫存與續玩的紀錄（MATCH-38），同時保存續玩要還原的東西：
 * 暫存時已離開房間的座位（續玩後維持電腦代打）與各座位剩餘的時間銀行（MATCH-37）。
 */
const m0007: Migration = {
  async up(db: Kysely<any>) {
    await db.schema.alterTable('matches').addColumn('suspended_at', 'bigint').execute();
    await db.schema
      .createTable('match_suspensions')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('match_id', 'text', (c) => c.notNull())
      .addColumn('suspended_at', 'bigint', (c) => c.notNull())
      .addColumn('reason', 'text', (c) => c.notNull())
      .addColumn('resumed_at', 'bigint')
      .addColumn('left_seats', 'text', (c) => c.notNull())
      .addColumn('banks', 'text', (c) => c.notNull())
      .execute();
    await db.schema.createIndex('match_suspensions_match').on('match_suspensions').columns(['match_id', 'suspended_at']).execute();
    await db.schema.createIndex('matches_suspended').on('matches').columns(['status', 'suspended_at']).execute();
  },
  async down(db: Kysely<any>) {
    await db.schema.dropIndex('matches_suspended').execute();
    await db.schema.dropTable('match_suspensions').execute();
    await db.schema.alterTable('matches').dropColumn('suspended_at').execute();
  },
};

/**
 * 從 introspection 的結果找出不帶 schema 名稱的 ALTER TABLE 會改到的那張表。
 * Postgres 的 introspection 會列出所有可用 schema 的同名表（依 schema 名稱排序），只取 `current_schema()` 那張；
 * SQLite 沒有 schema（`schema` 為 undefined），只比對表名。
 */
export function tableInSearchPath<T extends { name: string; schema?: string }>(tables: readonly T[], table: string, currentSchema: string | undefined): T | undefined {
  return tables.find((t) => t.name === table && (t.schema === undefined || t.schema === currentSchema));
}

/** 欄位不存在才新增。不用 try/catch：Postgres 的 migration 在交易裡，失敗的語句會讓整個交易作廢 */
async function addColumnIfMissing(db: Kysely<any>, table: string, column: string, add: () => Promise<unknown>): Promise<void> {
  const tables = await db.introspection.getTables();
  const current = tables.some((t) => t.schema !== undefined)
    ? (await sql<{ s: string }>`select current_schema() as s`.execute(db)).rows[0]?.s
    : undefined;
  const meta = tableInSearchPath(tables, table, current);
  if (!meta) throw new Error(`table ${table} not found`);
  if (!meta.columns.some((c) => c.name === column)) await add();
}

/**
 * 0008：登入強化（ID-04b、design Decision 1、2、4a、5）。
 * - `users.auth_epoch`：重設密碼時遞增，密碼登入發 session 前比對（Decision 4a）。
 * - `email_tokens.secret_hash`：註冊驗證連結的密碼雜湊（Decision 5）；`purpose` 多一種 `register`（text 欄位，不需改結構）。
 * - 清理「同一位使用者有多個密碼憑證」的既有資料，再建立部分唯一索引 `credentials_user_password`。
 *
 * SQLite 上 Kysely 不把 migration 包在交易裡，中途中斷後會從頭重跑，所以每一步都必須可重跑：
 * 新增欄位前先檢查是否存在；清理的每一步都只針對「此刻密碼憑證超過一個的使用者」，
 * 第 3 步完成後就沒有重複，前兩步重跑也不會再碰到任何人；索引用 if not exists。
 */
const m0008: Migration = {
  async up(db: Kysely<any>) {
    await addColumnIfMissing(db, 'users', 'auth_epoch', () =>
      db.schema.alterTable('users').addColumn('auth_epoch', 'integer', (c) => c.notNull().defaultTo(0)).execute(),
    );
    await addColumnIfMissing(db, 'email_tokens', 'secret_hash', () => db.schema.alterTable('email_tokens').addColumn('secret_hash', 'text').execute());

    // 密碼憑證超過一個的使用者；每一步都重新計算
    const duplicated = () =>
      db.selectFrom('credentials').select('user_id').where('type', '=', 'password').groupBy('user_id').having((eb) => eb.fn.countAll(), '>', 1);

    // 1. 這些使用者所有的密碼憑證都變成未驗證（無法分辨哪個屬於帳號主人）
    await db.updateTable('credentials').set({ verified_at: null }).where('type', '=', 'password').where('user_id', 'in', duplicated()).execute();

    // 2. 這些使用者尚未使用的信件連結都標成已使用
    await db.updateTable('email_tokens').set({ used_at: Date.now() }).where('used_at', 'is', null).where('user_id', 'in', duplicated()).execute();

    // 3. 每位只保留 created_at 最早的密碼憑證（相同時 id 較小者），刪除其餘的
    await db
      .deleteFrom('credentials')
      .where('type', '=', 'password')
      .where(({ exists, selectFrom }) =>
        exists(
          selectFrom('credentials as o')
            .select(sql`1`.as('one'))
            .where('o.type', '=', 'password')
            .whereRef('o.user_id', '=', 'credentials.user_id')
            .where((eb) =>
              eb.or([
                eb('o.created_at', '<', eb.ref('credentials.created_at')),
                eb.and([eb('o.created_at', '=', eb.ref('credentials.created_at')), eb('o.id', '<', eb.ref('credentials.id'))]),
              ]),
            ),
        ),
      )
      .execute();

    // 4. 一位使用者最多一個密碼憑證（Decision 1）；條件寫成字面值，Postgres 的 DDL 不接受參數
    await db.schema
      .createIndex('credentials_user_password')
      .ifNotExists()
      .unique()
      .on('credentials')
      .column('user_id')
      .where(sql.ref('type'), '=', sql.lit('password'))
      .execute();
  },
  async down(db: Kysely<any>) {
    // 只刪除索引；刪掉的憑證不還原，新增的欄位保留（design Decision 2）
    await db.schema.dropIndex('credentials_user_password').ifExists().execute();
  },
};

/**
 * 0009：座位自訂資料（SDK 6.1）
 * - room_seats.meta：等待房中每個座位的自訂資料（nullable text JSON）
 * - match_seats.meta：開局快照的座位自訂資料（nullable text JSON）；舊資料庫既有列為 null，視為 undefined
 */
const m0009: Migration = {
  async up(db: Kysely<any>) {
    await addColumnIfMissing(db, 'room_seats', 'meta', () => db.schema.alterTable('room_seats').addColumn('meta', 'text').execute());
    await addColumnIfMissing(db, 'match_seats', 'meta', () => db.schema.alterTable('match_seats').addColumn('meta', 'text').execute());
  },
  async down() {
    // 保留欄位，避免 SQLite 舊版或既有資料遺失
  },
};

export const MIGRATIONS: Record<string, Migration> = { '0001_init': m0001, '0002_gender': m0002, '0003_player_attributes': m0003, '0004_match_reports': m0004, '0005_achievements': m0005, '0006_external_matches': m0006, '0007_suspend_resume': m0007, '0008_harden_login': m0008, '0009_seat_meta': m0009 };

class InlineProvider implements MigrationProvider {
  async getMigrations() {
    return MIGRATIONS;
  }
}

export async function migrate(db: Kysely<any>): Promise<void> {
  const migrator = new Migrator({ db, provider: new InlineProvider() });
  const { error, results } = await migrator.migrateToLatest();
  for (const r of results ?? []) if (r.status === 'Error') throw new Error(`migration ${r.migrationName} failed`);
  if (error) throw error;
}
