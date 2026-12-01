// 測試工具：in-memory SQLite、假時鐘、記錄訊息的訂閱者。只給測試使用。
import type { MatchReport, ServerMsg, UserPublic } from '@platform/protocol';
import { sampleBots } from '@sample/bots';
import { sample } from '@sample/rules';
import Database from 'better-sqlite3';
import { Kysely, SqliteDialect } from 'kysely';
import { catalogOf } from './achievements';
import { loadExternalGames } from './external';
import { ExternalMatches } from './external-matches';
import { InlineBotRunner } from './bots';
import { migrate } from './db/migrations';
import type { DB, Db, UserRow } from './db/schema';
import { PlayerAttributes } from './attributes';
import { Identity, type Mailer, type PasswordHasher } from './identity';
import { Lobby } from './lobby';
import type { MatchDeps, Subscriber } from './match/actor';
import { MatchManager } from './match/manager';
import type { PacingSpec } from './match/timing';
import { ensureSeason, ladderFor } from './rating';
import { settleReport, type SettleContext } from './settlement';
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
    return tokenOf(this.sent[this.sent.length - 1]!.text);
  }
  /** 寄給某個收件人的信（Email 不分大小寫，依寄出順序） */
  to(email: string) {
    const e = email.trim().toLowerCase();
    return this.sent.filter((m) => m.to.toLowerCase() === e);
  }
  /** 某個收件人最後一封信裡的 token；沒收到信就丟錯 */
  tokenFor(email: string): string {
    const mails = this.to(email);
    if (!mails.length) throw new Error(`no mail sent to ${email}`);
    return tokenOf(mails[mails.length - 1]!.text);
  }
}

