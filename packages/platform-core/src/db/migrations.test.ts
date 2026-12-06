import Database from 'better-sqlite3';
import { Kysely, SqliteDialect, sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, migrate, tableInSearchPath } from './migrations';

const fresh = () => new Kysely<any>({ dialect: new SqliteDialect({ database: new Database(':memory:') }) });
const columns = async (db: Kysely<any>, table: string) =>
  (await sql<{ name: string }>`select name from pragma_table_info(${table})`.execute(db)).rows.map((r) => r.name);

const upTo = async (db: Kysely<any>, names: string[]) => {
  const subset = Object.fromEntries(names.map((n) => [n, MIGRATIONS[n]!]));
  const { error } = await new Migrator({ db, provider: { getMigrations: async () => subset } }).migrateToLatest();
  if (error) throw error;
};

describe('migration 0003_player_attributes（ID-11、REC-06）', () => {
  it('新增 user_game_attributes 與 match_seats.attributes，移除兩個 gender 欄', async () => {
    const db = fresh();
    await migrate(db);
    expect(await columns(db, 'user_game_attributes')).toEqual(['user_id', 'game_id', 'key', 'value']);
    expect(await columns(db, 'match_seats')).toContain('attributes');
    expect(await columns(db, 'match_seats')).not.toContain('gender');
    expect(await columns(db, 'users')).not.toContain('gender');
  });

  it('從只有 0001 的舊資料庫升級：既有的使用者與對局座位都保留，座位的 attributes 預設為空物件', async () => {
    const db = fresh();
    await upTo(db, ['0001_init']);
    await db.insertInto('users').values({ id: 'old', display_name: 'Old', kind: 'member', role: 'user', created_at: 1 }).execute();
    await db
      .insertInto('matches')
      .values({ id: 'm1', room_id: 'r', game_id: 'g', rules_version: '1', ruleset_id: 'g@1', options: '{}', seed: 's', status: 'finished', ranked: 0, version: 0, started_at: 1 })
      .execute();
    await db.insertInto('match_seats').values({ match_id: 'm1', seat: 0, user_id: 'old', name: 'Old' }).execute();

    await migrate(db);
    expect(await db.selectFrom('users').selectAll().where('id', '=', 'old').executeTakeFirstOrThrow()).toMatchObject({ display_name: 'Old' });
    expect(await db.selectFrom('match_seats').selectAll().where('match_id', '=', 'm1').executeTakeFirstOrThrow()).toMatchObject({ name: 'Old', attributes: '{}' });
    expect(await db.selectFrom('user_game_attributes').selectAll().execute()).toEqual([]);
    // 重複執行是 no-op
    await migrate(db);
  });

  it('從 0002 升級：users.gender 搬成 fogport 的屬性、match_seats.gender 轉成 attributes（有值、未設定、電腦座位）', async () => {
    const db = fresh();
    await upTo(db, ['0001_init', '0002_gender']);
    await db
      .insertInto('users')
      .values([
        { id: 'f', display_name: 'F', kind: 'guest', role: 'user', created_at: 1, gender: 'female' },
        { id: 'm', display_name: 'M', kind: 'member', role: 'user', created_at: 1, gender: 'male' },
        { id: 'n', display_name: 'N', kind: 'guest', role: 'user', created_at: 1 },
      ])
      .execute();
    await db
      .insertInto('matches')
      .values({ id: 'm1', room_id: 'r', game_id: 'fogport', rules_version: '1', ruleset_id: 'g@1', options: '{}', seed: 's', status: 'finished', ranked: 0, version: 0, started_at: 1 })
      .execute();
    await db
      .insertInto('match_seats')
      .values([
        { match_id: 'm1', seat: 0, user_id: 'f', name: 'F', gender: 'female' },
        { match_id: 'm1', seat: 1, user_id: 'n', name: 'N' },
        { match_id: 'm1', seat: 2, user_id: null, bot_level: 'easy', name: 'bot-1' },
      ])
      .execute();

    await migrate(db);
    const attrs = await db.selectFrom('user_game_attributes').select(['user_id', 'game_id', 'key', 'value']).orderBy('user_id').execute();
    expect(attrs).toEqual([
      { user_id: 'f', game_id: 'fogport', key: 'gender', value: 'female' },
      { user_id: 'm', game_id: 'fogport', key: 'gender', value: 'male' },
    ]);
    const seats = await db.selectFrom('match_seats').select(['seat', 'attributes']).where('match_id', '=', 'm1').orderBy('seat').execute();
    expect(seats.map((x) => JSON.parse(x.attributes))).toEqual([{ gender: 'female' }, {}, {}]);
  });

  it('down 還原 gender 欄與資料，並移除新結構', async () => {
    const db = fresh();
    const upTo3 = ['0001_init', '0002_gender', '0003_player_attributes'];
    await upTo(db, upTo3);
    await db.insertInto('users').values({ id: 'f', display_name: 'F', kind: 'guest', role: 'user', created_at: 1 }).execute();
    await db.insertInto('user_game_attributes').values([
      { user_id: 'f', game_id: 'fogport', key: 'gender', value: 'female' },
      { user_id: 'f', game_id: 'other', key: 'gender', value: 'male' },
    ]).execute();
    await db
      .insertInto('matches')
      .values({ id: 'm1', room_id: 'r', game_id: 'fogport', rules_version: '1', ruleset_id: 'g@1', options: '{}', seed: 's', status: 'finished', ranked: 0, version: 0, started_at: 1 })
      .execute();
    await db.insertInto('match_seats').values([
      { match_id: 'm1', seat: 0, user_id: 'f', name: 'F', attributes: '{"gender":"female"}' },
      { match_id: 'm1', seat: 1, user_id: null, bot_level: 'easy', name: 'bot-1', attributes: '{}' },
    ]).execute();

    // 0004 之後還有更新的 migration；這裡只退回 0003
    const subset = Object.fromEntries(upTo3.map((n) => [n, MIGRATIONS[n]!]));
    const migrator = new Migrator({ db, provider: { getMigrations: async () => subset } });
    const { error } = await migrator.migrateDown();
    expect(error).toBeUndefined();
    expect(await columns(db, 'match_seats')).not.toContain('attributes');
    expect(await columns(db, 'user_game_attributes')).toEqual([]);
    // 只有 fogport 的 gender 能還原，其他遊戲的欄位會被丟棄（見 design）
    expect((await db.selectFrom('users').select('gender').where('id', '=', 'f').executeTakeFirstOrThrow()).gender).toBe('female');
    const seats = await db.selectFrom('match_seats').select(['seat', 'gender']).orderBy('seat').execute();
    expect(seats.map((x) => x.gender)).toEqual(['female', null]);
  });
});

