import Database from 'better-sqlite3';
import { Kysely, SqliteDialect, sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, migrate } from './migrations';

const fresh = () => new Kysely<any>({ dialect: new SqliteDialect({ database: new Database(':memory:') }) });
const columns = async (db: Kysely<any>, table: string) =>
  (await sql<{ name: string }>`select name from pragma_table_info(${table})`.execute(db)).rows.map((r) => r.name);

describe('migration 0002_gender（P-ID-11、P-REC-06）', () => {
  it('新增 users.gender 與 match_seats.gender，可為 null', async () => {
    const db = fresh();
    await migrate(db);
    expect(await columns(db, 'users')).toContain('gender');
    expect(await columns(db, 'match_seats')).toContain('gender');
    await db.insertInto('users').values({ id: 'u1', display_name: 'Ann', kind: 'guest', role: 'user', created_at: 1 }).execute();
    expect((await db.selectFrom('users').select('gender').where('id', '=', 'u1').executeTakeFirstOrThrow()).gender).toBeNull();
    await db.updateTable('users').set({ gender: 'female' }).where('id', '=', 'u1').execute();
    expect((await db.selectFrom('users').select('gender').where('id', '=', 'u1').executeTakeFirstOrThrow()).gender).toBe('female');
  });

  it('從只有 0001 的舊資料庫升級：既有的使用者與對局座位都變成 null，資料不遺失', async () => {
    const db = fresh();
    await new Migrator({ db, provider: { getMigrations: async () => ({ '0001_init': MIGRATIONS['0001_init']! }) } }).migrateToLatest();
    expect(await columns(db, 'users')).not.toContain('gender');
    await db.insertInto('users').values({ id: 'old', display_name: 'Old', kind: 'member', role: 'user', created_at: 1 }).execute();
    await db
      .insertInto('matches')
      .values({ id: 'm1', room_id: 'r', game_id: 'g', rules_version: '1', ruleset_id: 'g@1', options: '{}', seed: 's', status: 'finished', ranked: 0, version: 0, started_at: 1 })
      .execute();
    await db.insertInto('match_seats').values({ match_id: 'm1', seat: 0, user_id: 'old', name: 'Old' }).execute();

    await migrate(db);
    const user = await db.selectFrom('users').selectAll().where('id', '=', 'old').executeTakeFirstOrThrow();
    expect(user).toMatchObject({ display_name: 'Old', gender: null });
    const seat = await db.selectFrom('match_seats').selectAll().where('match_id', '=', 'm1').executeTakeFirstOrThrow();
    expect(seat).toMatchObject({ name: 'Old', gender: null });
    // 重複執行是 no-op
    await migrate(db);
  });

  it('down 會移除兩個欄位', async () => {
    const db = fresh();
    await migrate(db);
    const migrator = new Migrator({ db, provider: { getMigrations: async () => MIGRATIONS } });
    const { error } = await migrator.migrateDown();
    expect(error).toBeUndefined();
    expect(await columns(db, 'users')).not.toContain('gender');
    expect(await columns(db, 'match_seats')).not.toContain('gender');
  });
});
