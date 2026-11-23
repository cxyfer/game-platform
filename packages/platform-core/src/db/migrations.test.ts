import Database from 'better-sqlite3';
import { Kysely, SqliteDialect, sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, migrate } from './migrations';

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

    await migrate(db);
    expect(await columns(db, 'matches')).toContain('suspended_at');
    expect(await db.selectFrom('matches').select(['id', 'suspended_at']).executeTakeFirstOrThrow()).toEqual({ id: 'm1', suspended_at: null });
    expect(await columns(db, 'match_suspensions')).toEqual(['id', 'match_id', 'suspended_at', 'reason', 'resumed_at', 'left_seats', 'banks']);

    const { error } = await new Migrator({ db, provider: { getMigrations: async () => MIGRATIONS } }).migrateDown();
    expect(error).toBeUndefined();
    expect(await columns(db, 'match_suspensions')).toEqual([]);
    expect(await columns(db, 'matches')).not.toContain('suspended_at');
    expect(await db.selectFrom('matches').select('id').execute()).toEqual([{ id: 'm1' }]);
  });
});