describe('migration 0004_match_reports（REPORT-06、REPORT-12、REPORT-13）', () => {
  it('新增報告、座位投影、換季紀錄與計數器，並在既有的表加欄位', async () => {
    const db = fresh();
    await migrate(db);
    expect(await columns(db, 'match_reports')).toEqual(['match_id', 'format', 'seq', 'settled_at', 'game_id', 'ranked', 'void', 'ladder_id', 'category', 'ended_at', 'body']);
    expect(await columns(db, 'report_seats')).toEqual(['match_id', 'seat', 'user_id', 'bot_level', 'result', 'team', 'stats']);
    expect(await columns(db, 'season_changes')).toEqual(['seq', 'game_id', 'from_season_id', 'to_season_id', 'at']);
    expect(await columns(db, 'platform_counters')).toEqual(['name', 'value']);
    expect(await columns(db, 'matches')).toContain('ladder_id');
    expect(await columns(db, 'rating_events')).toEqual(expect.arrayContaining(['seq', 'games_after']));
    // 計數器的初始列：結算序號從 0 起，第一份報告取得 1
    expect(await db.selectFrom('platform_counters').selectAll().execute()).toEqual([{ name: 'settlement', value: 0 }]);
  });

  it('報告不設外鍵到 matches（清除休閒局對局資料時報告要保留），結算序號唯一', async () => {
    const db = fresh();
    await migrate(db);
    const row = (id: string, seq: number) => ({ match_id: id, format: 1, seq, settled_at: 1, game_id: 'g', ranked: 0, void: 0, ladder_id: null, category: 'other', ended_at: 1, body: '{}' });
    // 沒有對應的 matches 列也可以寫入
    await db.insertInto('match_reports').values(row('ghost', 1)).execute();
    await expect(db.insertInto('match_reports').values(row('other', 1)).execute()).rejects.toThrow();
  });

  it('從 0003 升級：既有的積分紀錄與對局保留，seq、games_after 預設 0，ladder_id 為空', async () => {
    const db = fresh();
    await upTo(db, ['0001_init', '0002_gender', '0003_player_attributes']);
    await db.insertInto('users').values({ id: 'u', display_name: 'U', kind: 'member', role: 'user', created_at: 1 }).execute();
    await db
      .insertInto('matches')
      .values({ id: 'm1', room_id: 'r', game_id: 'g', rules_version: '1', ruleset_id: 'g@1', options: '{}', seed: 's', status: 'finished', ranked: 1, version: 0, started_at: 1 })
      .execute();
    await db.insertInto('rating_events').values({ match_id: 'm1', user_id: 'u', ladder_id: 'g:s1', mu_before: 25, sigma_before: 8, mu_after: 26, sigma_after: 7, created_at: 2 }).execute();

    await migrate(db);
    expect(await db.selectFrom('matches').select('ladder_id').where('id', '=', 'm1').executeTakeFirstOrThrow()).toEqual({ ladder_id: null });
    expect(await db.selectFrom('rating_events').selectAll().executeTakeFirstOrThrow()).toMatchObject({ match_id: 'm1', mu_after: 26, seq: 0, games_after: 0 });
    // 既有的 match_seats.result／team／stats 欄位保留（design 第 8 點：不刪除舊資料的唯一副本）
    expect(await columns(db, 'match_seats')).toEqual(expect.arrayContaining(['result', 'team', 'stats']));
    await migrate(db);
  });

  it('down 移除新增的表與欄位', async () => {
    const db = fresh();
    // 0005 之後還有更新的 migration；這裡只退回 0004
    const subset = Object.fromEntries(['0001_init', '0002_gender', '0003_player_attributes', '0004_match_reports'].map((n) => [n, MIGRATIONS[n]!]));
    await new Migrator({ db, provider: { getMigrations: async () => subset } }).migrateToLatest();
    const { error } = await new Migrator({ db, provider: { getMigrations: async () => subset } }).migrateDown();
    expect(error).toBeUndefined();
    expect(await columns(db, 'match_reports')).toEqual([]);
    expect(await columns(db, 'platform_counters')).toEqual([]);
    expect(await columns(db, 'matches')).not.toContain('ladder_id');
    expect(await columns(db, 'rating_events')).not.toContain('seq');
  });
});

