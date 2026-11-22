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
    await migrate(db);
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

    const migrator = new Migrator({ db, provider: { getMigrations: async () => MIGRATIONS } });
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
