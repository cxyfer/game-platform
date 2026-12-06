import { existsSync, readFileSync } from 'node:fs';
import { createServer, STATUS_CODES, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { resolve } from 'node:path';
import { getRequestListener, type HttpBindings } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import {
  ensureSeason,
  fileReport,
  Hub,
  Identity,
  AttributeError,
  publicPlayerFields,
  publicStatKeys,
  IdentityError,
  InlineBotRunner,
  jsonLogger,
  leaderboard,
  listReports,
  Lobby,
  LobbyError,
  PlayerAttributes,
  LoginThrottle,
  MailLimiter,
  MatchManager,
  migrate,
  nextSeason,
  recomputeRatings,
  loadExternalGames,
  ensureAchievements,
  authenticate,
  ExternalError,
  ExternalMatches,
  catalogOf,
  RecomputeError,
  profileOf,
  suspendedOf,
  publicUser,
  purgeOldMatches,
  RateLimiter,
  rateLimitKey,
  realClock,
  replayOf,
  SeedCipher,
  SESSION_TTL_MS,
  setBanned,
  sha256,
  type BotRunner,
  type Clock,
  type Connection,
  type Db,
  type Logger,
  type Mailer,
  type PacingSpec,
  type PasswordHasher,
  type UserRow,
} from '@platform/core';
import { createRoomBody, credentialsBody, id as idSchema, oauthStartBody, patchMeBody, reportBody, type OAuthStartResponse, type PublicConfig, type ServerMsg } from '@platform/protocol';
import { safeNextPath } from '@platform/protocol/next';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { sql } from 'kysely';
import { WebSocketServer, type WebSocket } from 'ws';
import { z, type ZodType } from 'zod';
import { WorkerBotPool } from './bot-pool';
import { clientIp } from './client-ip';
import type { Config } from './config';
import { openDb } from './db';
import { buildRegistry, loadGames, type LoadedGame } from './games';
import { createOAuthProviders, generateCodeVerifier, generateState, type OAuthProviders, type Provider } from './oauth';
import { argon2Hasher, createMailer } from './services';

/** 打包時由 apps/server/build.mjs 從根 package.json 注入；開發／測試環境為 0.0.0-dev */
declare const __PLATFORM_VERSION__: string | undefined;
export const PLATFORM_VERSION = typeof __PLATFORM_VERSION__ === 'string' ? __PLATFORM_VERSION__ : '0.0.0-dev';

export interface ServerOptions {
  config: Config;
  log?: Logger;
  clock?: Clock;
  db?: Db;
  bots?: BotRunner;
  hasher?: PasswordHasher;
  /** undefined＝依設定建立；null＝停用 Email */
  mailer?: Mailer | null;
  oauth?: OAuthProviders;
  pacing?: Partial<PacingSpec>;
  /** 保存外接遊戲密鑰的環境變數；預設是 process.env */
  env?: Record<string, string | undefined>;
  /** 測試用：取代全域 fetch（開局通知） */
  fetch?: typeof fetch;
}

export interface PlatformServer {
  http: Server;
  app: Hono<HonoEnv>;
  listen(port?: number, host?: string): Promise<number>;
  close(): Promise<void>;
  /** 給測試與管理用 */
  ctx: { db: Db; identity: Identity; lobby: Lobby; matches: MatchManager; hub: Hub };
  /** 只給測試用：等目前所有背景工作（重設請求，ID-04l）結束，之後才檢查 Outbox 或推進時間 */
  drain(): Promise<void>;
}

type HonoEnv = { Bindings: HttpBindings; Variables: { user: UserRow | null; sid: string | null } };
type C = Context<HonoEnv>;

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

/** 錯誤碼對應的 HTTP 狀態；沒列出的一律 400 */
/** 外接報告的內容上限（1 MiB）：結算報告只有識別字與統計，遠小於這個值 */
const EXTERNAL_REPORT_MAX_BYTES = 1024 * 1024;

const STATUS: Record<string, number> = {
  unauthorized: 401,
  'bad-credentials': 401,
  banned: 403,
  forbidden: 403,
  'bad-origin': 403,
  'not-host': 403,
  'verify-wrong-user': 403,
  'credential-taken': 409,
  'already-has-password': 409,
  'not-found': 404,
  'no-room': 404,
  'not-suspended': 404,
  'resume-not-seated': 403,
  'resume-left': 403,
  'rate-limited': 429,
  'email-disabled': 503,
};

/**
 * 注入 index.html 的遊戲清單、modulepreload 與樣式（D-PLAT-32）。
 * 檔名與 id 已由 manifest schema 限制成安全字元；JSON 裡的 < 轉義，避免提早結束 script
 */
function gameHeadTags(games: LoadedGame[]): string {
  const list = games.flatMap((g) =>
    g.client
      ? [{ id: g.id, version: g.version, script: `/games/${g.id}/${g.client.script}`, styles: g.client.styles.map((s) => `/games/${g.id}/${s}`) }]
      : [],
  );
  if (!list.length) return '';
  const json = JSON.stringify(list).replace(/</g, '\\u003c');
  return [
    `<script type="application/json" id="platform-games">${json}</script>`,
    ...list.map((g) => `<link rel="modulepreload" href="${g.script}">`),
  ].join('');
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

const HEARTBEAT_MS = 15_000; // P-RT-03
const DEAD_AFTER_MS = 45_000;
const PURGE_EVERY_MS = 6 * 3600_000;
/** 定期檢查即時連線的 session 是否仍有效（design Decision 7）；兩次之間至多 30 秒，失效後 60 秒內關閉（ID-07d） */
const SESSION_CHECK_MS = 30_000;
/** session 失效時關閉即時連線的代碼與原因（ID-07c、ID-07d） */
const SESSION_ENDED_CODE = 4001;
const SESSION_ENDED_REASON = 'session-ended';
/** 以 4001 關閉後等用戶端回送 close frame 的寬限期；過了就強制中斷（ID-07c） */
const SESSION_ENDED_GRACE_MS = 1000;
const MAX_BUFFERED = 4 * 1024 * 1024;

function readJsonFile(path: string, log: Logger): unknown {
  try {
    return JSON.parse(readFileSync(resolve(path), 'utf8'));
  } catch (e) {
    log.error('cannot read the external games file', { path, error: (e as Error).message });
    return null;
  }
}

export async function createPlatformServer(opts: ServerOptions): Promise<PlatformServer> {
  const { config } = opts;
  const env = config.env;
  const log = opts.log ?? jsonLogger;
  const clock = opts.clock ?? realClock;
  const db = opts.db ?? openDb(env.DATABASE_URL).db;
  await migrate(db);

  // 遊戲在啟動時載入（ADR-0005）；電腦 worker 依同一個來源載入同一份清單
  const gameSource = { gamesDir: env.GAMES_DIR ? resolve(env.GAMES_DIR) : undefined, production: config.production };
  const games = await loadGames(gameSource, log);
  const registry = buildRegistry(games);
  // 外接遊戲（EXT-01）：啟動時載入，密鑰只從環境變數取得；必須在成就重算之前註冊，目錄才完整（ACH-12）
  if (env.EXTERNAL_GAMES_FILE) {
    for (const g of loadExternalGames(readJsonFile(env.EXTERNAL_GAMES_FILE, log), {
      env: opts.env ?? process.env,
      reservedIds: new Set(registry.list().map((m) => m.id)),
      allowLocalhostHttp: !config.production,
      log,
    })) {
      registry.registerExternal(g);
    }
  }
  // 成就定義與上次不同（或從未記錄）就先重算，完成之後才接受結算（ACH-12）
  const achievements = await ensureAchievements(db, catalogOf(registry));
  if (achievements.recomputed) log.info('achievements recomputed', { progress: achievements.progressRows, addedUnlocks: achievements.addedUnlocks });
  const workers = env.BOT_WORKERS ?? 2;
  const bots = opts.bots ?? (workers > 0 ? new WorkerBotPool(workers, log, gameSource) : new InlineBotRunner(registry));
  const cipher = new SeedCipher(config.seedKey);
  const matches = new MatchManager({ db, registry, bots, clock, log, cipher, pacing: opts.pacing, suspendTtlMs: env.SUSPEND_TTL_DAYS * 24 * 3600_000 });
  const mailer = opts.mailer === undefined ? createMailer(config, log) : opts.mailer;
  const reservedNames = games.flatMap((g) => g.reservedNames);
  const identity = new Identity(db, clock, opts.hasher ?? argon2Hasher, mailer, env.PUBLIC_ORIGIN, reservedNames);
  const oauth = opts.oauth ?? createOAuthProviders(config);
  // Lobby 需要知道使用者是否在線，而 Hub 需要 Lobby：先宣告再補上
  let hub!: Hub;
  const attributes = new PlayerAttributes(db, registry);
  // 外接遊戲伺服器的對局（EXT-04）：開局通知用可注入的 fetch，逾時與保存期限來自設定
  const external = new ExternalMatches({ db, registry, clock, log, fetch: opts.fetch ?? fetch, startTimeoutMs: env.EXTERNAL_START_TIMEOUT_MS, ttlMs: env.EXTERNAL_MATCH_TTL_HOURS * 3600_000 });
  const lobby = new Lobby({ db, registry, matches, external, identity, attributes, clock, log, isOnline: (u) => hub.isOnline(u) });
  /** 帳號資料：身分資料加上本人的玩家資料（只含目前宣告的欄位） */
  const meOf = async (u: UserRow) => identity.me(u, await attributes.get(u.id));
  hub = new Hub({ db, registry, lobby, matches, external, clock, log });

  for (const g of registry.list()) {
    const families = [...new Set(g.rulesets.filter((r) => r.rankedEligible).map((r) => r.family))];
    if (families.length) await ensureSeason(db, g.id, families, clock.now());
  }

  // 重啟恢復（D-PLAT-10）：先恢復對局，再把它們的房間重建回來
  await external.recover();
  await external.reapExpired();
  await matches.reapSuspended();
  const recovered = await matches.recover();
  await lobby.recover(async (uid) => {
    const u = await db.selectFrom('users').selectAll().where('id', '=', uid).executeTakeFirst();
    return u ? publicUser(u) : null;
  });
  if (recovered.length) log.info('matches recovered', { count: recovered.length });

  // ─── 管理員同步（design Decision 10）：ADMIN_EMAILS 與 ADMIN_OAUTH 是唯一來源 ───

  const hasAdminSettings = config.adminEmails.length > 0 || config.adminOAuth.length > 0;
  /**
   * 管理員集合的 user_id 子查詢：已驗證且 Email 在 ADMIN_EMAILS 內的密碼憑證（ID-12），
   * 或 (type, subject) 在 ADMIN_OAUTH 內的 OAuth 憑證（ID-12b）。只對非空的設定組條件，不產生空的 IN ()；
   * 呼叫前要先確認 hasAdminSettings
   */
  const adminUserIds = () =>
    db
      .selectFrom('credentials')
      .select('user_id')
      .where((eb) => {
        const any = [];
        if (config.adminEmails.length) {
          any.push(eb.and([eb('type', '=', 'password'), eb('subject', 'in', config.adminEmails), eb('verified_at', 'is not', null)]));
        }
        for (const o of config.adminOAuth) any.push(eb.and([eb('type', '=', o.provider), eb('subject', '=', o.subject)]));
        return eb.or(any);
      });
  /** 單向授予：把集合內的使用者設為管理員。啟動、Email 驗證、重設密碼、OAuth 登入或綁定成功後執行 */
  async function grantAdmins(): Promise<void> {
    if (!hasAdminSettings) return;
    await db.updateTable('users').set({ role: 'admin' }).where('role', '!=', 'admin').where('id', 'in', adminUserIds()).execute();
  }
  /** 降級（ID-12a）：不在集合內的管理員設回一般使用者；只在啟動時執行。兩個設定都為空時降級所有管理員 */
  async function demoteAdmins(): Promise<void> {
    const q = db.updateTable('users').set({ role: 'user' }).where('role', '=', 'admin');
    await (hasAdminSettings ? q.where('id', 'not in', adminUserIds()) : q).execute();
  }
  if (env.TRUST_PROXY) log.info('trusting reverse proxy: client address is the TRUSTED_PROXY_HOPS-th X-Forwarded-For entry from the right', { hops: env.TRUSTED_PROXY_HOPS });
  if (config.adminEmails.length && !mailer) log.warn('ADMIN_EMAILS 在沒有寄信設定時無法生效（Email 無法驗證）');
  await grantAdmins();
  await demoteAdmins();

  // ─── 即時連線與 session 的對照（design Decision 7）───

  /** session 已被撤銷、以 4001 關閉中的連線：之後收到或排在佇列裡的訊息都不轉給 hub（ID-07c） */
  const revoked = new WeakSet<WebSocket>();
  /** 每條即時連線建立時的 session 雜湊與使用者 */
  const wsSession = new Map<WebSocket, { hash: string; userId: string }>();
  /** session 雜湊 → 以它建立的連線（同一瀏覽器的多個分頁共用一個 session） */
  const bySession = new Map<string, Set<WebSocket>>();
  /** 使用者 → 他的連線 */
  const byUser = new Map<string, Set<WebSocket>>();
  const addTo = (m: Map<string, Set<WebSocket>>, k: string, ws: WebSocket) => {
    let set = m.get(k);
    if (!set) m.set(k, (set = new Set()));
    set.add(ws);
  };
  const removeFrom = (m: Map<string, Set<WebSocket>>, k: string, ws: WebSocket) => {
    const set = m.get(k);
    if (!set) return;
    set.delete(ws);
    if (!set.size) m.delete(k);
  };
  function trackSession(ws: WebSocket, hash: string, userId: string) {
    wsSession.set(ws, { hash, userId });
    addTo(bySession, hash, ws);
    addTo(byUser, userId, ws);
  }
  function untrackSession(ws: WebSocket) {
    const info = wsSession.get(ws);
    if (!info) return;
    wsSession.delete(ws);
    removeFrom(bySession, info.hash, ws);
    removeFrom(byUser, info.userId, ws);
  }
  /**
   * 以 4001 `session-ended` 關閉；先移出對照，同一條連線不會被關兩次。移出對照後 message handler 就不再把訊息轉給 hub。
   * close() 只送出 close frame、等對方回送（預設最多 30 秒）；持有被撤銷 session 的用戶端不一定配合，
   * 所以寬限期過後仍未關閉就強制 terminate（ID-07c）。計時器用真實時間並 unref，不擋住行程結束。
   */
  function endSession(sockets: Iterable<WebSocket>) {
    for (const ws of [...sockets]) {
      untrackSession(ws);
      revoked.add(ws);
      if (ws.readyState === ws.CONNECTING || ws.readyState === ws.OPEN) {
        ws.close(SESSION_ENDED_CODE, SESSION_ENDED_REASON);
        setTimeout(() => {
          if (ws.readyState !== ws.CLOSED) ws.terminate();
        }, SESSION_ENDED_GRACE_MS).unref();
      }
    }
  }
  /** 登出（ID-07c）：這個 session 的所有連線，包含同一瀏覽器的其他分頁 */
  function sessionEnded(token: string): void {
    endSession(bySession.get(sha256(token)) ?? []);
  }
  /** 登出其他裝置（ID-07c）：這位使用者目前 session 以外的連線 */
  function otherSessionsEnded(userId: string, keepToken: string): void {
    const keep = sha256(keepToken);
    endSession([...(byUser.get(userId) ?? [])].filter((ws) => wsSession.get(ws)?.hash !== keep));
  }
  /**
   * 使用者所有的 session 已被主動撤銷（重設密碼，design Decision 4 第 7 步）：以 4001 關閉他所有的即時連線（ID-07c）。
   * 輪換不走這裡（design Decision 7）：舊連線交給定期檢查。
   */
  function sessionsRevoked(userId: string): void {
    endSession(byUser.get(userId) ?? []);
  }

  // ─── HTTP ───

  const SID = config.secureCookies ? '__Host-fp_sid' : 'fp_sid';
  const OAUTH_COOKIE = config.secureCookies ? '__Host-fp_oauth' : 'fp_oauth';
  /** OAuth 交易 cookie 值（URI 編碼後）的長度上限：加上名稱與屬性仍在瀏覽器單一 cookie 的 4 KB 上限內 */
  const OAUTH_COOKIE_MAX = 3500;
  const scaled = (n: number) => Math.max(1, Math.round(n * env.RATE_LIMIT_SCALE));
  const authLimit = new RateLimiter(scaled(20), 60_000, clock);
  const guestLimit = new RateLimiter(scaled(20), 60_000, clock);
  const roomLimit = new RateLimiter(scaled(10), 60_000, clock);
  const reportLimit = new RateLimiter(scaled(5), 10 * 60_000, clock);
  const wsLimit = new RateLimiter(scaled(30), 60_000, clock);
  const throttle = new LoginThrottle(clock);
  /** 帳號信件上限（ID-09d～09f，design Decision 9）：申請者層與信箱層，額度同樣乘上 RATE_LIMIT_SCALE */
  const mailLimit = new MailLimiter({ clock, log, scale: env.RATE_LIMIT_SCALE });
  /** 寄信閘門：以用戶端位址的限流鍵（ID-09g）加上信箱與用途計算；同步地先查再記錄 */
  const mailGateFor = (ipKey: string) => (purpose: 'verify' | 'reset', email: string) => mailLimit.allow(ipKey, email, purpose);

  /** 背景工作（重設請求，design Decision 4 第 4 步）：伺服器追蹤，失敗只記 log；close 不等待（寄信服務可能不回應） */
  const background = new Set<Promise<void>>();
  function runInBackground(what: string, work: () => Promise<void>): void {
    const p = work()
      .catch((e) => log.error('background task failed', { what, error: String((e as Error)?.stack ?? e) }))
      .finally(() => background.delete(p));
    background.add(p);
  }

  const wsOrigin = env.PUBLIC_ORIGIN.replace(/^http/, 'ws');
  // 外接遊戲的玩家頁面以 iframe 嵌入（EXT-13）：只放行描述資料宣告的來源
  const frameOrigins = [...new Set(registry.list().flatMap((g) => { const ext = registry.current(g.id)?.external; return ext ? [new URL(ext.descriptor.playUrl).origin] : []; }))];
  const CSP = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${wsOrigin}`,
    `frame-src ${['\'self\'', ...frameOrigins].join(' ')}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');

  const app = new Hono<HonoEnv>();

  const fail = (c: C, status: number, code: string) =>
    c.json({ error: code, messageKey: `platform.err.${code}` }, status as 400);

  const proxyTrust = { trustProxy: env.TRUST_PROXY, hops: env.TRUSTED_PROXY_HOPS };
  /** 完整的用戶端位址（ID-09b），log 用它 */
  const ipOf = (c: C) => clientIp(c.env.incoming.headers, c.env.incoming.socket.remoteAddress, proxyTrust);
  /** 以位址為鍵的限流都用這個鍵（ID-09g：IPv6 取 /64、IPv4-mapped 轉回 IPv4） */
  const ipKeyOf = (c: C) => rateLimitKey(ipOf(c));

  async function body<T>(c: C, schema: ZodType<T>): Promise<T> {
    const raw = await c.req.json().catch(() => undefined);
    const r = schema.safeParse(raw);
    if (!r.success) throw new HttpError(400, 'bad-request');
    return r.data;
  }

  function need(c: C): UserRow {
    const u = c.get('user');
    if (!u) throw new HttpError(401, 'unauthorized');
    return u;
  }

  function needAdmin(c: C): UserRow {
    const u = need(c);
    if (u.role !== 'admin') throw new HttpError(403, 'forbidden');
    return u;
  }

  function limit(rl: RateLimiter, key: string) {
    if (!rl.allow(key)) throw new HttpError(429, 'rate-limited');
  }

  function setSession(c: C, token: string) {
    setCookie(c, SID, token, { httpOnly: true, secure: config.secureCookies, sameSite: 'Lax', path: '/', maxAge: SESSION_TTL_MS / 1000 });
  }

  /** OAuth 登入與綁定時輪換 session（P-ID-07）；申請註冊與完成驗證在 identity 的交易內條件式輪換（ID-04f） */
  async function rotate(c: C, userId: string) {
    const t = await identity.rotate(c.get('sid'), userId, c.req.header('user-agent') ?? null);
    setSession(c, t);
  }

  app.onError((err, c) => {
    if (err instanceof HttpError) return fail(c, err.status, err.code);
    if (err instanceof IdentityError || err instanceof LobbyError) return fail(c, STATUS[err.code] ?? 400, err.code);
    if (err instanceof AttributeError) return fail(c, 400, err.code);
    if (err instanceof ExternalError) return fail(c, err.status, err.code);
    log.error('http error', { method: c.req.method, path: c.req.path, error: String(err?.stack ?? err) });
    return fail(c, 500, 'internal');
  });

  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'same-origin');
    c.header('X-Frame-Options', 'DENY');
    c.header('Cross-Origin-Opener-Policy', 'same-origin');
    if (c.res.headers.get('content-type')?.includes('text/html')) c.header('Content-Security-Policy', CSP);
  });

  // 遊戲的子網域是別名（D-OPS-03）：<gameId>.<PUBLIC_ORIGIN 主機> 一律 301 轉回主網域，
  // 讓 session cookie、Origin 檢查與 OAuth callback 都只有一個網域。首頁轉到 /<gameId>，其他路徑原樣轉過去
  const publicHost = new URL(env.PUBLIC_ORIGIN).hostname;
  const gameIds = new Set(games.map((g) => g.id));
  app.use('*', async (c, next) => {
    const raw = (env.TRUST_PROXY && c.req.header('x-forwarded-host')?.split(',')[0]?.trim()) || c.req.header('host') || '';
    const host = raw.replace(/:\d+$/, '').toLowerCase();
    const sub = host.endsWith(`.${publicHost}`) ? host.slice(0, -publicHost.length - 1) : null;
    if (!sub || !gameIds.has(sub) || !['GET', 'HEAD'].includes(c.req.method)) return next();
    const url = new URL(c.req.url);
    const path = url.pathname === '/' ? `/${sub}` : url.pathname;
    return c.redirect(`${env.PUBLIC_ORIGIN}${path}${url.search}`, 301);
  });

  app.get('/healthz', async (c) => {
    try {
      await sql`select 1`.execute(db);
      return c.json({ ok: true, version: PLATFORM_VERSION, matches: matches.all().filter((m) => m.status === 'playing').length });
    } catch (e) {
      log.error('healthz failed', { error: String(e) });
      return c.json({ ok: false }, 503);
    }
  });

  /**
   * 外接遊戲伺服器送入結算報告（EXT-06、EXT-07）。這是唯一豁免瀏覽器 Origin 檢查的 POST：
   * 呼叫者是伺服器不是瀏覽器，改由簽章驗證（簽章涵蓋時間戳與原始內容）。必須註冊在 `/api/*` 的 middleware 之前。
   * 回應只有 `{ error }`，與契約檔的 ExternalError 一致（不帶 messageKey）。
   */
  app.post('/api/external/reports', bodyLimit({ maxSize: EXTERNAL_REPORT_MAX_BYTES, onError: (c) => c.json({ error: 'bad-request' }, 413) }), async (c) => {
    c.header('Cache-Control', 'no-store');
    const reject = (code: string, status: number) => c.json({ error: code }, status as 400);
    const raw = new Uint8Array(await c.req.arrayBuffer());
    const auth = authenticate({
      headers: (n) => c.req.header(n),
      body: raw,
      now: clock.now(),
      secretOf: (id) => registry.current(id)?.external?.secret,
    });
    if (!auth.ok) return reject(auth.code, 401);
    let report: unknown;
    try {
      report = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    } catch {
      return reject('bad-request', 400);
    }
    try {
      const r = await external.acceptReport(auth.serverId, report);
      return c.json({ ok: true, seq: r.seq, duplicate: r.duplicate });
    } catch (e) {
      if (e instanceof ExternalError) return reject(e.code, e.status);
      log.error('external report failed', { serverId: auth.serverId, error: String((e as Error)?.stack ?? e) });
      return reject('internal', 500);
    }
  });

  app.use('/api/*', async (c, next) => {
    // 會改變狀態的請求要檢查 Origin（P-ID-08）；OAuth callback 是 GET，靠 state 防護
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
      const origin = c.req.header('origin');
      if (!origin || !config.allowedOrigins.has(origin)) return fail(c, 403, 'bad-origin');
    }
    const sid = getCookie(c, SID) ?? null;
    const user = await identity.userBySession(sid);
    c.set('sid', user ? sid : null);
    c.set('user', user && !user.banned_at ? user : null);
    await next();
    c.header('Cache-Control', 'no-store');
  });

  // ─── 設定與身分 ───

  app.get('/api/config', async (c) => {
    const activeSeasons = await db.selectFrom('seasons').select(['game_id', 'id', 'name']).where('active', '=', 1).execute();
    const seasonByGame = new Map(activeSeasons.map((s) => [s.game_id, { id: s.id, name: s.name }]));
    const cfg: PublicConfig = {
      platform: { name: env.PLATFORM_NAME },
      oauth: { google: !!oauth.google, discord: !!oauth.discord },
      email: identity.emailEnabled,
      games: registry.list().map((g) => ({
        id: g.id,
        rulesVersion: g.rulesVersion,
        rulesets: g.rulesets.map((r) => ({
          id: r.id,
          family: r.family,
          nameKey: r.nameKey,
          seats: r.seats,
          rankedEligible: r.rankedEligible,
          ...(r.groupKey !== undefined ? { groupKey: r.groupKey } : {}),
          ...(r.quickMatchEligible !== undefined ? { quickMatchEligible: r.quickMatchEligible } : {}),
          ...(r.botLevels !== undefined ? { botLevels: [...r.botLevels] } : {}),
          ...(r.defaultTiming !== undefined ? { defaultTiming: r.defaultTiming } : {}),
          ...(r.timeBankMs !== undefined ? { timeBankMs: r.timeBankMs } : {}),
        })),
        playerFields: publicPlayerFields(g),
        statKeys: publicStatKeys(g),
        season: g.rulesets.some((r) => r.rankedEligible) ? (seasonByGame.get(g.id) ?? null) : null,
        ...(g.quickPhrases !== undefined ? { quickPhrases: [...g.quickPhrases] } : {}),
        // 外接遊戲沒有前端 bundle：玩家頁面網址與自帶的字串由這裡交給前端；開局通知網址與密鑰不外洩
        external: registry.current(g.id)?.external ? { playUrl: registry.current(g.id)!.external!.descriptor.playUrl, messages: registry.current(g.id)!.external!.descriptor.messages } : null,
      })),
    };
    return c.json(cfg);
  });

  /** 首次造訪自動建立訪客與 session（P-ID-01）；已經有 session 就直接回傳 */
  app.post('/api/session', async (c) => {
    let user = c.get('user');
    if (!user) {
      limit(guestLimit, ipKeyOf(c));
      const locale = c.req.header('accept-language')?.toLowerCase().startsWith('en') ? 'en' : 'zh-TW';
      user = await identity.createGuest(locale);
      const t = await identity.createSession(user.id, c.req.header('user-agent') ?? null);
      setSession(c, t);
    }
    return c.json(await meOf(user));
  });

  app.get('/api/me', async (c) => c.json(await meOf(need(c))));

  /** 修改暱稱與（或）玩家資料；欄位值 `null` 清除。訪客一樣可以設定（ID-11）。任何一項不合法，整個請求都不生效 */
  app.patch('/api/me', async (c) => {
    const u = need(c);
    const { name, attributes: patch } = await body(c, patchMeBody);
    let row = u;
    // 先驗證玩家資料、再改暱稱（暱稱驗證失敗會在寫入前拋錯），最後才寫入玩家資料：任何一項失敗都不會留下部分修改
    if (patch !== undefined) attributes.validate(patch);
    if (name !== undefined) row = await identity.rename(u.id, name);
    if (patch !== undefined) await attributes.set(u.id, patch);
    hub.updateUser(publicUser(row));
    return c.json(await meOf(row));
  });

  /**
   * 申請 Email 註冊（ID-04、ID-04q、ID-04r）：不建立憑證、不改變種類，回應帶申請中的 Email（pendingEmail）。
   * session 在通過檢查後、寄信前輪換（ID-07），cookie 在 commit 之後立即寫入，寄信失敗也不會讓瀏覽器失去 session。
   * 輪換是條件式的：舊 session 已被並發的請求輪換掉（例如複製了 cookie 的人同時申請）時回 401，不寫入連結、不寄信（ID-04f）。
   */
  app.post('/api/auth/register', async (c) => {
    const u = need(c);
    limit(authLimit, ipKeyOf(c));
    const b = await body(c, credentialsBody);
    // 帳號信件上限（ID-09d～09f）：被抑制時回應的狀態碼與格式不變，pendingEmail 是仍有效的申請或 null
    await identity.register(u, b.email, b.password, {
      session: { oldToken: c.get('sid')!, userAgent: c.req.header('user-agent') ?? null, onRotated: (t) => setSession(c, t) },
      mailGate: mailGateFor(ipKeyOf(c)),
    });
    const row = await db.selectFrom('users').selectAll().where('id', '=', u.id).executeTakeFirstOrThrow();
    return c.json(await meOf(row));
  });

  app.post('/api/auth/login', async (c) => {
    const ipKey = ipKeyOf(c);
    limit(authLimit, ipKey);
    const b = await body(c, credentialsBody);
    // ID-09a 的延遲也以同一個限流鍵計算：同一個 /64 內換位址不會重置延遲
    const key = `${ipKey}|${b.email.trim().toLowerCase()}`;
    // 連續失敗時逐步增加延遲（P-ID-09）
    const delay = throttle.delayMs(key);
    if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    let user: UserRow;
    try {
      // 檢查 auth_epoch 與輪換 session 在同一個交易內（design Decision 4a）：比對期間被重設或取代的登入不會留下 session
      const r = await identity.loginWithSession(b.email, b.password, c.get('sid'), c.req.header('user-agent') ?? null);
      user = r.user;
      setSession(c, r.token);
      throttle.ok(key);
    } catch (e) {
      throttle.fail(key);
      throw e;
    }
    return c.json(await meOf(user));
  });

  app.post('/api/auth/logout', async (c) => {
    const sid = c.get('sid');
    if (sid) {
      await identity.logout(sid);
      sessionEnded(sid);
    }
    deleteCookie(c, SID, { path: '/', secure: config.secureCookies });
    return c.json({ ok: true });
  });

  app.post('/api/auth/logout-others', async (c) => {
    const u = need(c);
    const n = await identity.logoutOthers(u.id, c.get('sid')!);
    otherSessionsEnded(u.id, c.get('sid')!);
    return c.json({ ok: true, count: n });
  });

  /**
   * 完成 Email 驗證（ID-04、ID-05）：需要 session，只有連結所屬的使用者本人能完成（ID-04f），
   * 其他身分回 403 verify-wrong-user 且連結不消耗。註冊驗證完成時建立憑證、升級為會員並輪換 session（ID-07）
   */
  app.post('/api/auth/verify', async (c) => {
    const u = need(c);
    const { token } = await body(c, z.strictObject({ token: z.string().min(10).max(200) }));
    // 註冊驗證在完成的同一個交易內條件式輪換 session（ID-07）：舊 session 已不在時回 401，整個回滾、連結不消耗
    const r = await identity.verifyEmail(u.id, token, { oldToken: c.get('sid')!, userAgent: c.req.header('user-agent') ?? null });
    if (r.sessionToken) setSession(c, r.sessionToken);
    await grantAdmins();
    if (r.purpose === 'register') {
      // commit 之後更新完成者與被取代（可能降回訪客，ID-04e）的原持有人的即時連線身分
      for (const id of r.replacedUserId ? [r.userId, r.replacedUserId] : [r.userId]) {
        const row = await db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
        hub.updateUser(publicUser(row));
      }
    }
    return c.json({ ok: true });
  });

  /** 重寄驗證信：申請中的註冊（ID-04r）或升級前留下的未驗證憑證 */
  app.post('/api/auth/resend', async (c) => {
    const u = need(c);
    const ipKey = ipKeyOf(c);
    limit(authLimit, ipKey);
    // 帳號信件上限（ID-09d～09f）：被抑制時什麼都不做，回應照常，舊連結仍有效（ID-04r）
    await identity.resendVerification(u.id, { mailGate: mailGateFor(ipKey) });
    return c.json({ ok: true });
  });

  /**
   * 請求重設密碼（ID-04l，design Decision 4）：依序檢查 Email 功能、用戶端位址限流與輸入格式，之後立即回 { ok: true }；
   * 帳號查詢、ID-04o 的檢查、帳號信件上限（ID-09d～09f）與寄信都在背景執行，不論結果回應都相同
   */
  app.post('/api/auth/reset-request', async (c) => {
    if (!identity.emailEnabled) throw new IdentityError('email-disabled');
    const ipKey = ipKeyOf(c);
    limit(authLimit, ipKey);
    const { email } = await body(c, z.strictObject({ email: z.email().max(254) }));
    const mailGate = mailGateFor(ipKey);
    runInBackground('reset-request', () => identity.requestReset(email, { mailGate }));
    return c.json({ ok: true });
  });

  app.post('/api/auth/reset', async (c) => {
    limit(authLimit, ipKeyOf(c));
    const b = await body(c, z.strictObject({ token: z.string().min(10).max(200), password: credentialsBody.shape.password }));
    const userId = await identity.resetPassword(b.token, b.password);
    // commit 之後（design Decision 4 第 7 步）：關閉他所有的即時連線，並執行管理員的單向授予（重設也證明了信箱，Decision 10）
    sessionsRevoked(userId);
    await grantAdmins();
    return c.json({ ok: true });
  });

  // ─── OAuth（P-ID-03）：authorization code + PKCE + state ───

  const providerOf = (c: C): Provider => {
    const p = c.req.param('provider');
    if ((p !== 'google' && p !== 'discord') || !oauth[p]) throw new HttpError(404, 'not-found');
    return p;
  };

  /**
   * OAuth 交易 cookie 的值。next 先依 ID-04p 檢查再存進去（callback 會再檢查一次）；
   * 編碼後過長時 next 當成首頁：否則瀏覽器會丟掉過大的 cookie，讓整個登入以 oauth-state 失敗
   */
  function oauthCookieValue(tx: { state: string; verifier: string; p: Provider; mode: 'login' | 'bind' }, next: string | undefined): string {
    const value = JSON.stringify({ ...tx, next: oauthNext(next) });
    return encodeURIComponent(value).length <= OAUTH_COOKIE_MAX ? value : JSON.stringify({ ...tx, next: '/' });
  }

  /**
   * OAuth 的導回路徑：依 ID-04p 檢查，另外把無法 URI 編碼的值（含單獨的 surrogate）當成首頁，
   * 否則 callback 寫入 Location 時會失敗。發起與 callback 共用
   */
  function oauthNext(value: unknown): string {
    const next = safeNextPath(value);
    try {
      encodeURI(next);
      return next;
    } catch {
      return '/';
    }
  }

  /**
   * 發起 OAuth（ID-08b，design Decision 8）：會改變狀態的 POST，經過上面的 Origin 檢查（ID-08）；舊的 GET 不再提供，落到 404。
   * 回傳 provider 的授權網址，由前端以 window.location 前往（不用表單，避免 CSP form-action 擋下轉往 provider 的轉址）。
   * 順序：provider → body → 建立訪客 → 交易 cookie；任何一步被拒都不會留下 cookie。
   */
  app.post('/api/auth/oauth/:provider', async (c) => {
    const p = providerOf(c);
    const b = await body(c, oauthStartBody);
    const mode = b.mode === 'bind' ? 'bind' : 'login';
    if (!c.get('user')) {
      limit(guestLimit, ipKeyOf(c));
      const g = await identity.createGuest();
      setSession(c, await identity.createSession(g.id, c.req.header('user-agent') ?? null));
    }
    const state = generateState();
    const verifier = generateCodeVerifier();
    setCookie(c, OAUTH_COOKIE, oauthCookieValue({ state, verifier, p, mode }, b.next), {
      httpOnly: true,
      secure: config.secureCookies,
      sameSite: 'Lax',
      path: '/',
      maxAge: 600,
    });
    const res: OAuthStartResponse = { url: oauth[p]!.authorizationURL(state, verifier).toString() };
    return c.json(res);
  });

  /** 解析 OAuth 交易 cookie（design Decision 8 第 2 步）：格式不合法一律視為沒有交易；next 依 ID-04p 檢查 */
  function parseOAuthCookie(raw: string | undefined): { state: string; verifier: string; p: string; mode: 'login' | 'bind'; next: string } | null {
    if (!raw) return null;
    let v: unknown;
    try {
      v = JSON.parse(raw);
    } catch {
      return null;
    }
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    const nonEmpty = (x: unknown): x is string => typeof x === 'string' && x.length > 0;
    if (!nonEmpty(o.state) || !nonEmpty(o.verifier) || typeof o.p !== 'string') return null;
    if (o.mode !== 'login' && o.mode !== 'bind') return null;
    return { state: o.state, verifier: o.verifier, p: o.p, mode: o.mode, next: oauthNext(o.next) };
  }

  /**
   * OAuth callback（design Decision 8）：
   * 1. 以用戶端位址套用認證額度，超過就導回 rate-limited，不向 provider 發出請求（ID-09c）；
   * 2. 解析交易 cookie 並比對 state（ID-03c）；
   * 3. 向 provider 換取身分；
   * 4. 這時才在沒有 session 時建立訪客承接（ID-03b），走 oauthComplete。成功後依 next 導回（ID-04p）。
   */
  app.get('/api/auth/oauth/:provider/callback', async (c) => {
    const p = providerOf(c);
    const raw = getCookie(c, OAUTH_COOKIE);
    // 交易 cookie 只用一次：不論結果都清掉
    deleteCookie(c, OAUTH_COOKIE, { path: '/', secure: config.secureCookies });
    const back = (path: string) => c.redirect(`${env.PUBLIC_ORIGIN}${path}`);
    // 1. 限流：用 allow() 而不是 limit()，超過時導回登入頁而不是回 JSON 的 429
    if (!authLimit.allow(ipKeyOf(c))) return back('/login?error=rate-limited');
    // 2. cookie 與 state
    const saved = parseOAuthCookie(raw);
    const code = c.req.query('code');
    if (!saved || !code || saved.p !== p || saved.state !== c.req.query('state')) return back('/login?error=oauth-state');
    // `before` 是這次請求開始時（向 provider 換取身分之前）讀到的使用者列，帶著當時的 auth_epoch；
    // 綁定新憑證時以它確認期間沒有重設或取代，否則回 oauth-failed（design Decision 4a，ID-04t）。換取之後不重新讀取
    const before = c.get('user');
    try {
      // 3. 向 provider 換取身分；失敗（含偽造的授權碼）時還沒有建立任何使用者（ID-03b）
      const who = await oauth[p]!.complete(code, saved.verifier);
      // 4. session 在跳轉期間過期或從來沒有 session：這時才建立新訪客承接
      const current = before ?? (await identity.createGuest());
      const user = await identity.oauthComplete(current, p, who.subject, who.displayName, saved.mode);
      // OAuth 登入或綁定成功：執行管理員的單向授予（ID-12b）
      await grantAdmins();
      await rotate(c, user.id);
      hub.updateUser(publicUser(user));
      // 綁定從個人頁發起，回個人頁提示；登入依發起時的 next 導回（ID-04p）
      return back(saved.mode === 'bind' ? `/profile?bound=${p}` : saved.next);
    } catch (e) {
      if (e instanceof IdentityError) return back(`/login?error=${e.code}`);
      log.warn('oauth failed', { provider: p, error: String(e) });
      return back('/login?error=oauth-failed');
    }
  });

  // ─── 房間、排行榜、紀錄 ───

  app.get('/api/rooms', (c) => {
    const ranked = c.req.query('ranked');
    return c.json(
      lobby.list({
        gameId: c.req.query('gameId') || undefined,
        rulesetId: c.req.query('rulesetId') || undefined,
        ranked: ranked === undefined || ranked === '' ? undefined : ranked === 'true',
      }),
    );
  });

  app.post('/api/rooms', async (c) => {
    const u = need(c);
    limit(roomLimit, u.id);
    const { settings } = await body(c, createRoomBody);
    const r = await lobby.create(publicUser(u), settings);
    return c.json({ roomId: r.id, code: r.code });
  });

  app.get('/api/rooms/by-code/:code', (c) => {
    const id = lobby.idByCode(c.req.param('code'));
    if (!id) throw new HttpError(404, 'no-room');
    return c.json({ roomId: id });
  });

  app.get('/api/leaderboard', async (c) => {
    const gameId = c.req.query('gameId') ?? registry.list().find((g) => g.rulesets.some((r) => r.rankedEligible))?.id ?? '';
    const game = registry.current(gameId);
    if (!game) throw new HttpError(404, 'not-found');
    const families = [...new Set(game.module.rulesets.filter((r) => r.rankedEligible).map((r) => r.family))];
    const family = c.req.query('family') ?? families[0];
    if (!family || !families.includes(family)) throw new HttpError(404, 'not-found');
    const seasons = await db.selectFrom('seasons').select(['id', 'name', 'active']).where('game_id', '=', gameId).orderBy('started_at', 'desc').execute();
    const season = seasons.find((s) => s.id === c.req.query('season')) ?? seasons.find((s) => s.active) ?? seasons[0];
    if (!season) return c.json({ gameId, families, family, seasons: [], season: null, rows: [] });
    const ladderId = `${family}:${season.id.split(':').pop()}`;
    return c.json({
      gameId,
      families,
      family,
      seasons: seasons.map((s) => ({ id: s.id, name: s.name, active: !!s.active })),
      season: season.id,
      rows: await leaderboard(db, ladderId),
    });
  });

  app.get('/api/users/:id', async (c) => {
    const id = idSchema.safeParse(c.req.param('id'));
    const p = id.success ? await profileOf(db, registry, id.data) : null;
    if (!p) throw new HttpError(404, 'not-found');
    return c.json(p);
  });

  /** seed 只在對局結束後提供（P-REC-02） */
  app.get('/api/matches/:id/replay', async (c) => {
    const r = await replayOf(db, cipher, c.req.param('id'));
    if (!r) throw new HttpError(404, 'not-found');
    const timeBankMs = registry.get(r.gameId, r.rulesVersion)?.module.rulesets.find((x) => x.id === r.rulesetId)?.timeBankMs;
    return c.json(timeBankMs !== undefined ? { ...r, timeBankMs } : r);
  });

  /** 外接對局：座位玩家取得入場憑證（EXT-05） */
  app.post('/api/matches/:id/entry', async (c) => {
    const u = need(c);
    return c.json(await external.entryFor(u.id, c.req.param('id')));
  });

  /** 暫存對局的座位玩家發起續玩：取得或建立這場對局唯一的續玩房（MATCH-36） */
  app.post('/api/matches/:id/resume', async (c) => {
    const u = need(c);
    limit(roomLimit, u.id);
    const r = await lobby.openResume(publicUser(u), c.req.param('id'));
    return c.json({ roomId: r.id, code: r.code });
  });

  /** 自己暫存中的對局（REC-07） */
  app.get('/api/me/suspended', async (c) => {
    const u = need(c);
    const list = await suspendedOf(db, u.id, env.SUSPEND_TTL_DAYS * 24 * 3600_000);
    return c.json(list.map((x) => ({ ...x, roomId: lobby.resumeRoomOf(x.matchId) })));
  });

  app.post('/api/reports', async (c) => {
    const u = need(c);
    limit(reportLimit, u.id);
    const b = await body(c, reportBody);
    const id = await fileReport(db, u.id, b, clock.now());
    return c.json({ ok: true, id });
  });

  // ─── 管理（P-CHAT-03） ───

  app.get('/api/admin/reports', async (c) => {
    needAdmin(c);
    return c.json(await listReports(db));
  });

  app.post('/api/admin/users/:id/ban', async (c) => {
    const admin = needAdmin(c);
    const { banned } = await body(c, z.strictObject({ banned: z.boolean() }));
    const target = c.req.param('id');
    if (target === admin.id) throw new HttpError(400, 'cannot-ban-self');
    await setBanned(db, admin.id, target, banned, clock.now());
    if (banned) hub.kickUser(target);
    return c.json({ ok: true });
  });

  app.post('/api/admin/seasons/next', async (c) => {
    const admin = needAdmin(c);
    const { gameId } = await body(c, z.strictObject({ gameId: z.string().min(1).max(32) }));
    const g = registry.current(gameId);
    if (!g) throw new HttpError(404, 'not-found');
    if (!g.module.rulesets.some((r) => r.rankedEligible)) throw new HttpError(400, 'ranked-ruleset');
    return c.json({ ok: true, season: await nextSeason(db, gameId, clock.now(), admin.id) });
  });

  /** 從歷史報告與換季紀錄重算積分（REPORT-09）：預設只比對，`apply: true` 才寫入；歷史不完整時拒絕套用（REPORT-09a） */
  app.post('/api/admin/ratings/recompute', async (c) => {
    needAdmin(c);
    const { apply } = await body(c, z.strictObject({ apply: z.boolean().optional() }));
    try {
      return c.json({ ok: true, ...(await recomputeRatings(db, { apply })) });
    } catch (e) {
      if (e instanceof RecomputeError) throw new HttpError(409, e.code);
      throw e;
    }
  });

  app.get('/api/admin/stats', (c) => {
    needAdmin(c);
    return c.json({
      matches: matches.all().filter((m) => m.status === 'playing').length,
      rooms: lobby.list({}).length,
      connections: wss.clients.size,
      bots: bots instanceof WorkerBotPool ? bots.stats() : null,
    });
  });

  app.all('/api/*', (c) => fail(c, 404, 'not-found'));

  // 遊戲的前端檔案（ADR-0005）：只提供套件的 client/，伺服器入口不對外；檔名帶 hash，長快取
  for (const g of games) {
    if (!g.client) continue;
    const prefix = `/games/${g.id}`;
    app.use(
      `${prefix}/*`,
      serveStatic({
        root: g.client.dir,
        precompressed: true,
        rewriteRequestPath: (p) => p.slice(prefix.length),
        onFound: (_p, c) => void c.header('Cache-Control', 'public, max-age=31536000, immutable'),
      }),
    );
  }
  app.get('/games/*', (c) => c.text('not found', 404));

  // 前端靜態檔（production）；SPA 路由回 index.html
  const webDist = env.WEB_DIST ? resolve(env.WEB_DIST) : null;
  if (webDist && existsSync(resolve(webDist, 'index.html'))) {
    const indexPath = resolve(webDist, 'index.html');
    const gameTags = gameHeadTags(games);
    const title = `<title>${escapeHtml(env.PLATFORM_NAME)}</title>`;
    // index.html 不快取，且每次讀檔：重新建置前端後不必重啟伺服器。
    // 注入平台名稱、遊戲清單與 modulepreload，前端開機時不必再問一次 API（D-PLAT-32、D-PLAT-36）
    const serveIndex = (c: C) => {
      c.header('Cache-Control', 'no-cache');
      const html = readFileSync(indexPath, 'utf8').replace(/<title>[^<]*<\/title>/, title);
      return c.html(html.replace('</head>', `${gameTags}</head>`));
    };
    // `/` 與 `/index.html` 要先攔下來，不能讓 serveStatic 直接送出沒有注入的檔案
    app.get('/', serveIndex);
    app.get('/index.html', serveIndex);
    // precompressed：前端建置時產生的 .br／.gz 依 Accept-Encoding 直接送出（P-NFR-03）
    app.use(
      '/assets/*',
      serveStatic({ root: webDist, precompressed: true, onFound: (_p, c) => void c.header('Cache-Control', 'public, max-age=31536000, immutable') }),
    );
    // 帶 hash 的資產找不到（例如部署後舊分頁要舊檔）要回 404，不能回 index.html 造成 MIME 錯誤
    app.get('/assets/*', (c) => c.text('not found', 404));
    app.use(
      '*',
      serveStatic({ root: webDist, precompressed: true, onFound: (p, c) => void (/\.html(\.br|\.gz|\.zst)?$/.test(p) && c.header('Cache-Control', 'no-cache')) }),
    );
    app.get('*', serveIndex);
  }

  // ─── WebSocket ───

  const http = createServer(getRequestListener(app.fetch));
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const alive = new Map<WebSocket, number>();
  let stopping = false;

  const refuse = (socket: Duplex, status: number) => {
    socket.write(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  };

  http.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== '/ws' || stopping) return refuse(socket, 404);
      // WebSocket upgrade 要檢查 Origin 和 session（P-ID-08）
      const origin = req.headers.origin;
      if (!origin || !config.allowedOrigins.has(origin)) return refuse(socket, 403);
      if (!wsLimit.allow(rateLimitKey(clientIp(req.headers, req.socket.remoteAddress, proxyTrust)))) return refuse(socket, 429);
      const sid = parseCookies(req.headers.cookie)[SID];
      const user = await identity.userBySession(sid);
      if (!user || user.banned_at) return refuse(socket, 401);
      const hash = sha256(sid!);
      wss.handleUpgrade(req, socket, head, (ws) => {
        attach(ws, user, hash);
        // 登記之後再查一次 session（ID-07c）：撤銷若落在上面的查詢與登記之間，sessionEnded 等找不到這條連線。
        // 撤銷的 DELETE 一定在 endSession 之前提交：endSession 先執行時這次複查看得到刪除；後執行時連線已在對照裡，由它關閉
        void identity
          .liveSessionHashes([hash])
          .then((live) => {
            if (!stopping && !live.has(hash) && wsSession.has(ws)) endSession([ws]);
          })
          .catch((e) => log.error('ws session recheck failed', { error: String(e) }));
      });
    })().catch((e) => {
      log.error('ws upgrade failed', { error: String(e) });
      refuse(socket, 500);
    });
  });

  function attach(ws: WebSocket, user: UserRow, sessionHash: string) {
    const conn: Connection = {
      id: hub.newConnId(),
      userId: user.id,
      user: publicUser(user),
      send(msg: ServerMsg) {
        if (ws.readyState !== ws.OPEN) return;
        // 接收太慢的用戶端：關掉讓它重連後重新同步，避免記憶體無限成長
        if (ws.bufferedAmount > MAX_BUFFERED) return void ws.terminate();
        ws.send(JSON.stringify(msg));
      },
      close(code?: number, reason?: string) {
        ws.close(code ?? 1000, reason);
      },
    };
    alive.set(ws, clock.now());
    trackSession(ws, sessionHash, user.id);
    // 同一條連線的訊息依序處理：room.join 一定在 room.sit 之前完成
    let chain: Promise<void> = hub.open(conn).catch((e) => log.error('ws open failed', { error: String(e) }));
    ws.on('pong', () => alive.set(ws, clock.now()));
    ws.on('message', (data, isBinary) => {
      // 已撤銷（移出對照）或關閉中的連線不再轉給 hub（ID-07c）：不配合關閉的用戶端在寬限期內送的指令一律丟掉
      if (ws.readyState !== ws.OPEN || !wsSession.has(ws)) return;
      alive.set(ws, clock.now());
      if (isBinary) return void ws.close(1003, 'text only');
      const raw = data.toString();
      // 撤銷前排進佇列、撤銷後才輪到的訊息也丟掉（一般的關閉不影響，已排入的訊息照常處理）
      chain = chain.then(() => (revoked.has(ws) ? undefined : hub.message(conn, raw))).catch((e) => log.error('ws message failed', { error: String(e) }));
    });
    ws.on('close', () => {
      alive.delete(ws);
      untrackSession(ws);
      if (!stopping) chain = chain.then(() => hub.close(conn)).catch((e) => log.error('ws close failed', { error: String(e) }));
    });
    ws.on('error', (e) => log.warn('ws error', { error: String(e) }));
  }

  // 心跳每 15 秒；45 秒沒有任何回應就視為斷線（P-RT-03）
  const heartbeat = setInterval(() => {
    const now = clock.now();
    for (const [ws, at] of alive) {
      if (now - at > DEAD_AFTER_MS) ws.terminate();
      else if (ws.readyState === ws.OPEN) ws.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  /**
   * 定期檢查（ID-07d）：一次查詢所有連線的 session 雜湊，不存在或已到期的以 4001 關閉。
   * 先排下一次再查詢：FakeClock 大幅推進時，下一個計時器不必等這次查詢完成才出現。
   */
  let sessionTimer: { cancel(): void } | null = null;
  function scheduleSessionCheck() {
    if (stopping) return;
    sessionTimer = clock.setTimeout(() => {
      scheduleSessionCheck();
      void checkSessions();
    }, SESSION_CHECK_MS);
  }
  async function checkSessions() {
    // 只判斷查詢當下已登記的連線；查詢期間新建立的連線留給下一次
    const snapshot = [...wsSession];
    if (!snapshot.length) return;
    try {
      const live = await identity.liveSessionHashes(snapshot.map(([, info]) => info.hash));
      if (stopping) return;
      endSession(snapshot.filter(([ws, info]) => wsSession.has(ws) && !live.has(info.hash)).map(([ws]) => ws));
    } catch (e) {
      log.error('session check failed', { error: String(e) });
    }
  }
  scheduleSessionCheck();

  async function purge() {
    try {
      const now = clock.now();
      const n = await purgeOldMatches(db, now);
      await external.reapExpired();
      await matches.reapSuspended();
      await db.deleteFrom('sessions').where('expires_at', '<', now).execute();
      await db.deleteFrom('email_tokens').where('expires_at', '<', now - 24 * 3600_000).execute();
      if (n) log.info('purged casual matches', { count: n });
    } catch (e) {
      log.error('purge failed', { error: String(e) });
    }
  }
  const purgeTimer = setInterval(() => void purge(), PURGE_EVERY_MS);
  purgeTimer.unref();
  const firstPurge = setTimeout(() => void purge(), 60_000);
  firstPurge.unref();

  return {
    http,
    app,
    ctx: { db, identity, lobby, matches, hub },
    async drain() {
      while (background.size) await Promise.allSettled([...background]);
    },
    listen(port = env.PORT, host = env.HOST) {
      return new Promise((res, rej) => {
        http.once('error', rej);
        http.listen(port, host, () => {
          const addr = http.address();
          res(typeof addr === 'object' && addr ? addr.port : port);
        });
      });
    },
    /** 優雅關機：停止接收新連線與指令、寫入快照，再關閉連線（SPEC §13） */
    async close() {
      if (stopping) return;
      stopping = true;
      clearInterval(heartbeat);
      clearInterval(purgeTimer);
      clearTimeout(firstPurge);
      sessionTimer?.cancel();
      mailLimit.close();
      const closed = new Promise<void>((r) => http.close(() => r()));
      await matches.shutdown();
      for (const ws of wss.clients) ws.close(1012, 'restarting');
      wss.close();
      http.closeAllConnections();
      await closed;
      await bots.close();
      await db.destroy();
    },
  };
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}