describe('migration 0005_achievements（ACH-07、ACH-11a、ACH-12）', () => {
  it('新增進度、解鎖與中繼資料三張表；解鎖以（玩家、成就、級別）為主鍵', async () => {
    const db = fresh();
    await migrate(db);
    expect(await columns(db, 'achievement_progress')).toEqual(['user_id', 'achievement_id', 'state', 'updated_seq']);
    expect(await columns(db, 'achievement_unlocks')).toEqual(['user_id', 'achievement_id', 'tier', 'match_id', 'seq', 'unlocked_at']);
    expect(await columns(db, 'achievement_meta')).toEqual(['name', 'value']);
    await db.insertInto('users').values({ id: 'u', display_name: 'U', kind: 'member', role: 'user', created_at: 1 }).execute();
    const row = { user_id: 'u', achievement_id: 'platform:wins', tier: 1, match_id: 'm', seq: 1, unlocked_at: 1 };
    await db.insertInto('achievement_unlocks').values(row).execute();
    await expect(db.insertInto('achievement_unlocks').values(row).execute()).rejects.toThrow();
    await db.insertInto('achievement_unlocks').values({ ...row, tier: 2 }).execute();
  });

  it('down 會移除這三張表，不影響報告與積分', async () => {
    const db = fresh();
    // 0006 之後還有更新的 migration；這裡只退回 0005
    const subset = Object.fromEntries(['0001_init', '0002_gender', '0003_player_attributes', '0004_match_reports', '0005_achievements'].map((n) => [n, MIGRATIONS[n]!]));
    await new Migrator({ db, provider: { getMigrations: async () => subset } }).migrateToLatest();
    const migrator = new Migrator({ db, provider: { getMigrations: async () => subset } });
    const { error } = await migrator.migrateDown();
    expect(error).toBeUndefined();
    expect(await columns(db, 'achievement_unlocks')).toEqual([]);
    expect(await columns(db, 'match_reports')).toContain('match_id');
  });
});

