// 測試工具：in-memory SQLite、假時鐘、記錄訊息的訂閱者。只給測試使用。
import type { ServerMsg, UserPublic } from '@platform/protocol';
import { sampleBots } from '@sample/bots';
import { sample } from '@sample/rules';
import Database from 'better-sqlite3';
import { Kysely, SqliteDialect } from 'kysely';
import { InlineBotRunner } from './bots';
import { migrate } from './db/migrations';
import type { DB, Db } from './db/schema';
import { PlayerAttributes } from './attributes';
import { Identity, type Mailer, type PasswordHasher } from './identity';
import { Lobby } from './lobby';
import type { MatchDeps, Subscriber } from './match/actor';
import { MatchManager } from './match/manager';
import type { PacingSpec } from './match/timing';
import { ensureSeason } from './rating';
import { GameRegistry } from './registry';
import { FakeClock, SeedCipher, silentLogger, uuid, sha256 } from './util';

export async function memoryDb(): Promise<Db> {
  const db = new Kysely<DB>({ dialect: new SqliteDialect({ database: new Database(':memory:') }) });
  await migrate(db);
  return db;
}

export function testRegistry(): GameRegistry {
  const r = new GameRegistry();
  r.register(sample, sampleBots);
  return r;
}

export const TEST_KEY = '00'.repeat(32);

/** 只給測試：用 sha256 代替 argon2 */
export const fakeHasher: PasswordHasher = {
  hash: async (p) => `sha256:${sha256(p)}`,
  verify: async (h, p) => h === `sha256:${sha256(p)}`,
};

export class OutboxMailer implements Mailer {
  sent: Array<{ to: string; subject: string; text: string }> = [];
  async send(to: string, subject: string, text: string) {
    this.sent.push({ to, subject, text });
  }
  lastToken(): string {
    const m = this.sent[this.sent.length - 1]!.text.match(/token=([^\s]+)/);
    return decodeURIComponent(m![1]!);
  }
}

export class Recorder implements Subscriber {
  id = uuid();
  msgs: ServerMsg[] = [];
  constructor(public userId: string | null) {}
  send(msg: ServerMsg) {
    this.msgs.push(structuredClone(msg));
  }
  of<T extends ServerMsg['type']>(type: T): Array<Extract<ServerMsg, { type: T }>> {
    return this.msgs.filter((m) => m.type === type) as Array<Extract<ServerMsg, { type: T }>>;
  }
  last<T extends ServerMsg['type']>(type: T): Extract<ServerMsg, { type: T }> | undefined {
    const xs = this.of(type);
    return xs[xs.length - 1];
  }
  clear() {
    this.msgs = [];
  }
}

export interface World {
  db: Db;
  clock: FakeClock;
  registry: GameRegistry;
  deps: MatchDeps;
  matches: MatchManager;
  identity: Identity;
  attributes: PlayerAttributes;
  lobby: Lobby;
  mailer: OutboxMailer;
  online: Set<string>;
}

export async function world(pacing: Partial<PacingSpec> = {}): Promise<World> {
  const db = await memoryDb();
  const clock = new FakeClock();
  const registry = testRegistry();
  let r = 0.5;
  const deps: MatchDeps = {
    db,
    registry,
    bots: new InlineBotRunner(registry),
    clock,
    log: silentLogger,
    cipher: new SeedCipher(TEST_KEY),
    pacing: { allBotStep: 0, ...pacing },
    random: () => (r = (r * 9301 + 49297) % 233280 / 233280),
  };
  const matches = new MatchManager(deps);
  const mailer = new OutboxMailer();
  const identity = new Identity(db, clock, fakeHasher, mailer, 'http://localhost:5173');
  const online = new Set<string>();
  const attributes = new PlayerAttributes(db, registry);
  const lobby = new Lobby({ db, registry, matches, identity, attributes, clock, log: silentLogger, isOnline: (u) => online.has(u) });
  await ensureSeason(db, 'sample', ['sample/solo', 'sample/teams'], clock.now());
  return { db, clock, registry, deps, matches, identity, attributes, lobby, mailer, online };
}

export async function guest(w: World): Promise<UserPublic> {
  const u = await w.identity.createGuest();
  return { id: u.id, name: u.display_name, kind: u.kind };
}

/** 建立已綁定 OAuth 的會員（可以玩積分局） */
export async function member(w: World, name: string): Promise<UserPublic> {
  const u = await w.identity.createGuest();
  await w.identity.oauthComplete(u, 'google', `g-${u.id}`, name, 'login');
  const row = await w.db.selectFrom('users').selectAll().where('id', '=', u.id).executeTakeFirstOrThrow();
  return { id: row.id, name: row.display_name, kind: row.kind };
}
