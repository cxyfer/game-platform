import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { DB, Db } from '@platform/core';
import Database from 'better-sqlite3';
import { Kysely, PostgresDialect, SqliteDialect } from 'kysely';
import pg from 'pg';

export type DbKind = 'sqlite' | 'postgres';

export function dbKind(url: string): DbKind {
  return /^postgres(ql)?:\/\//.test(url) ? 'postgres' : 'sqlite';
}

/** 依 DATABASE_URL 建立 Kysely；兩種資料庫共用同一份 migration（D-PLAT-12） */
export function openDb(url: string): { db: Db; kind: DbKind } {
  if (dbKind(url) === 'postgres') {
    // int8（bigint）預設回傳字串；時間戳都在安全整數範圍內，直接轉成 number
    pg.types.setTypeParser(20, (v) => Number(v));
    // double precision 已經是 number；numeric 不使用
    const pool = new pg.Pool({ connectionString: url, max: 10 });
    return { db: new Kysely<DB>({ dialect: new PostgresDialect({ pool }) }), kind: 'postgres' };
  }
  const path = url.replace(/^sqlite:(\/\/)?/, '').replace(/^file:/, '');
  if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
  const sqlite = new Database(path === ':memory:' ? ':memory:' : resolve(path));
  // WAL：讀寫可以同時進行；NORMAL 在 WAL 下仍保證 commit 後當機不會遺失（P-NFR-02 以作業系統不當機為前提）
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  return { db: new Kysely<DB>({ dialect: new SqliteDialect({ database: sqlite }) }), kind: 'sqlite' };
}