describe('migration 0006_external_matches（EXT-04）', () => {
  it('新增外接對局表，狀態與到期時間可查；down 移除', async () => {
    const db = fresh();
    // 0007 之後還有更新的 migration；這裡只退回 0006
    const subset = Object.fromEntries(['0001_init', '0002_gender', '0003_player_attributes', '0004_match_reports', '0005_achievements', '0006_external_matches'].map((n) => [n, MIGRATIONS[n]!]));
    await new Migrator({ db, provider: { getMigrations: async () => subset } }).migrateToLatest();
    expect(await columns(db, 'external_matches')).toEqual(expect.arrayContaining(['id', 'room_id', 'game_id', 'server_id', 'rules_version', 'ruleset_id', 'options', 'category', 'seats', 'started_at', 'expires_at', 'status', 'ended_at']));
    const { error } = await new Migrator({ db, provider: { getMigrations: async () => subset } }).migrateDown();
    expect(error).toBeUndefined();
    expect(await columns(db, 'external_matches')).toEqual([]);
    expect(await columns(db, 'achievement_unlocks')).toContain('tier');
  });
});

describe('migration 0007_suspend_resume（MATCH-32～38）', () => {
  it('matches 多一個暫存起算時間（既有對局為空），新增暫存紀錄表；down 移除並保留其他資料', async () => {
    const db = fresh();
    const upTo = (names: string[]) => ({ getMigrations: async () => Object.fromEntries(names.map((n) => [n, MIGRATIONS[n]!])) });
    const before = ['0001_init', '0002_gender', '0003_player_attributes', '0004_match_reports', '0005_achievements', '0006_external_matches'];
    await new Migrator({ db, provider: upTo(before) }).migrateToLatest();
    await db.insertInto('matches').values({ id: 'm1', room_id: 'r', game_id: 'g', rules_version: '1', ruleset_id: 'g@1', options: '{}', seed: 's', status: 'playing', ranked: 0, version: 0, started_at: 1 }).execute();

    // 0008 之後還有更新的 migration；這裡只升到 0007 再退回 0007
    const through7 = [...before, '0007_suspend_resume'];
    await new Migrator({ db, provider: upTo(through7) }).migrateToLatest();
    expect(await columns(db, 'matches')).toContain('suspended_at');
    expect(await db.selectFrom('matches').select(['id', 'suspended_at']).executeTakeFirstOrThrow()).toEqual({ id: 'm1', suspended_at: null });
    expect(await columns(db, 'match_suspensions')).toEqual(['id', 'match_id', 'suspended_at', 'reason', 'resumed_at', 'left_seats', 'banks']);

    const { error } = await new Migrator({ db, provider: upTo(through7) }).migrateDown();
    expect(error).toBeUndefined();
    expect(await columns(db, 'match_suspensions')).toEqual([]);
    expect(await columns(db, 'matches')).not.toContain('suspended_at');
    expect(await db.selectFrom('matches').select('id').execute()).toEqual([{ id: 'm1' }]);
  });
});

