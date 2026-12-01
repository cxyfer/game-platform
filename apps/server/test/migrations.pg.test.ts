// Postgres 的 migration 選用測試（harden-login 0008）：只在設定 PG_TEST_URL 時執行，沒有設定時整組略過，不影響 CI。
// 例如：PG_TEST_URL=postgres://postgres:pw@127.0.0.1:5432/postgres pnpm vitest run apps/server/test/migrations.pg.test.ts
// 每次建立一個拋棄式資料庫（帳號要能 create database），結束時刪除。
import { randomUUID } from 'node:crypto';
import { MIGRATIONS, migrate } from '@platform/core';
import { sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { afterAll, describe, expect, it } from 'vitest';
import { openDb } from '../src/db';

const PG_URL = process.env.PG_TEST_URL;

/** 把 PG_TEST_URL 換成另一個資料庫，並可指定 search_path */
function urlFor(database: string, searchPath?: string): string {
  const u = new URL(PG_URL!);
  u.pathname = `/${database}`;
  const base = u.toString();
  return searchPath ? `${base}${base.includes('?') ? '&' : '?'}options=${encodeURIComponent(`-c search_path=${searchPath}`)}` : base;
}

describe.skipIf(!PG_URL)('Postgres：0008 的欄位檢查只看 search_path 上的表', () => {
  const database = `mig_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const admin = PG_URL ? openDb(PG_URL).db : null;

  afterAll(async () => {
    if (!admin) return;
    await sql.raw(`drop database if exists ${database}`).execute(admin);
    await admin.destroy();
  });

  it('同一個資料庫裡排序較前的 schema aaa 也有 users（已有 auth_epoch）：升級後 app.users 仍有 auth_epoch，down 之後再 up 也成功', async () => {
    await sql.raw(`create database ${database}`).execute(admin!);
    const setup = openDb(urlFor(database)).db;
    await sql.raw('create schema aaa; create schema app; create table aaa.users (id text, auth_epoch integer); create table aaa.email_tokens (token_hash text, secret_hash text)').execute(setup);
    await setup.destroy();
    const db = openDb(urlFor(database, 'app')).db;
    try {
      await migrate(db);
      const cols = async (table: string) =>
        (await sql<{ c: string }>`select column_name as c from information_schema.columns where table_schema = 'app' and table_name = ${table}`.execute(db)).rows.map((r) => r.c);
      expect(await cols('users')).toContain('auth_epoch');
      expect(await cols('email_tokens')).toContain('secret_hash');
      const { error } = await new Migrator({ db, provider: { getMigrations: async () => MIGRATIONS } }).migrateDown();
      expect(error).toBeUndefined();
      await migrate(db);
      expect(await cols('users')).toContain('auth_epoch');
    } finally {
      await db.destroy();
    }
  });
});