function tokenOf(text: string): string {
  const m = text.match(/token=([^\s]+)/);
  if (!m) throw new Error('no token in mail');
  return decodeURIComponent(m[1]!);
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

/** 外接遊戲的測試描述資料與密鑰 */
export const ARENA_SECRET = 'a'.repeat(40);
export const ARENA_DESCRIPTOR = {
  protocol: 1,
  id: 'arena',
  rulesVersion: '1',
  startUrl: 'https://arena.example/platform/start',
  playUrl: 'https://arena.example/play',
  secretEnv: 'EXT_SECRET_ARENA',
  rulesets: [{ id: 'arena/ffa@1', family: 'arena/ffa', nameKey: 'arena.ffa', seats: { min: 2, max: 4 } }],
  statKeys: [{ key: 'kills', kind: 'number', labelKey: 'arena.kills' }],
  achievements: [{ id: 'slayer', nameKey: 'arena.ach.slayer', descriptionKey: 'arena.ach.slayer.desc', categories: ['versus', 'other'], counter: { kind: 'sum', stat: 'kills' }, tiers: [10, 100] }],
  messages: {
    'zh-TW': { 'arena.ffa': '混戰', 'arena.kills': '擊倒', 'arena.ach.slayer': '殺手', 'arena.ach.slayer.desc': '累計擊倒' },
    en: { 'arena.ffa': 'Free for all', 'arena.kills': 'Kills', 'arena.ach.slayer': 'Slayer', 'arena.ach.slayer.desc': 'Total kills' },
  },
};

/** 假的外接遊戲伺服器：記錄收到的開局通知，回應由 `mode` 決定（HTTP 狀態、連線失敗、不回應直到被中止） */
export class FakeGameServer {
  calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  mode: number | 'error' | 'hang' = 204;
  fetch: typeof fetch = async (input, init) => {
    this.calls.push({ url: String(input), headers: { ...(init?.headers as Record<string, string>) }, body: String(init?.body ?? '') });
    if (this.mode === 'error') throw new Error('ECONNREFUSED');
    if (this.mode === 'hang') {
      await new Promise<never>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    }
    return new Response(null, { status: typeof this.mode === 'number' ? this.mode : 500 });
  };
}

/** 第二款外接遊戲：測試「別的已註冊伺服器不能替這場對局送報告」（REPORT-11） */
export const DUEL_SECRET = 'd'.repeat(40);
export const DUEL_DESCRIPTOR = {
  ...ARENA_DESCRIPTOR,
  id: 'duel',
  startUrl: 'https://duel.example/platform/start',
  playUrl: 'https://duel.example/play',
  secretEnv: 'EXT_SECRET_DUEL',
  rulesets: [{ id: 'duel/ffa@1', family: 'duel/ffa', nameKey: 'duel.ffa', seats: { min: 2, max: 4 } }],
  statKeys: [{ key: 'kills', kind: 'number', labelKey: 'duel.kills' }],
  achievements: [],
  messages: { 'zh-TW': { 'duel.ffa': '對決', 'duel.kills': '擊倒' }, en: { 'duel.ffa': 'Duel', 'duel.kills': 'Kills' } },
};

/** 把測試用的外接遊戲 arena（與選擇性的 duel）註冊到世界的註冊表 */
export function registerArena(w: World, opts: { duel?: boolean } = {}): void {
  const descriptors = opts.duel ? [ARENA_DESCRIPTOR, DUEL_DESCRIPTOR] : [ARENA_DESCRIPTOR];
  const games = loadExternalGames(descriptors, { env: { EXT_SECRET_ARENA: ARENA_SECRET, EXT_SECRET_DUEL: DUEL_SECRET }, reservedIds: new Set(['sample']), allowLocalhostHttp: false, log: silentLogger });
  for (const g of games) w.registry.registerExternal(g);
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
  external: ExternalMatches;
  gameServer: FakeGameServer;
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
  const gameServer = new FakeGameServer();
  const external = new ExternalMatches({ db, registry, clock, log: silentLogger, fetch: gameServer.fetch, startTimeoutMs: 5000, ttlMs: 24 * 3600_000 });
  const lobby = new Lobby({ db, registry, matches, external, identity, attributes, clock, log: silentLogger, isOnline: (u) => online.has(u) });
  await ensureSeason(db, 'sample', ['sample/solo', 'sample/teams'], clock.now());
  return { db, clock, registry, deps, matches, identity, attributes, lobby, mailer, online, external, gameServer };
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

/**
 * 建立「已驗證 Email 的會員」：訪客申請註冊 → 本人開啟驗證連結（ID-04，驗證完成才建立憑證並升級）。
 * 依賴已驗證會員的測試只用這個 helper，註冊流程再變時只改這裡。
 */
export async function verifiedEmailMember(w: World, email = 'ann@example.com', password = 'correct horse'): Promise<{ user: UserRow; email: string; password: string }> {
  const guestRow = await w.identity.createGuest();
  await w.identity.register(guestRow, email, password);
  await w.identity.verifyEmail(guestRow.id, w.mailer.tokenFor(email));
  const user = (await w.db.selectFrom('users').selectAll().where('id', '=', guestRow.id).executeTakeFirstOrThrow()) as UserRow;
  return { user, email: email.trim().toLowerCase(), password };
}

// ─── 結算報告的測試輔助 ───

export const SAMPLE_LADDER = { family: 'sample/solo', seasonId: 'sample:s1' };

export interface ReportSpec {
  matchId?: string;
  gameId?: string;
  ranked?: boolean;
  void?: boolean;
  /** 每個座位的結果；預設座位 0 勝、其餘負 */
  results?: Array<'win' | 'loss' | 'draw'>;
  teams?: string[];
  users: string[];
  stats?: Array<Record<string, string | number>>;
  endedAt?: number;
  ladder?: { family: string; seasonId: string };
}

/** 組一份合法的報告（休閒局或積分局、正常或作廢） */
export function makeReport(spec: ReportSpec): MatchReport {
  const voided = spec.void ?? false;
  return {
    format: 1,
    matchId: spec.matchId ?? 'm1',
    gameId: spec.gameId ?? 'sample',
    rulesVersion: '1',
    rulesetId: 'sample/solo@1',
    options: {},
    startedAt: 1000,
    endedAt: spec.endedAt ?? 2000,
    endReason: voided ? 'abandoned' : 'completed',
    ranked: spec.ranked ?? false,
    ladder: spec.ranked ? (spec.ladder ?? SAMPLE_LADDER) : null,
    category: spec.users.length >= 2 ? 'versus' : 'other',
    seats: spec.users.map((userId, seat) => ({
      seat,
      participant: { kind: 'user' as const, userId },
      result: voided ? ('none' as const) : (spec.results?.[seat] ?? (seat === 0 ? 'win' : 'loss')),
      team: voided ? null : (spec.teams?.[seat] ?? `p${seat}`),
      stats: spec.stats?.[seat] ?? { score: seat },
    })),
  };
}

export const settleCtx = (w: World): SettleContext => ({ now: w.clock.now(), statKeys: (gameId, rulesVersion) => w.registry.get(gameId, rulesVersion)?.module.statKeys, catalog: catalogOf(w.registry) });

/** 在自己的交易裡結算一份報告 */
export const settleNow = (w: World, report: unknown) => w.db.transaction().execute((tx) => settleReport(tx, report, settleCtx(w)));

/** 建立 n 位訪客，並確保驗證遊戲的天梯存在；回傳他們的 id */
export async function usersWithLadder(w: World, n: number): Promise<string[]> {
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push((await guest(w)).id);
  await ladderFor(w.db, 'sample', SAMPLE_LADDER.family, SAMPLE_LADDER.seasonId);
  return out;
}