describe('migration 0008_harden_login（ID-04b）', () => {
  const THROUGH_0007 = ['0001_init', '0002_gender', '0003_player_attributes', '0004_match_reports', '0005_achievements', '0006_external_matches', '0007_suspend_resume'];
  const USED_AT = 7;

  /** 升級前的資料：使用者 a 有三個已驗證的密碼憑證（其中兩個建立時間相同）、一個 Google 憑證與三個信件連結；b 是正常的會員 */
  const seed = async (db: Kysely<any>) => {
    await upTo(db, THROUGH_0007);
    await db.insertInto('users').values([
      { id: 'a', display_name: 'A', kind: 'member', role: 'user', created_at: 1 },
      { id: 'b', display_name: 'B', kind: 'member', role: 'user', created_at: 1 },
    ]).execute();
    const cred = (id: string, user_id: string, type: string, subject: string, created_at: number) =>
      ({ id, user_id, type, subject, secret_hash: type === 'password' ? 'h' : null, verified_at: 2, created_at });
    // 插入順序故意與預期保留的順序不同，避免 rowid 碰巧等於答案
    await db.insertInto('credentials').values([
      cred('a-late', 'a', 'password', 'late@example.com', 5),
      cred('a-z', 'a', 'password', 'z@example.com', 1),
      cred('a-m', 'a', 'password', 'm@example.com', 1),
      cred('a-google', 'a', 'google', 'g-123', 0),
      cred('b-pw', 'b', 'password', 'b@example.com', 1),
    ]).execute();
    await db.insertInto('email_tokens').values([
      { token_hash: 'a-verify', user_id: 'a', purpose: 'verify', subject: 'z@example.com', expires_at: 1e15, used_at: null },
      { token_hash: 'a-reset', user_id: 'a', purpose: 'reset', subject: 'm@example.com', expires_at: 1e15, used_at: null },
      { token_hash: 'a-used', user_id: 'a', purpose: 'verify', subject: 'm@example.com', expires_at: 1e15, used_at: USED_AT },
      { token_hash: 'b-verify', user_id: 'b', purpose: 'verify', subject: 'b@example.com', expires_at: 1e15, used_at: null },
    ]).execute();
  };

  /** 清理後的可比較狀態；used_at 取決於執行時間，只記錄是否被標成已使用 */
  const state = async (db: Kysely<any>) => ({
    credentials: await db.selectFrom('credentials').select(['id', 'user_id', 'type', 'subject', 'verified_at', 'created_at']).orderBy('id').execute(),
    tokens: (await db.selectFrom('email_tokens').select(['token_hash', 'used_at']).orderBy('token_hash').execute()).map((t) => ({
      token_hash: t.token_hash,
      used_at: t.used_at === null ? null : Number(t.used_at) === USED_AT ? USED_AT : 'marked',
    })),
  });

  const expected = {
    credentials: [
      // a：Google 憑證不受影響；密碼只留 created_at 最早、相同時 id 較小的 a-m，且變成未驗證
      { id: 'a-google', user_id: 'a', type: 'google', subject: 'g-123', verified_at: 2, created_at: 0 },
      { id: 'a-m', user_id: 'a', type: 'password', subject: 'm@example.com', verified_at: null, created_at: 1 },
      // b 只有一個密碼憑證，維持原樣
      { id: 'b-pw', user_id: 'b', type: 'password', subject: 'b@example.com', verified_at: 2, created_at: 1 },
    ],
    tokens: [
      { token_hash: 'a-reset', used_at: 'marked' },
      { token_hash: 'a-used', used_at: USED_AT },
      { token_hash: 'a-verify', used_at: 'marked' },
      { token_hash: 'b-verify', used_at: null },
    ],
  };

  it('[ID-04b] 升級前的重複密碼憑證：只留最早的且變成未驗證，未使用的連結失效，之後無法再插入第二個', async () => {
    const db = fresh();
    await seed(db);
    await migrate(db);
    expect(await state(db)).toEqual(expected);

    // 部分唯一索引：同一位使用者不能再有第二個密碼憑證
    const second = { id: 'a-2', user_id: 'a', type: 'password', subject: 'other@example.com', secret_hash: 'h', verified_at: null, created_at: 9 };
    await expect(db.insertInto('credentials').values(second).execute()).rejects.toThrow(/credentials\.user_id|credentials_user_password/);
    // 其他種類的憑證、其他使用者的密碼憑證不受限制
    await db.insertInto('credentials').values({ ...second, id: 'a-discord', type: 'discord', subject: 'd-1' }).execute();
    await db.insertInto('users').values({ id: 'c', display_name: 'C', kind: 'member', role: 'user', created_at: 1 }).execute();
    await db.insertInto('credentials').values({ ...second, id: 'c-pw', user_id: 'c' }).execute();
  });

  it('[ID-04b] 在第 1 步之後中斷，重跑的結果與一次跑完相同', async () => {
    const straight = fresh();
    await seed(straight);
    await migrate(straight);

    const db = fresh();
    await seed(db);
    // SQLite 不把 migration 包在交易裡：讓第 2 步（標記信件連結）失敗，模擬第 1 步之後中斷
    await sql`create trigger interrupt before update on email_tokens begin select raise(abort, 'interrupted'); end`.execute(db);
    await expect(migrate(db)).rejects.toThrow();
    // 第 1 步已經寫入：a 的密碼憑證都變成未驗證，但重複資料還在
    const halfway = await db.selectFrom('credentials').select(['id', 'verified_at']).where('user_id', '=', 'a').where('type', '=', 'password').orderBy('id').execute();
    expect(halfway).toEqual([
      { id: 'a-late', verified_at: null },
      { id: 'a-m', verified_at: null },
      { id: 'a-z', verified_at: null },
    ]);

    await sql`drop trigger interrupt`.execute(db);
    await migrate(db);
    expect(await state(db)).toEqual(await state(straight));
    expect(await state(db)).toEqual(expected);
    await expect(
      db.insertInto('credentials').values({ id: 'a-2', user_id: 'a', type: 'password', subject: 'x@example.com', secret_hash: 'h', verified_at: null, created_at: 9 }).execute(),
    ).rejects.toThrow();
  });

  it('檢查欄位只看 ALTER TABLE 實際會改到的那張表：Postgres 比對 current_schema()，SQLite 沒有 schema 只比對表名', () => {
    const t = (name: string, schema: string | undefined, cols: string[]) => ({ name, schema, isView: false, columns: cols.map((c) => ({ name: c })) });
    // 名稱排序較前的 schema aaa 也有 users（而且已經有 auth_epoch）：要選到 search_path 上的 app.users
    const pg = [t('users', 'aaa', ['id', 'auth_epoch']), t('users', 'app', ['id']), t('email_tokens', 'app', ['token_hash'])];
    expect(tableInSearchPath(pg, 'users', 'app')?.schema).toBe('app');
    expect(tableInSearchPath(pg, 'users', 'app')?.columns.map((c) => c.name)).toEqual(['id']);
    expect(tableInSearchPath(pg, 'email_tokens', 'aaa')).toBeUndefined();
    const lite = [t('users', undefined, ['id'])];
    expect(tableInSearchPath(lite, 'users', undefined)?.name).toBe('users');
    expect(tableInSearchPath(lite, 'credentials', undefined)).toBeUndefined();
  });

  it('新增 users.auth_epoch（既有使用者為 0）與 email_tokens.secret_hash（既有連結為空）', async () => {
    const db = fresh();
    await seed(db);
    await migrate(db);
    expect(await columns(db, 'users')).toContain('auth_epoch');
    expect(await columns(db, 'email_tokens')).toContain('secret_hash');
    expect((await db.selectFrom('users').select(['id', 'auth_epoch']).orderBy('id').execute()).map((u) => ({ ...u, auth_epoch: Number(u.auth_epoch) }))).toEqual([
      { id: 'a', auth_epoch: 0 },
      { id: 'b', auth_epoch: 0 },
    ]);
    expect(await db.selectFrom('email_tokens').select('secret_hash').distinct().execute()).toEqual([{ secret_hash: null }]);
    // 新使用者不指定也預設為 0
    await db.insertInto('users').values({ id: 'n', display_name: 'N', kind: 'guest', role: 'user', created_at: 1 }).execute();
    expect(Number((await db.selectFrom('users').select('auth_epoch').where('id', '=', 'n').executeTakeFirstOrThrow()).auth_epoch)).toBe(0);
  });

  it('[ID-04b] down 只刪除索引：刪掉的資料不還原、新欄位保留；之後再 up 仍正確', async () => {
    const db = fresh();
    await seed(db);
    const upTo8 = { getMigrations: async () => Object.fromEntries(Object.entries(MIGRATIONS).filter(([k]) => k <= '0008_harden_login')) };
    expect((await new Migrator({ db, provider: upTo8 }).migrateToLatest()).error).toBeUndefined();
    const { error } = await new Migrator({ db, provider: upTo8 }).migrateDown();
    expect(error).toBeUndefined();
    expect(await state(db)).toEqual(expected);
    expect(await columns(db, 'users')).toContain('auth_epoch');
    expect(await columns(db, 'email_tokens')).toContain('secret_hash');
    // 索引已移除，可以再插入第二個密碼憑證
    await db.insertInto('credentials').values({ id: 'a-2', user_id: 'a', type: 'password', subject: 'x@example.com', secret_hash: 'h', verified_at: 2, created_at: 9 }).execute();

    // 再升級一次：欄位已存在也不會失敗，新的重複資料一樣被清理
    expect((await new Migrator({ db, provider: upTo8 }).migrateToLatest()).error).toBeUndefined();
    expect((await db.selectFrom('credentials').select('id').where('user_id', '=', 'a').where('type', '=', 'password').execute()).map((c) => c.id)).toEqual(['a-m']);
  });
});

describe('migration 0009_seat_meta（SDK 6.1）', () => {
  it('adds nullable meta columns to room_seats and match_seats while preserving legacy null rows', async () => {
    const db = fresh();
    const upTo8 = { getMigrations: async () => Object.fromEntries(Object.entries(MIGRATIONS).filter(([k]) => k <= '0008_harden_login')) };
    expect((await new Migrator({ db, provider: upTo8 }).migrateToLatest()).error).toBeUndefined();
    await db.insertInto('users').values({ id: 'u1', display_name: 'U1', kind: 'guest', role: 'user', created_at: 1 }).execute();
    await db
      .insertInto('rooms')
      .values({ id: 'r1', invite_code: 'AAA', host_user_id: 'u1', game_id: 'sample', ruleset_id: 'sample/solo@1', options: '{}', visibility: 'public', ranked: 0, state: 'waiting', created_at: 1, updated_at: 1 })
      .execute();
    await db.insertInto('room_seats').values({ room_id: 'r1', seat: 0, user_id: 'u1', bot_level: null, ready: 0 }).execute();
    await db
      .insertInto('matches')
      .values({ id: 'm1', room_id: 'r1', game_id: 'sample', rules_version: '1', ruleset_id: 'sample/solo@1', options: '{}', seed: 'x', status: 'finished', ranked: 0, ladder_id: null, version: 0, outcome: null, started_at: 1, ended_at: 2, suspended_at: null })
      .execute();
    await db.insertInto('match_seats').values({ match_id: 'm1', seat: 0, user_id: 'u1', bot_level: null, name: 'U1', result: null, team: null, stats: null, attributes: '{}' }).execute();

    await migrate(db);
    expect(await columns(db, 'room_seats')).toContain('meta');
    expect(await columns(db, 'match_seats')).toContain('meta');
    const rs = await db.selectFrom('room_seats').select(['room_id', 'meta']).where('room_id', '=', 'r1').executeTakeFirstOrThrow();
    const ms = await db.selectFrom('match_seats').select(['match_id', 'meta']).where('match_id', '=', 'm1').executeTakeFirstOrThrow();
    expect(rs.meta).toBeNull();
    expect(ms.meta).toBeNull();
  });
});
