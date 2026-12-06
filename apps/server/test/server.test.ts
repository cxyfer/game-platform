import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { seatViewer } from '@platform/game-sdk';
import { FakeClock, ladderFor, rateLimitKey, settle, signedHeaders, silentLogger, type Mailer, type PasswordHasher } from '@platform/core';
import type { ServerMsg } from '@platform/protocol';
import { sample } from '@sample/rules';
import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createPlatformServer, type PlatformServer } from '../src/app';
import { WorkerBotPool } from '../src/bot-pool';
import { clientIp } from '../src/client-ip';
import { loadConfig } from '../src/config';
import { createOAuthProviders, type OAuthProvider } from '../src/oauth';
import { createMailer } from '../src/services';

const ORIGIN = 'http://localhost:5173';
const fastPacing = { botWindow: [0, 0] as [number, number], botDecision: [0, 0] as [number, number], allBotStep: 0 };
const fakeHasher: PasswordHasher = { hash: async (p) => `x:${p}`, verify: async (h, p) => h === `x:${p}` };

/** 記錄每封信的收件人、主旨與內文；比照 core testkit 的 OutboxMailer */
class Outbox implements Mailer {
  sent: Array<{ to: string; subject: string; text: string }> = [];
  async send(to: string, subject: string, text: string) {
    this.sent.push({ to, subject, text });
  }
  /** 最後一封信的 token */
  token() {
    return Outbox.tokenOf(this.sent.at(-1)!.text);
  }
  /** 寄給某個收件人的信（Email 不分大小寫，依寄出順序） */
  to(email: string) {
    const e = email.trim().toLowerCase();
    return this.sent.filter((m) => m.to.toLowerCase() === e);
  }
  /** 某個收件人最後一封信的 token；沒收到信就丟錯 */
  tokenFor(email: string) {
    const mails = this.to(email);
    if (!mails.length) throw new Error(`no mail sent to ${email}`);
    return Outbox.tokenOf(mails.at(-1)!.text);
  }
  private static tokenOf(text: string) {
    const m = text.match(/token=([^\s]+)/);
    if (!m) throw new Error('no token in mail');
    return decodeURIComponent(m[1]!);
  }
}

/** 記錄寄信請求，但 send 永遠不 resolve：模擬寄信服務不回應（ID-04l）。用 `boot(..., { mailer: new HangingMailer() })` 注入 */
class HangingMailer extends Outbox {
  override send(to: string, subject: string, text: string): Promise<void> {
    this.sent.push({ to, subject, text });
    return new Promise<void>(() => {});
  }
}

const servers: PlatformServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function boot(dbUrl = 'sqlite::memory:', extra: Record<string, string> = {}, serverOpts: Partial<Parameters<typeof createPlatformServer>[0]> = {}) {
  const rawEnv = { NODE_ENV: 'test', DATABASE_URL: dbUrl, PUBLIC_ORIGIN: ORIGIN, BOT_WORKERS: '0', ...extra };
  const config = loadConfig(rawEnv);
  // serverOpts 可注入自己的 Outbox 子類（如 HangingMailer）；沒給就用一般的 Outbox
  const mailer = (serverOpts.mailer === undefined ? new Outbox() : serverOpts.mailer) as Outbox;
  const server = await createPlatformServer({ config, log: silentLogger, hasher: fakeHasher, pacing: fastPacing, env: rawEnv, ...serverOpts, mailer });
  servers.push(server);
  const port = await server.listen(0, '127.0.0.1');
  return { server, port, base: `http://127.0.0.1:${port}`, mailer };
}

/** 帶 cookie 的簡易 HTTP 用戶端 */
class Client {
  cookie = '';
  constructor(private base: string) {}
  async req(method: string, path: string, body?: unknown, origin: string | null = ORIGIN, extraHeaders: Record<string, string> = {}) {
    const headers: Record<string, string> = { cookie: this.cookie, ...extraHeaders };
    if (origin) headers.origin = origin;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    const set = res.headers.getSetCookie();
    for (const c of set) {
      const [kv] = c.split(';');
      const [k, v] = kv!.split('=');
      const jar = new Map(this.cookie.split('; ').filter(Boolean).map((x) => x.split('=') as [string, string]));
      if (v === '' || /max-age=0/i.test(c)) jar.delete(k!);
      else jar.set(k!, v!);
      this.cookie = [...jar].map(([a, b]) => `${a}=${b}`).join('; ');
    }
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null, headers: res.headers };
  }
}

/** 每個請求都帶自帶的 X-Forwarded-For：TRUST_PROXY=true、一層代理時它就是用戶端位址（ID-09b）；改 ip 就換位址，cookie 不變 */
class ClientAt extends Client {
  constructor(
    base: string,
    public ip: string,
  ) {
    super(base);
  }
  override req(method: string, path: string, body?: unknown, origin: string | null = ORIGIN, extraHeaders: Record<string, string> = {}) {
    return super.req(method, path, body, origin, { 'x-forwarded-for': this.ip, ...extraHeaders });
  }
}

/**
 * 建立「已驗證 Email 的會員」並回傳其 Client：訪客 session → 申請註冊 → 在同一個瀏覽器開啟驗證連結（ID-04）。
 * 註冊流程再變時只需要改這一個 helper。
 */
async function verifiedEmailMember(
  base: string,
  mailer: Outbox,
  opts: { email?: string; password?: string; client?: Client } = {},
) {
  const email = (opts.email ?? 'ann@example.com').trim().toLowerCase();
  const password = opts.password ?? 'correct horse';
  const client = opts.client ?? new Client(base);
  // client 已有 session 時沿用（呼叫端可先對訪客做設定）；否則建立新的訪客 session
  const guest = client.cookie ? (await client.req('GET', '/api/me')).json.user : (await client.req('POST', '/api/session', {})).json.user;
  const reg = await client.req('POST', '/api/auth/register', { email, password });
  const verify = await client.req('POST', '/api/auth/verify', { token: mailer.tokenFor(email) });
  return { client, guest, email, password, reg, verify };
}

class Socket {
  msgs: ServerMsg[] = [];
  private waiters: Array<{ pred: (m: ServerMsg) => boolean; resolve: (m: ServerMsg) => void }> = [];
  /** 連線關閉時 resolve，帶關閉代碼與原因 */
  readonly closed: Promise<{ code: number; reason: string }>;
  constructor(readonly ws: WebSocket) {
    this.closed = new Promise((resolve) => ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() })));
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString()) as ServerMsg;
      this.msgs.push(m);
      this.waiters = this.waiters.filter((w) => (w.pred(m) ? (w.resolve(m), false) : true));
    });
  }
  static open(port: number, cookie: string, origin = ORIGIN): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie, origin } });
      const s = new Socket(ws);
      ws.once('open', () => resolve(s));
      ws.once('unexpected-response', (_req, res) => reject(new Error(`ws ${res.statusCode}`)));
      ws.once('error', reject);
    });
  }
  send(msg: unknown) {
    this.ws.send(JSON.stringify(msg));
  }
  wait<T extends ServerMsg['type']>(type: T, pred: (m: Extract<ServerMsg, { type: T }>) => boolean = () => true, ms = 10_000) {
    const hit = this.msgs.find((m) => m.type === type && pred(m as Extract<ServerMsg, { type: T }>));
    if (hit) return Promise.resolve(hit as Extract<ServerMsg, { type: T }>);
    return new Promise<Extract<ServerMsg, { type: T }>>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), ms);
      this.waiters.push({
        pred: (m) => m.type === type && pred(m as Extract<ServerMsg, { type: T }>),
        resolve: (m) => {
          clearTimeout(t);
          resolve(m as Extract<ServerMsg, { type: T }>);
        },
      });
    });
  }
  close() {
    this.ws.close();
  }
}

const settings = {
  gameId: 'sample',
  rulesetId: 'sample/solo@1',
  seats: 3,
  visibility: 'public',
  ranked: false,
  timing: 'standard',
  windowMode: 'standard',
  botFill: 'easy',
  spectators: true,
  gameOptions: {},
};

describe('HTTP 與安全（P-ID-01、P-ID-02、P-ID-08）', () => {
  it('healthz、訪客 session、Origin 檢查', async () => {
    const { base } = await boot();
    const c = new Client(base);
    expect((await c.req('GET', '/healthz')).json).toMatchObject({ ok: true, version: expect.any(String) });
    expect((await c.req('POST', '/api/session', {}, null)).status).toBe(403);
    expect((await c.req('POST', '/api/session', {}, 'https://evil.example')).status).toBe(403);
    expect((await c.req('GET', '/api/me')).status).toBe(401);
    const s = await c.req('POST', '/api/session', {});
    expect(s.json.user.kind).toBe('guest');
    expect(c.cookie).toMatch(/^fp_sid=/);
    expect((await c.req('GET', '/api/me')).json.user.id).toBe(s.json.user.id);
    // 再呼叫一次不會建立新的訪客
    expect((await c.req('POST', '/api/session', {})).json.user.id).toBe(s.json.user.id);
    const cfg = (await c.req('GET', '/api/config')).json;
    expect(cfg.games[0].rulesets.map((r: { id: string }) => r.id)).toEqual(['sample/solo@1', 'sample/teams@1']);
  });

  it('測試設施：Outbox 依收件人取信與 token；HangingMailer 記錄寄信但永不回應', async () => {
    const { base, mailer } = await boot();
    const { client, email } = await verifiedEmailMember(base, mailer, { email: 'Zed@Example.com' });
    expect(email).toBe('zed@example.com');
    expect(mailer.to('ZED@example.com')).toHaveLength(1);
    expect(mailer.to('ZED@example.com')[0]).toMatchObject({ to: 'zed@example.com', subject: expect.any(String), text: expect.stringContaining('token=') });
    expect(mailer.to('nobody@example.com')).toEqual([]);
    expect(() => mailer.tokenFor('nobody@example.com')).toThrow();
    expect((await client.req('GET', '/api/me')).json.user.emailVerified).toBe(true);
    const hang = new HangingMailer();
    let settled = false;
    void hang.send('a@example.com', 's', 'token=x').then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);
    expect(hang.tokenFor('a@example.com')).toBe('x');
  });

  it('[ID-09] 訪客建立依 IP 限流：預設每分鐘 20 次；RATE_LIMIT_SCALE 調整額度（端到端測試用它避免被 429）', async () => {
    const created = async (base: string, n: number) => {
      const out: number[] = [];
      for (let i = 0; i < n; i++) out.push((await new Client(base).req('POST', '/api/session', {})).status);
      return out;
    };
    const def = await boot();
    const statuses = await created(def.base, 21);
    expect(statuses.slice(0, 20).every((s) => s === 200)).toBe(true);
    expect(statuses[20]).toBe(429);
    const low = await boot('sqlite::memory:', { RATE_LIMIT_SCALE: '0.1' });
    expect(await created(low.base, 3)).toEqual([200, 200, 429]);
    const high = await boot('sqlite::memory:', { RATE_LIMIT_SCALE: '5' });
    expect((await created(high.base, 30)).every((s) => s === 200)).toBe(true);
  });

  it('前端靜態檔：SPA 路由回 index.html；找不到的資產回 404 而不是 HTML', async () => {
    const dist = mkdtempSync(join(tmpdir(), 'fp-web-'));
    dirs.push(dist);
    mkdirSync(join(dist, 'assets'));
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title></title><p>v1</p>');
    writeFileSync(join(dist, 'assets', 'app-1.js'), 'export {}');
    const { base } = await boot('sqlite::memory:', { WEB_DIST: dist });
    const page = await fetch(`${base}/room/abc`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(await page.text()).toContain('v1');
    const js = await fetch(`${base}/assets/app-1.js`);
    expect(js.headers.get('content-type')).toMatch(/javascript/);
    expect(js.headers.get('cache-control')).toContain('immutable');
    // 有預先壓縮檔時依 Accept-Encoding 送出（fetch 會自動解壓，所以用 node:http 看原始回應）
    writeFileSync(join(dist, 'assets', 'app-1.js.br'), brotliCompressSync('export {}'));
    const raw = await new Promise<{ enc?: string; type?: string; body: Buffer }>((ok, fail) => {
      httpGet(`${base}/assets/app-1.js`, { headers: { 'accept-encoding': 'gzip, br' } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (d: Buffer) => chunks.push(d));
        res.on('end', () => ok({ enc: res.headers['content-encoding'], type: res.headers['content-type'], body: Buffer.concat(chunks) }));
      }).on('error', fail);
    });
    expect(raw.enc).toBe('br');
    expect(raw.type).toMatch(/javascript/);
    expect(brotliDecompressSync(raw.body).toString()).toBe('export {}');
    expect((await fetch(`${base}/assets/app-0.js`)).status).toBe(404);
    // 重新建置前端後不必重啟；index.html 一律不快取
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title></title><p>v2</p>');
    for (const path of ['/', '/index.html', '/u/someone']) {
      const r = await fetch(base + path);
      expect(r.headers.get('cache-control')).toBe('no-cache');
      expect(await r.text()).toContain('v2');
    }
  });

  it('未知欄位與格式錯誤一律拒絕；改名套用暱稱規則', async () => {
    const { base } = await boot();
    const c = new Client(base);
    await c.req('POST', '/api/session', {});
    expect((await c.req('PATCH', '/api/me', { name: '範例牌局玩家', extra: 1 })).status).toBe(400);
    expect((await c.req('PATCH', '/api/me', { name: 'admin' })).json.error).toBe('nickname-reserved');
    expect((await c.req('PATCH', '/api/me', { name: '範例牌局玩家' })).json.user.name).toBe('範例牌局玩家');
  });

  it('[ID-07] 申請註冊與完成驗證時各輪換一次 session，原本的 session 失效；登入也輪換；登出後 session 失效', async () => {
    const { base, mailer } = await boot();
    const c = new Client(base);
    const guest = (await c.req('POST', '/api/session', {})).json.user;
    const beforeRegister = c.cookie;
    const reg = await c.req('POST', '/api/auth/register', { email: 'ann@example.com', password: 'correct horse' });
    expect(reg.status).toBe(200);
    expect(reg.json.user).toMatchObject({ id: guest.id, kind: 'guest', emailVerified: false, pendingEmail: 'ann@example.com' });
    expect(c.cookie).not.toBe(beforeRegister);
    expect((await fetch(`${base}/api/me`, { headers: { cookie: beforeRegister } })).status).toBe(401);
    const beforeVerify = c.cookie;
    expect((await c.req('POST', '/api/auth/verify', { token: mailer.tokenFor('ann@example.com') })).status).toBe(200);
    expect(c.cookie).not.toBe(beforeVerify);
    expect((await fetch(`${base}/api/me`, { headers: { cookie: beforeVerify } })).status).toBe(401);
    expect((await c.req('GET', '/api/me')).json.user).toMatchObject({ id: guest.id, kind: 'member', emailVerified: true, pendingEmail: null });
    await c.req('POST', '/api/auth/logout', {});
    expect((await c.req('GET', '/api/me')).status).toBe(401);
    const other = new Client(base);
    await other.req('POST', '/api/session', {});
    const beforeLogin = other.cookie;
    expect((await other.req('POST', '/api/auth/login', { email: 'ann@example.com', password: 'nope-nope' })).status).toBe(401);
    const login = await other.req('POST', '/api/auth/login', { email: 'ann@example.com', password: 'correct horse' });
    expect(login.json.user).toMatchObject({ id: guest.id, pendingEmail: null });
    expect(other.cookie).not.toBe(beforeLogin);
    expect((await fetch(`${base}/api/me`, { headers: { cookie: beforeLogin } })).status).toBe(401);
  });

  it('[ID-04] 申請註冊後仍是訪客、沒有憑證，/api/me 與 /api/session 帶申請中的 Email；申請中的 Email 不能登入；在同一個瀏覽器開啟連結後升級為會員', async () => {
    const { server, base, mailer } = await boot();
    const c = new Client(base);
    const guest = (await c.req('POST', '/api/session', {})).json.user;
    const reg = await c.req('POST', '/api/auth/register', { email: 'A@Example.com', password: 'correct horse' });
    expect(reg.json.user).toMatchObject({ id: guest.id, kind: 'guest', credentials: [], pendingEmail: 'a@example.com' });
    expect(await countRows(server.ctx.db, 'credentials')).toBe(0);
    expect(mailer.to('a@example.com')).toHaveLength(1);
    expect((await c.req('GET', '/api/me')).json.user.pendingEmail).toBe('a@example.com');
    expect((await c.req('POST', '/api/session', {})).json.user).toMatchObject({ id: guest.id, pendingEmail: 'a@example.com' });
    const login = await new Client(base).req('POST', '/api/auth/login', { email: 'a@example.com', password: 'correct horse' });
    expect(login.status).toBe(401);
    expect(login.json.error).toBe('bad-credentials');
    expect((await c.req('POST', '/api/auth/verify', { token: mailer.tokenFor('a@example.com') })).status).toBe(200);
    expect((await c.req('GET', '/api/me')).json.user).toMatchObject({ id: guest.id, kind: 'member', emailVerified: true, credentials: ['password'], pendingEmail: null });
    expect((await new Client(base).req('POST', '/api/auth/login', { email: 'a@example.com', password: 'correct horse' })).json.user.id).toBe(guest.id);
  });

  it('[ID-04r] 冷卻後由 /api/auth/resend 重寄：收到新的驗證信，舊的連結無效，新的連結可完成註冊', async () => {
    const clock = new FakeClock();
    const { base, mailer } = await boot('sqlite::memory:', {}, { clock });
    const c = new Client(base);
    await c.req('POST', '/api/session', {});
    await c.req('POST', '/api/auth/register', { email: 'a@example.com', password: 'correct horse' });
    const first = mailer.tokenFor('a@example.com');
    await clock.advance(2 * 60_000);
    expect((await c.req('POST', '/api/auth/resend', {})).status).toBe(200);
    expect(mailer.to('a@example.com')).toHaveLength(2);
    const second = mailer.tokenFor('a@example.com');
    const stale = await c.req('POST', '/api/auth/verify', { token: first });
    expect(stale.status).toBe(400);
    expect(stale.json.error).toBe('bad-token');
    expect((await c.req('POST', '/api/auth/verify', { token: second })).status).toBe(200);
    expect((await c.req('GET', '/api/me')).json.user).toMatchObject({ kind: 'member', emailVerified: true });
    // 沒有申請中的註冊、也沒有未驗證的憑證時沒有東西可以重寄
    expect((await c.req('POST', '/api/auth/resend', {})).json.error).toBe('nothing-to-verify');
  });

  it('[ID-04b] 已有密碼憑證的會員以另一個 Email 申請：回 already-has-password，沒有寄出驗證信', async () => {
    const { base, mailer } = await boot();
    const { client } = await verifiedEmailMember(base, mailer, { email: 'a@example.com' });
    const r = await client.req('POST', '/api/auth/register', { email: 'b@example.com', password: 'correct horse' });
    expect(r.status).toBe(409);
    expect(r.json.error).toBe('already-has-password');
    expect(mailer.to('b@example.com')).toEqual([]);
    expect((await client.req('GET', '/api/me')).json.user).toMatchObject({ credentials: ['password'], emailVerified: true, pendingEmail: null });
  });

  it('寄信失敗時申請已輪換的 session 仍寫進 cookie：回應是錯誤，但新的 cookie 有效、舊的失效', async () => {
    class FailingMailer extends Outbox {
      override async send(): Promise<void> {
        throw new Error('smtp down');
      }
    }
    const { base } = await boot('sqlite::memory:', {}, { mailer: new FailingMailer() });
    const c = new Client(base);
    const guest = (await c.req('POST', '/api/session', {})).json.user;
    const before = c.cookie;
    const r = await c.req('POST', '/api/auth/register', { email: 'a@example.com', password: 'correct horse' });
    expect(r.status).toBe(500);
    expect(c.cookie).not.toBe(before);
    expect((await fetch(`${base}/api/me`, { headers: { cookie: before } })).status).toBe(401);
    expect((await c.req('GET', '/api/me')).json.user).toMatchObject({ id: guest.id, kind: 'guest' });
  });

  it('[ID-04f] 在其他身分的瀏覽器開啟註冊連結：其他訪客與登入成乙的瀏覽器都回 403 verify-wrong-user，甲仍沒有憑證、連結仍可使用；甲的瀏覽器開啟就註冊成功', async () => {
    const { server, base, mailer } = await boot();
    const owner = new Client(base);
    const ownerUser = (await owner.req('POST', '/api/session', {})).json.user;
    await owner.req('POST', '/api/auth/register', { email: 'a@example.com', password: 'correct horse' });
    // 先取下甲的連結：之後替乙註冊會寄出別的信
    const t = mailer.tokenFor('a@example.com');
    const stranger = new Client(base);
    const strangerUser = (await stranger.req('POST', '/api/session', {})).json.user;
    const { client: b, guest: bUser } = await verifiedEmailMember(base, mailer, { email: 'b@example.com' });
    for (const [opener, openerUser] of [
      [stranger, strangerUser],
      [b, bUser],
    ] as const) {
      const before = opener.cookie;
      const r = await opener.req('POST', '/api/auth/verify', { token: t });
      expect(r.status).toBe(403);
      expect(r.json.error).toBe('verify-wrong-user');
      // 開啟者的 session 與身分都不變
      expect(opener.cookie).toBe(before);
      expect((await opener.req('GET', '/api/me')).json.user.id).toBe(openerUser.id);
      expect((await owner.req('GET', '/api/me')).json.user).toMatchObject({ id: ownerUser.id, kind: 'guest', credentials: [], pendingEmail: 'a@example.com' });
      expect(await server.ctx.db.selectFrom('credentials').select('id').where('subject', '=', 'a@example.com').execute()).toEqual([]);
    }
    expect((await stranger.req('GET', '/api/me')).json.user).toMatchObject({ kind: 'guest', credentials: [] });
    expect((await owner.req('POST', '/api/auth/verify', { token: t })).status).toBe(200);
    expect((await owner.req('GET', '/api/me')).json.user).toMatchObject({ id: ownerUser.id, kind: 'member', emailVerified: true, credentials: ['password'] });
  });

  it('沒有 session 時開啟驗證連結回 401，連結仍可使用', async () => {
    const { base, mailer } = await boot();
    const owner = new Client(base);
    await owner.req('POST', '/api/session', {});
    await owner.req('POST', '/api/auth/register', { email: 'a@example.com', password: 'correct horse' });
    const t = mailer.tokenFor('a@example.com');
    const r = await new Client(base).req('POST', '/api/auth/verify', { token: t });
    expect(r.status).toBe(401);
    expect(r.json.error).toBe('unauthorized');
    expect((await owner.req('POST', '/api/auth/verify', { token: t })).status).toBe(200);
  });

  it('[ID-04f] 複製了甲申請前 cookie 的人重新申請：那個 cookie 已沒有 session（401），甲開啟連結後的密碼是甲設定的那組', async () => {
    const { base, mailer } = await boot();
    const a = new Client(base);
    const aUser = (await a.req('POST', '/api/session', {})).json.user;
    const copied = new Client(base);
    copied.cookie = a.cookie;
    expect((await a.req('POST', '/api/auth/register', { email: 'a@example.com', password: 'password-of-a' })).status).toBe(200);
    const again = await copied.req('POST', '/api/auth/register', { email: 'a@example.com', password: 'password-of-attacker' });
    expect(again.status).toBe(401);
    expect(again.json.error).toBe('unauthorized');
    // 只寄出甲那一封
    expect(mailer.to('a@example.com')).toHaveLength(1);
    expect((await a.req('POST', '/api/auth/verify', { token: mailer.tokenFor('a@example.com') })).status).toBe(200);
    expect((await new Client(base).req('POST', '/api/auth/login', { email: 'a@example.com', password: 'password-of-a' })).json.user.id).toBe(aUser.id);
    const bad = await new Client(base).req('POST', '/api/auth/login', { email: 'a@example.com', password: 'password-of-attacker' });
    expect(bad.status).toBe(401);
    expect(bad.json.error).toBe('bad-credentials');
  });

  it('[ID-04f] 複製了甲申請前 cookie 的人與甲同時申請（兩個請求都已通過 session 檢查、正在雜湊）：甲先完成後，那個人的申請回 401，沒有留下 session、驗證信或連結；甲開啟連結後的密碼是甲設定的那組', async () => {
    // 依密碼分開暫停雜湊：兩個請求都在 session 檢查之後停在雜湊，再依序放行
    const gates = new Map<string, { entered: Promise<void>; release: () => void; enter: () => void; gate: Promise<void> }>();
    const gateOf = (p: string) => {
      let g = gates.get(p);
      if (!g) {
        let release!: () => void;
        let enter!: () => void;
        const gate = new Promise<void>((r) => (release = r));
        const entered = new Promise<void>((r) => (enter = r));
        gates.set(p, (g = { entered, release, enter, gate }));
      }
      return g;
    };
    const hasher: PasswordHasher = {
      hash: async (p) => {
        if (p.startsWith('held-')) {
          const g = gateOf(p);
          g.enter();
          await g.gate;
        }
        return fakeHasher.hash(p);
      },
      verify: fakeHasher.verify,
    };
    const { server, base, mailer } = await boot('sqlite::memory:', {}, { hasher });
    const a = new Client(base);
    const aUser = (await a.req('POST', '/api/session', {})).json.user;
    const copied = new Client(base);
    copied.cookie = a.cookie;
    const mine = a.req('POST', '/api/auth/register', { email: 'a@example.com', password: 'held-of-a' });
    const theirs = copied.req('POST', '/api/auth/register', { email: 'a@example.com', password: 'held-of-attacker' });
    await gateOf('held-of-a').entered;
    await gateOf('held-of-attacker').entered;
    gateOf('held-of-a').release();
    expect((await mine).status).toBe(200);
    const copiedCookie = copied.cookie;
    gateOf('held-of-attacker').release();
    const r = await theirs;
    expect(r.status).toBe(401);
    expect(r.json.error).toBe('unauthorized');
    // 沒有拿到新的 cookie，甲之外沒有其他 session；只寄出甲那一封、只有一個有效的連結
    expect(copied.cookie).toBe(copiedCookie);
    expect((await copied.req('GET', '/api/me')).status).toBe(401);
    expect(await server.ctx.db.selectFrom('sessions').select('token_hash').where('user_id', '=', aUser.id).execute()).toHaveLength(1);
    expect(mailer.to('a@example.com')).toHaveLength(1);
    const valid = await server.ctx.db.selectFrom('email_tokens').select('secret_hash').where('user_id', '=', aUser.id).where('used_at', 'is', null).execute();
    expect(valid).toEqual([{ secret_hash: await fakeHasher.hash('held-of-a') }]);
    expect((await a.req('POST', '/api/auth/verify', { token: mailer.tokenFor('a@example.com') })).status).toBe(200);
    // 甲的瀏覽器之外沒有任何 session 掛在升級後的會員上
    expect(await server.ctx.db.selectFrom('sessions').select('token_hash').where('user_id', '=', aUser.id).execute()).toHaveLength(1);
    expect((await new Client(base).req('POST', '/api/auth/login', { email: 'a@example.com', password: 'held-of-a' })).json.user.id).toBe(aUser.id);
    expect((await new Client(base).req('POST', '/api/auth/login', { email: 'a@example.com', password: 'held-of-attacker' })).status).toBe(401);
  });

  it('[ID-04f] 升級前留下的驗證連結由登入成乙的瀏覽器開啟：回 verify-wrong-user，Email 仍未驗證；甲登入後開啟同一個連結就驗證成功', async () => {
    const { server, base, mailer } = await boot();
    const db = server.ctx.db;
    // 甲：升級前留下、未驗證的 a@example.com（直接寫資料庫），收到重寄的驗證連結
    const a = new Client(base);
    const aUser = (await a.req('POST', '/api/session', {})).json.user;
    await db
      .insertInto('credentials')
      .values({ id: randomUUID(), user_id: aUser.id, type: 'password', subject: 'a@example.com', secret_hash: await fakeHasher.hash('legacy-pass'), verified_at: null, created_at: Date.now() })
      .execute();
    await db.updateTable('users').set({ kind: 'member' }).where('id', '=', aUser.id).execute();
    expect((await a.req('POST', '/api/auth/resend', {})).status).toBe(200);
    const t = mailer.tokenFor('a@example.com');
    const { client: b } = await verifiedEmailMember(base, mailer, { email: 'b@example.com' });
    const r = await b.req('POST', '/api/auth/verify', { token: t });
    expect(r.status).toBe(403);
    expect(r.json.error).toBe('verify-wrong-user');
    expect((await a.req('GET', '/api/me')).json.user).toMatchObject({ id: aUser.id, emailVerified: false });
    // 甲在另一個瀏覽器以舊密碼登入後開啟同一個連結
    const a2 = new Client(base);
    await a2.req('POST', '/api/session', {});
    expect((await a2.req('POST', '/api/auth/login', { email: 'a@example.com', password: 'legacy-pass' })).json.user.id).toBe(aUser.id);
    expect((await a2.req('POST', '/api/auth/verify', { token: t })).status).toBe(200);
    expect((await a2.req('GET', '/api/me')).json.user).toMatchObject({ id: aUser.id, kind: 'member', emailVerified: true });
  });
});

/** 假的 OAuth provider：記錄 complete 收到的授權碼與 verifier，授權碼 `bad` 代表 provider 拒絕 */
function fakeOAuth(who: { subject: string; displayName: string | null } = { subject: 'g-1', displayName: '小明' }) {
  const calls: Array<{ code: string; verifier: string }> = [];
  const provider: OAuthProvider = {
    authorizationURL(state) {
      const u = new URL('https://accounts.example/authorize');
      u.searchParams.set('state', state);
      return u;
    },
    async complete(code, verifier) {
      calls.push({ code, verifier });
      if (code === 'bad') throw new Error('invalid_grant');
      return who;
    },
  };
  return { provider, calls };
}

/**
 * 發起 OAuth（ID-08b：POST，回傳 `{ url }`），回傳 provider 授權網址上的 state（OAuth 交易 cookie 由 Client 的 cookie 罐保存）。
 * `body` 是發起的參數 `{ mode?: 'bind', next?: string }`
 */
async function startOAuth(client: Client, provider = 'google', body: { mode?: 'bind'; next?: string } = {}) {
  const r = await client.req('POST', `/api/auth/oauth/${provider}`, body);
  if (r.status !== 200) throw new Error(`oauth start ${r.status} ${JSON.stringify(r.json)}`);
  const url = new URL(r.json.url);
  return { res: r, url, state: url.searchParams.get('state')! };
}

/** 回應是否設定了（非清除的）OAuth 交易 cookie */
const setsOAuthCookie = (headers: Headers) => headers.getSetCookie().some((x) => x.startsWith('fp_oauth=') && !/max-age=0/i.test(x));

const countRows = async (db: PlatformServer['ctx']['db'], table: 'users' | 'credentials' | 'sessions') =>
  Number((await db.selectFrom(table).select(sql<number>`count(*)`.as('n')).executeTakeFirstOrThrow()).n);

/** 為某位使用者寫入升級前留下、未驗證的密碼憑證（直接寫資料庫，密碼 legacy-pass），並把他設成會員 */
async function addLegacyEmail(db: PlatformServer['ctx']['db'], userId: string, email: string) {
  await db
    .insertInto('credentials')
    .values({ id: randomUUID(), user_id: userId, type: 'password', subject: email, secret_hash: await fakeHasher.hash('legacy-pass'), verified_at: null, created_at: Date.now() })
    .execute();
  await db.updateTable('users').set({ kind: 'member' }).where('id', '=', userId).execute();
}

describe('身分的既有行為（ID-01～ID-10，harden-login A1）', () => {
  it('[ID-01] 首次造訪自動建立訪客與 session；再次造訪沿用同一位使用者，不建立新使用者', async () => {
    const { server, base } = await boot();
    const c = new Client(base);
    expect(c.cookie).toBe('');
    const first = await c.req('POST', '/api/session', {});
    expect(first.status).toBe(200);
    expect(first.json.user.kind).toBe('guest');
    expect(first.headers.getSetCookie().some((x) => x.startsWith('fp_sid='))).toBe(true);
    expect(await countRows(server.ctx.db, 'users')).toBe(1);
    const again = await c.req('POST', '/api/session', {});
    expect(again.json.user.id).toBe(first.json.user.id);
    expect(again.headers.getSetCookie()).toEqual([]);
    expect(await countRows(server.ctx.db, 'users')).toBe(1);
    expect(await countRows(server.ctx.db, 'sessions')).toBe(1);
  });

  it('[ID-02] session cookie 在 HTTPS 對外網址時帶 HttpOnly、SameSite=Lax、Secure，值是隨機 token 且與使用者 id 無關；HTTP 時不帶 Secure', async () => {
    const https = 'https://platform.example';
    const { server, base } = await boot('sqlite::memory:', { PUBLIC_ORIGIN: https });
    const res = await fetch(`${base}/api/session`, { method: 'POST', headers: { origin: https, 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(200);
    const user = (await res.json()).user;
    const cookie = res.headers.getSetCookie().find((x) => x.startsWith('__Host-fp_sid='))!;
    expect(cookie).toBeTruthy();
    expect(cookie).toMatch(/;\s*HttpOnly/i);
    expect(cookie).toMatch(/;\s*SameSite=Lax/i);
    expect(cookie).toMatch(/;\s*Secure/i);
    const value = decodeURIComponent(cookie.split(';')[0]!.split('=')[1]!);
    expect(value).not.toContain(user.id);
    expect(value.length).toBeGreaterThanOrEqual(32);
    const row = await server.ctx.db.selectFrom('sessions').selectAll().executeTakeFirstOrThrow();
    expect(row.token_hash).toBe(createHash('sha256').update(value).digest('hex'));

    const plain = await boot();
    const r2 = await new Client(plain.base).req('POST', '/api/session', {});
    const c2 = r2.headers.getSetCookie().find((x) => x.startsWith('fp_sid='))!;
    expect(c2).toMatch(/;\s*HttpOnly/i);
    expect(c2).toMatch(/;\s*SameSite=Lax/i);
    expect(c2).not.toMatch(/Secure/i);
  });

  it('[ID-03] 只提供已設定的 OAuth：公開設定中 Google 啟用、Discord 停用，Discord 的發起回傳找不到', async () => {
    const google = fakeOAuth();
    const { base } = await boot('sqlite::memory:', {}, { oauth: { google: google.provider } });
    const c = new Client(base);
    expect((await c.req('GET', '/api/config')).json.oauth).toEqual({ google: true, discord: false });
    expect((await c.req('POST', '/api/auth/oauth/discord', {})).status).toBe(404);
    const started = await c.req('POST', '/api/auth/oauth/google', {});
    expect(started.status).toBe(200);
    expect(started.json.url).toContain('https://accounts.example/authorize');
  });

  it('[ID-03a] OAuth 登入只取穩定 id 與顯示名稱：訪客升級為會員並採用顯示名稱，之後以同一個 id 登入回到同一位使用者', async () => {
    const google = fakeOAuth({ subject: 'g-1', displayName: '小明' });
    const { base } = await boot('sqlite::memory:', {}, { oauth: { google: google.provider } });
    const a = new Client(base);
    const guest = (await a.req('POST', '/api/session', {})).json.user;
    const { state } = await startOAuth(a);
    const done = await a.req('GET', `/api/auth/oauth/google/callback?code=ok&state=${state}`);
    expect(done.status).toBe(302);
    const me = (await a.req('GET', '/api/me')).json.user;
    expect(me).toMatchObject({ id: guest.id, kind: 'member', name: '小明', credentials: ['google'] });
    // 另一個沒有 session 的瀏覽器以同一個 provider id 登入，回到同一位使用者
    const b = new Client(base);
    const { state: s2 } = await startOAuth(b);
    await b.req('GET', `/api/auth/oauth/google/callback?code=ok&state=${s2}`);
    expect((await b.req('GET', '/api/me')).json.user).toMatchObject({ id: guest.id, name: '小明' });
  });

  it('[ID-03c] callback 的 state 與發起時不符：導回登入頁並顯示 state 錯誤，沒有向 provider 換取授權碼，也沒有建立使用者、憑證或 session', async () => {
    const google = fakeOAuth();
    const { server, base } = await boot('sqlite::memory:', {}, { oauth: { google: google.provider } });
    const c = new Client(base);
    await startOAuth(c);
    const db = server.ctx.db;
    const before = [await countRows(db, 'users'), await countRows(db, 'credentials'), await countRows(db, 'sessions')];
    const r = await c.req('GET', '/api/auth/oauth/google/callback?code=ok&state=not-the-state');
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe(`${ORIGIN}/login?error=oauth-state`);
    expect(google.calls).toEqual([]);
    expect([await countRows(db, 'users'), await countRows(db, 'credentials'), await countRows(db, 'sessions')]).toEqual(before);
    expect(r.headers.getSetCookie().some((x) => x.startsWith('fp_sid=') && !/max-age=0/i.test(x))).toBe(false);
    // 交易 cookie 用過就清掉：同一個 state 再來一次也不行
    const replay = await c.req('GET', '/api/auth/oauth/google/callback?code=ok&state=whatever');
    expect(replay.headers.get('location')).toBe(`${ORIGIN}/login?error=oauth-state`);
    expect(google.calls).toEqual([]);
    // 完全沒有發起過（沒有交易 cookie）一樣不改變任何身分
    const fresh = await new Client(base).req('GET', '/api/auth/oauth/google/callback?code=ok&state=x');
    expect(fresh.headers.get('location')).toBe(`${ORIGIN}/login?error=oauth-state`);
    expect(google.calls).toEqual([]);
    expect([await countRows(db, 'users'), await countRows(db, 'credentials'), await countRows(db, 'sessions')]).toEqual(before);
  });

  it('[ID-03d] OAuth 使用 PKCE：授權網址帶 S256 的 code challenge，換取授權碼時的 verifier 與它相符', async () => {
    const real = createOAuthProviders(loadConfig({ NODE_ENV: 'test', PUBLIC_ORIGIN: ORIGIN, OAUTH_GOOGLE_CLIENT_ID: 'cid', OAUTH_GOOGLE_CLIENT_SECRET: 'secret' })).google!;
    expect(real).toBeTruthy();
    const verifiers: string[] = [];
    // 授權網址用真的 provider 產生；只把向 Google 換取授權碼的網路請求換掉，並記下它收到的 verifier
    const wrapped: OAuthProvider = {
      authorizationURL: (state, verifier) => real.authorizationURL(state, verifier),
      async complete(_code, verifier) {
        verifiers.push(verifier);
        return { subject: 'g-1', displayName: null };
      },
    };
    const { base } = await boot('sqlite::memory:', {}, { oauth: { google: wrapped } });
    const c = new Client(base);
    const { url, state } = await startOAuth(c);
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    const challenge = url.searchParams.get('code_challenge')!;
    expect(challenge).toBeTruthy();
    const done = await c.req('GET', `/api/auth/oauth/google/callback?code=ok&state=${state}`);
    expect(done.status).toBe(302);
    expect(verifiers).toHaveLength(1);
    expect(createHash('sha256').update(verifiers[0]!).digest('base64url')).toBe(challenge);
  });

  it('[ID-04k] 登入錯誤不洩漏帳號是否存在：錯誤密碼與不存在的 Email 回應的狀態碼與內容相同', async () => {
    const { base, mailer } = await boot();
    await verifiedEmailMember(base, mailer, { email: 'a@example.com', password: 'correct horse' });
    const wrongPassword = await new Client(base).req('POST', '/api/auth/login', { email: 'a@example.com', password: 'wrong password' });
    const noAccount = await new Client(base).req('POST', '/api/auth/login', { email: 'z@example.com', password: 'wrong password' });
    expect(wrongPassword.status).toBe(401);
    expect(noAccount.status).toBe(wrongPassword.status);
    expect(noAccount.json).toEqual(wrongPassword.json);
    expect(wrongPassword.json.error).toBe('bad-credentials');
  });

  it('[ID-04m] 密碼只接受 8 到 128 個字元：7 與 129 個字元回傳 bad-request 且沒有寄出驗證信，8 與 128 個字元可以申請', async () => {
    const { base, mailer } = await boot();
    for (const [n, ok] of [[7, false], [129, false], [8, true], [128, true]] as const) {
      const c = new Client(base);
      await c.req('POST', '/api/session', {});
      const email = `pw${n}@example.com`;
      const r = await c.req('POST', '/api/auth/register', { email, password: 'p'.repeat(n) });
      if (ok) {
        expect(r.status).toBe(200);
        expect(mailer.to(email)).toHaveLength(1);
      } else {
        expect(r.status).toBe(400);
        expect(r.json.error).toBe('bad-request');
        expect(mailer.to(email)).toEqual([]);
      }
    }
  });

  it('[ID-07a] 登出其他裝置：他在甲選擇後乙的 session 失效，甲的 session 仍有效', async () => {
    const { base, mailer } = await boot();
    const { client: a, email, password } = await verifiedEmailMember(base, mailer, { email: 'dev@example.com' });
    const b = new Client(base);
    expect((await b.req('POST', '/api/auth/login', { email, password })).status).toBe(200);
    expect((await a.req('GET', '/api/me')).status).toBe(200);
    expect((await b.req('GET', '/api/me')).status).toBe(200);
    const r = await a.req('POST', '/api/auth/logout-others', {});
    expect(r.status).toBe(200);
    expect((await b.req('GET', '/api/me')).status).toBe(401);
    expect((await a.req('GET', '/api/me')).status).toBe(200);
  });

  it('[ID-07b] 登出：回應清除 session cookie，帶著原本 cookie 取得自己的帳號資料回傳 401', async () => {
    const { base, mailer } = await boot();
    const { client } = await verifiedEmailMember(base, mailer, { email: 'out@example.com' });
    const oldCookie = client.cookie;
    expect((await client.req('GET', '/api/me')).status).toBe(200);
    const out = await client.req('POST', '/api/auth/logout', {});
    expect(out.status).toBe(200);
    const cleared = out.headers.getSetCookie().find((x) => x.startsWith('fp_sid='))!;
    expect(cleared).toMatch(/^fp_sid=;/);
    expect(cleared).toMatch(/max-age=0/i);
    const replay = await fetch(`${base}/api/me`, { headers: { cookie: oldCookie } });
    expect(replay.status).toBe(401);
  });

  it('[ID-08] 會改變狀態的請求檢查 Origin：其他網站或沒有 Origin 的 POST／PATCH 被拒絕，帶著 cookie 也沒有任何狀態改變', async () => {
    const { base, mailer } = await boot();
    const { client, guest } = await verifiedEmailMember(base, mailer, { email: 'me@example.com' });
    const name = async () => (await client.req('GET', '/api/me')).json.user.name;
    const before = await name();
    for (const origin of ['https://evil.example', null]) {
      const patch = await client.req('PATCH', '/api/me', { name: '被改掉了' }, origin);
      expect(patch.status).toBe(403);
      expect(patch.json.error).toBe('bad-origin');
      expect((await client.req('POST', '/api/auth/logout-others', {}, origin)).status).toBe(403);
      expect((await client.req('POST', '/api/auth/logout', {}, origin)).status).toBe(403);
    }
    // session 沒有被登出、暱稱沒有被改
    const me = await client.req('GET', '/api/me');
    expect(me.status).toBe(200);
    expect(me.json.user.id).toBe(guest.id);
    expect(await name()).toBe(before);
    // 允許的 Origin 照常運作
    expect((await client.req('PATCH', '/api/me', { name: '範例牌局玩家' })).status).toBe(200);
  });

  it('[ID-08b] 跨站發起 OAuth：其他網站或沒有 Origin 的 POST、以及舊的 GET 都被拒絕，沒有授權網址、沒有 OAuth 交易 cookie，也沒有建立使用者', async () => {
    const google = fakeOAuth();
    const { server, base } = await boot('sqlite::memory:', {}, { oauth: { google: google.provider } });
    for (const origin of ['https://evil.example', null]) {
      const c = new Client(base);
      const r = await c.req('POST', '/api/auth/oauth/google', {}, origin);
      expect(r.status).toBe(403);
      expect(r.json.error).toBe('bad-origin');
      expect(r.json.url).toBeUndefined();
      expect(r.headers.get('location')).toBeNull();
      expect(setsOAuthCookie(r.headers)).toBe(false);
    }
    for (const path of ['/api/auth/oauth/google', '/api/auth/oauth/google?mode=bind']) {
      const r = await new Client(base).req('GET', path);
      expect(r.status).toBe(404);
      expect(r.headers.get('location')).toBeNull();
      expect(r.json.url).toBeUndefined();
      expect(setsOAuthCookie(r.headers)).toBe(false);
    }
    expect(await countRows(server.ctx.db, 'users')).toBe(0);
  });

  it('[ID-08b] 平台頁面發起 OAuth：允許的 Origin 的 POST 回傳 provider 授權網址，並設定 OAuth 交易 cookie', async () => {
    const google = fakeOAuth();
    const { base } = await boot('sqlite::memory:', {}, { oauth: { google: google.provider } });
    const c = new Client(base);
    await c.req('POST', '/api/session', {});
    const r = await c.req('POST', '/api/auth/oauth/google', {});
    expect(r.status).toBe(200);
    expect(r.headers.get('location')).toBeNull();
    const url = new URL(r.json.url);
    expect(url.origin + url.pathname).toBe('https://accounts.example/authorize');
    expect(url.searchParams.get('state')).toBeTruthy();
    const cookie = r.headers.getSetCookie().find((x) => x.startsWith('fp_oauth='))!;
    expect(cookie).toMatch(/;\s*HttpOnly/i);
    expect(cookie).toMatch(/;\s*SameSite=Lax/i);
    // 綁定模式一樣以 POST 發起
    const bind = await c.req('POST', '/api/auth/oauth/google', { mode: 'bind' });
    expect(bind.status).toBe(200);
    expect(setsOAuthCookie(bind.headers)).toBe(true);
  });

  it('OAuth 發起的參數不合法（未知的 mode）時回 bad-request，不建立使用者也不設定 OAuth 交易 cookie', async () => {
    const google = fakeOAuth();
    const { server, base } = await boot('sqlite::memory:', {}, { oauth: { google: google.provider } });
    const r = await new Client(base).req('POST', '/api/auth/oauth/google', { mode: 'steal' });
    expect(r.status).toBe(400);
    expect(setsOAuthCookie(r.headers)).toBe(false);
    expect(await countRows(server.ctx.db, 'users')).toBe(0);
  });

  it('[ID-09] 認證端點依用戶端位址限流：同一位址用不同 Email 用完登入額度後，再送一次回傳 429（重設請求同樣被擋）', async () => {
    const { base } = await boot();
    const statuses: number[] = [];
    for (let i = 0; i < 20; i++) statuses.push((await new Client(base).req('POST', '/api/auth/login', { email: `u${i}@example.com`, password: 'wrong password' })).status);
    expect(statuses.every((s) => s === 401)).toBe(true);
    const over = await new Client(base).req('POST', '/api/auth/login', { email: 'u99@example.com', password: 'wrong password' });
    expect(over.status).toBe(429);
    expect(over.json.error).toBe('rate-limited');
    expect((await new Client(base).req('POST', '/api/auth/reset-request', { email: 'u1@example.com' })).status).toBe(429);
  });

  it('[ID-09a] 同一位址對同一 Email 連續登入失敗逐步延遲；成功登入後重置', async () => {
    const { base, mailer } = await boot();
    await verifiedEmailMember(base, mailer, { email: 'a@example.com', password: 'correct horse' });
    const timed = async (password: string) => {
      const t0 = Date.now();
      const r = await new Client(base).req('POST', '/api/auth/login', { email: 'a@example.com', password });
      return { ms: Date.now() - t0, status: r.status };
    };
    const first = await timed('wrong password');
    await timed('wrong password');
    await timed('wrong password');
    const fourth = await timed('wrong password');
    expect(first.status).toBe(401);
    expect(fourth.status).toBe(401);
    expect(fourth.ms).toBeGreaterThanOrEqual(first.ms + 300);
    // 成功登入一次後重置，再以錯誤密碼登入沒有額外延遲
    expect((await timed('correct horse')).status).toBe(200);
    const afterReset = await timed('wrong password');
    expect(afterReset.status).toBe(401);
    expect(afterReset.ms).toBeLessThan(fourth.ms / 2);
  });

  it('[ID-10] 沒有寄信設定時停用 Email 註冊與重設，公開設定中 Email 為停用，訪客與 OAuth 照常可用', async () => {
    // 沒有 SMTP、也沒有開啟把信件印到 log：由設定建立的寄信服務是 null
    const config = loadConfig({ NODE_ENV: 'test', MAIL_TO_LOG: 'false', PUBLIC_ORIGIN: ORIGIN });
    expect(createMailer(config, silentLogger)).toBeNull();
    const google = fakeOAuth();
    const { server, base } = await boot('sqlite::memory:', { MAIL_TO_LOG: 'false' }, { mailer: null, oauth: { google: google.provider } });
    const c = new Client(base);
    const guest = (await c.req('POST', '/api/session', {})).json.user;
    expect(guest.kind).toBe('guest');
    expect((await c.req('GET', '/api/config')).json.email).toBe(false);
    const reg = await c.req('POST', '/api/auth/register', { email: 'a@example.com', password: 'correct horse' });
    expect(reg.status).toBe(503);
    expect(reg.json.error).toBe('email-disabled');
    const reset = await c.req('POST', '/api/auth/reset-request', { email: 'a@example.com' });
    expect(reset.status).toBe(503);
    expect(reset.json.error).toBe('email-disabled');
    // 訪客仍是訪客、沒有留下憑證；OAuth 照常可用
    expect((await c.req('GET', '/api/me')).json.user).toMatchObject({ id: guest.id, kind: 'guest' });
    expect(await countRows(server.ctx.db, 'credentials')).toBe(0);
    const { state } = await startOAuth(c);
    await c.req('GET', `/api/auth/oauth/google/callback?code=ok&state=${state}`);
    expect((await c.req('GET', '/api/me')).json.user).toMatchObject({ id: guest.id, kind: 'member' });
  });
});

describe('完成註冊驗證時取代他人未驗證的同 Email 憑證（ID-04c、ID-04e，harden-login B4）', () => {
  it('[ID-04c][ID-04e] 乙完成驗證後甲降回訪客、無法再以舊密碼登入，session 保留；兩人已開啟的即時連線都換成新的身分', async () => {
    const { server, base, port, mailer } = await boot();
    const db = server.ctx.db;
    // 甲：升級前留下、未驗證的 v@example.com（直接寫資料庫）
    const a = new Client(base);
    const aUser = (await a.req('POST', '/api/session', {})).json.user;
    await db
      .insertInto('credentials')
      .values({ id: randomUUID(), user_id: aUser.id, type: 'password', subject: 'v@example.com', secret_hash: await fakeHasher.hash('legacy-pass'), verified_at: null, created_at: Date.now() })
      .execute();
    await db.updateTable('users').set({ kind: 'member' }).where('id', '=', aUser.id).execute();
    expect((await a.req('GET', '/api/me')).json.user).toMatchObject({ kind: 'member', credentials: ['password'] });
    // 乙申請註冊；兩人都在完成驗證之前開啟即時連線
    const b = new Client(base);
    const bUser = (await b.req('POST', '/api/session', {})).json.user;
    await b.req('POST', '/api/auth/register', { email: 'v@example.com', password: 'password-b' });
    const sa = await Socket.open(port, a.cookie);
    expect((await sa.wait('welcome')).user.kind).toBe('member');
    const sb = await Socket.open(port, b.cookie);
    expect((await sb.wait('welcome')).user.kind).toBe('guest');
    // 驗證完成之前，甲仍可登入
    expect((await new Client(base).req('POST', '/api/auth/login', { email: 'v@example.com', password: 'legacy-pass' })).json.user.id).toBe(aUser.id);
    expect((await b.req('POST', '/api/auth/verify', { token: mailer.tokenFor('v@example.com') })).status).toBe(200);

    expect((await a.req('GET', '/api/me')).json.user).toMatchObject({ id: aUser.id, kind: 'guest', name: aUser.name, credentials: [] });
    expect((await b.req('GET', '/api/me')).json.user).toMatchObject({ id: bUser.id, kind: 'member', emailVerified: true, credentials: ['password'] });
    const login = await new Client(base).req('POST', '/api/auth/login', { email: 'v@example.com', password: 'legacy-pass' });
    expect(login.status).toBe(401);
    expect(login.json.error).toBe('bad-credentials');

    // 第三人建房，兩條既有連線入房：座位上的身分是更新後的
    const host = new Client(base);
    await host.req('POST', '/api/session', {});
    const room = (await host.req('POST', '/api/rooms', { settings })).json;
    sa.send({ type: 'room.join', roomId: room.roomId });
    const stA = await sa.wait('room.state', (m) => m.room.seats.some((x) => x.user?.id === aUser.id));
    expect(stA.room.seats.find((x) => x.user?.id === aUser.id)!.user!.kind).toBe('guest');
    sb.send({ type: 'room.join', roomId: room.roomId });
    const stB = await sb.wait('room.state', (m) => m.room.seats.some((x) => x.user?.id === bUser.id));
    expect(stB.room.seats.find((x) => x.user?.id === bUser.id)!.user!.kind).toBe('member');
    sa.close();
    sb.close();
  });
});

describe('重設密碼（ID-04o、ID-04t，harden-login B3）', () => {
  it('[ID-04o] 帳號已有 Google 的未驗證 typo@example.com：重設請求的回應與一般 Email、不存在的 Email 相同，但沒有寄出重設信', async () => {
    const google = fakeOAuth({ subject: 'g-a', displayName: null });
    const { server, base, mailer } = await boot('sqlite::memory:', {}, { oauth: { google: google.provider } });
    const a = new Client(base);
    const aUser = (await a.req('POST', '/api/session', {})).json.user;
    const { state } = await startOAuth(a);
    await a.req('GET', `/api/auth/oauth/google/callback?code=ok&state=${state}`);
    await addLegacyEmail(server.ctx.db, aUser.id, 'typo@example.com');
    await verifiedEmailMember(base, mailer, { email: 'normal@example.com' });
    const ask = async (email: string) => {
      const r = await new Client(base).req('POST', '/api/auth/reset-request', { email });
      // 重設請求在背景處理（ID-04l）：等它結束再檢查 Outbox
      await server.drain();
      return { status: r.status, json: r.json };
    };
    const typo = await ask('typo@example.com');
    const normal = await ask('normal@example.com');
    const ghost = await ask('ghost@example.com');
    expect(normal).toEqual({ status: 200, json: { ok: true } });
    expect(typo).toEqual(normal);
    expect(ghost).toEqual(normal);
    expect(mailer.to('normal@example.com').at(-1)!.text).toContain('/reset?token=');
    expect(mailer.to('typo@example.com')).toEqual([]);
    expect((await a.req('GET', '/api/me')).json.user.credentials.sort()).toEqual(['google', 'password']);
  });

  it('[ID-04t] 寄出重設信後甲才綁上 Google：持有人使用連結回 bad-token，v@example.com 仍未驗證，甲的密碼與角色（v 在 ADMIN_EMAILS 內）都不變', async () => {
    const google = fakeOAuth({ subject: 'g-a', displayName: null });
    const { server, base, mailer } = await boot('sqlite::memory:', { ADMIN_EMAILS: 'v@example.com' }, { oauth: { google: google.provider } });
    const a = new Client(base);
    const aUser = (await a.req('POST', '/api/session', {})).json.user;
    await addLegacyEmail(server.ctx.db, aUser.id, 'v@example.com');
    expect((await new Client(base).req('POST', '/api/auth/reset-request', { email: 'v@example.com' })).status).toBe(200);
    await server.drain();
    const t = mailer.tokenFor('v@example.com');
    const { state } = await startOAuth(a);
    const bound = await a.req('GET', `/api/auth/oauth/google/callback?code=ok&state=${state}`);
    expect(bound.headers.get('location')).not.toContain('error=');
    const holder = new Client(base);
    const used = await holder.req('POST', '/api/auth/reset', { token: t, password: 'hijacked-password' });
    expect(used.status).toBe(400);
    expect(used.json.error).toBe('bad-token');
    const me = (await a.req('GET', '/api/me')).json.user;
    expect(me).toMatchObject({ id: aUser.id, role: 'user', emailVerified: false });
    expect(me.credentials.sort()).toEqual(['google', 'password']);
    expect((await new Client(base).req('POST', '/api/auth/login', { email: 'v@example.com', password: 'legacy-pass' })).json.user.id).toBe(aUser.id);
    expect((await new Client(base).req('POST', '/api/auth/login', { email: 'v@example.com', password: 'hijacked-password' })).status).toBe(401);
  });

  it('[ID-04t] 與重設交錯的 OAuth 綁定：callback 向 provider 換取身分期間持有人完成重設，callback 導回 oauth-failed，甲沒有 Google 憑證', async () => {
    let entered!: () => void;
    let release!: () => void;
    const inComplete = new Promise<void>((r) => (entered = r));
    const gate = new Promise<void>((r) => (release = r));
    const slow: OAuthProvider = {
      authorizationURL(state) {
        const u = new URL('https://accounts.example/authorize');
        u.searchParams.set('state', state);
        return u;
      },
      async complete() {
        entered();
        await gate;
        return { subject: 'g-a', displayName: null };
      },
    };
    const { server, base, mailer } = await boot('sqlite::memory:', {}, { oauth: { google: slow } });
    const a = new Client(base);
    const aUser = (await a.req('POST', '/api/session', {})).json.user;
    await addLegacyEmail(server.ctx.db, aUser.id, 'v@example.com');
    await new Client(base).req('POST', '/api/auth/reset-request', { email: 'v@example.com' });
    await server.drain();
    const t = mailer.tokenFor('v@example.com');
    const { state } = await startOAuth(a);
    const callback = a.req('GET', `/api/auth/oauth/google/callback?code=ok&state=${state}`);
    await inComplete;
    // 甲還沒有其他憑證，持有人的重設成功
    expect((await new Client(base).req('POST', '/api/auth/reset', { token: t, password: 'owner-password' })).status).toBe(200);
    release();
    const done = await callback;
    expect(done.status).toBe(302);
    expect(done.headers.get('location')).toBe(`${ORIGIN}/login?error=oauth-failed`);
    const creds = await server.ctx.db.selectFrom('credentials').select('type').where('user_id', '=', aUser.id).execute();
    expect(creds).toEqual([{ type: 'password' }]);
    expect((await new Client(base).req('POST', '/api/auth/login', { email: 'v@example.com', password: 'owner-password' })).json.user.id).toBe(aUser.id);
  });
});

describe('帳號信件上限與背景處理的重設請求（ID-09d～09f、ID-04l、ID-04r，harden-login C5）', () => {
  // 以自帶的 X-Forwarded-For 模擬不同的用戶端位址（TRUST_PROXY=true、一層代理時最右邊一個就是用戶端）
  const X = '198.51.100.7';
  const Y = '198.51.100.8';
  const MIN = 60_000;
  const HOUR = 3600_000;

  /** 預設 RATE_LIMIT_SCALE、注入 FakeClock、信任一層代理 */
  async function bootLimited(serverOpts: Partial<Parameters<typeof createPlatformServer>[0]> = {}) {
    const clock = new FakeClock();
    const r = await boot('sqlite::memory:', { TRUST_PROXY: 'true' }, { clock, ...serverOpts });
    return { ...r, clock };
  }
  const resetMails = (m: Outbox, email: string) => m.to(email).filter((x) => x.text.includes('/reset?token='));
  const verifyMails = (m: Outbox, email: string) => m.to(email).filter((x) => x.text.includes('/verify?token='));
  /** 從某個位址送出重設請求，等背景處理結束再回傳回應 */
  async function askReset(server: PlatformServer, base: string, ip: string, email: string) {
    const r = await new ClientAt(base, ip).req('POST', '/api/auth/reset-request', { email });
    await server.drain();
    return { status: r.status, json: r.json };
  }
  /** 從某個位址建立訪客並以 email 申請註冊 */
  async function registerFrom(base: string, ip: string, email: string, password = 'correct horse') {
    const c = new ClientAt(base, ip);
    await c.req('POST', '/api/session', {});
    const r = await c.req('POST', '/api/auth/register', { email, password });
    return { client: c, status: r.status, json: r.json };
  }
  /** 回應的格式：頂層與 user 的欄位名稱 */
  const shape = (json: { user: Record<string, unknown> }) => ({ top: Object.keys(json).sort(), user: Object.keys(json.user).sort() });

  it('[ID-09d] 同一位址在一小時內每隔 2 分鐘對 a@example.com 送出重設請求共 10 次：只收到 3 封重設信，每次回應的狀態碼與格式都相同', async () => {
    const { server, base, mailer, clock } = await bootLimited();
    await verifiedEmailMember(base, mailer, { email: 'a@example.com', client: new ClientAt(base, Y) });
    const out: Array<{ status: number; json: unknown }> = [];
    for (let i = 0; i < 10; i++) {
      out.push(await askReset(server, base, X, 'a@example.com'));
      await clock.advance(2 * MIN);
    }
    expect(resetMails(mailer, 'a@example.com')).toHaveLength(3);
    for (const r of out) expect(r).toEqual({ status: 200, json: { ok: true } });
  });

  it('[ID-09d] 同一位址在 24 小時內每隔 2 小時對 a@example.com 送出重設請求共 10 次：只收到 5 封重設信', async () => {
    const { server, base, mailer, clock } = await bootLimited();
    await verifiedEmailMember(base, mailer, { email: 'a@example.com', client: new ClientAt(base, Y) });
    for (let i = 0; i < 10; i++) {
      expect(await askReset(server, base, X, 'a@example.com')).toEqual({ status: 200, json: { ok: true } });
      await clock.advance(2 * HOUR);
    }
    expect(resetMails(mailer, 'a@example.com')).toHaveLength(5);
  }, 60_000);

  it('[ID-09d] 冷卻時間：同一位址剛讓 a@example.com 收到重設信，10 秒後再送一次，沒有寄出新的重設信', async () => {
    const { server, base, mailer, clock } = await bootLimited();
    await verifiedEmailMember(base, mailer, { email: 'a@example.com', client: new ClientAt(base, Y) });
    await askReset(server, base, X, 'a@example.com');
    expect(resetMails(mailer, 'a@example.com')).toHaveLength(1);
    await clock.advance(10_000);
    expect(await askReset(server, base, X, 'a@example.com')).toEqual({ status: 200, json: { ok: true } });
    expect(resetMails(mailer, 'a@example.com')).toHaveLength(1);
  });

  it('[ID-09d] 不同位址分開計算：位址甲這一小時已讓 a@example.com 收到 3 封驗證信，帳號主人從位址乙要求寄驗證信時收到', async () => {
    const { server, base, mailer, clock } = await bootLimited();
    const owner = new ClientAt(base, X);
    const ownerUser = (await owner.req('POST', '/api/session', {})).json.user;
    await addLegacyEmail(server.ctx.db, ownerUser.id, 'a@example.com');
    for (let i = 0; i < 4; i++) {
      expect(await owner.req('POST', '/api/auth/resend', {})).toMatchObject({ status: 200, json: { ok: true } });
      await clock.advance(2 * MIN);
    }
    // 第 4 次在同一位址被一小時 3 封擋下
    expect(verifyMails(mailer, 'a@example.com')).toHaveLength(3);
    owner.ip = Y;
    expect((await owner.req('POST', '/api/auth/resend', {})).status).toBe(200);
    expect(verifyMails(mailer, 'a@example.com')).toHaveLength(4);
  });

  it('[ID-09d] 不同種類分開計算：同一位址這一小時寄給未驗證 a@example.com 的重設信已達上限，他從同一位址要求重寄驗證信時收到', async () => {
    const { server, base, mailer, clock } = await bootLimited();
    const owner = new ClientAt(base, X);
    const ownerUser = (await owner.req('POST', '/api/session', {})).json.user;
    await addLegacyEmail(server.ctx.db, ownerUser.id, 'a@example.com');
    for (let i = 0; i < 4; i++) {
      await askReset(server, base, X, 'a@example.com');
      await clock.advance(2 * MIN);
    }
    expect(resetMails(mailer, 'a@example.com')).toHaveLength(3);
    expect((await owner.req('POST', '/api/auth/resend', {})).status).toBe(200);
    expect(verifyMails(mailer, 'a@example.com')).toHaveLength(1);
  });

  it('[ID-09d] 註冊驗證信與升級前的驗證信共用額度：甲從位址 X 重寄驗證信後 10 秒內，另一位訪客從 X 以同一個 Email 申請註冊，沒有寄出驗證信、回應格式相同、申請中的 Email 是空的', async () => {
    const { server, base, mailer, clock } = await bootLimited();
    const a = new ClientAt(base, X);
    const aUser = (await a.req('POST', '/api/session', {})).json.user;
    await addLegacyEmail(server.ctx.db, aUser.id, 'a@example.com');
    expect((await a.req('POST', '/api/auth/resend', {})).status).toBe(200);
    expect(mailer.to('a@example.com')).toHaveLength(1);
    await clock.advance(5_000);
    const blocked = await registerFrom(base, X, 'a@example.com');
    expect(blocked.status).toBe(200);
    expect(blocked.json.user).toMatchObject({ kind: 'guest', pendingEmail: null });
    expect(mailer.sent).toHaveLength(1);
    // 對照：從其他位址申請時寄出驗證信，回應的狀態碼與格式相同
    const sent = await registerFrom(base, Y, 'a@example.com');
    expect(sent.status).toBe(200);
    expect(sent.json.user.pendingEmail).toBe('a@example.com');
    expect(mailer.sent).toHaveLength(2);
    expect(shape(blocked.json)).toEqual(shape(sent.json));
  });

  it('[ID-09e] 24 小時內從 30 個不同位址各對已註冊的 a@example.com 送出一次重設請求：只收到 20 封重設信，每次回應都相同；上限維持到 24 小時之後', async () => {
    const { server, base, mailer, clock } = await bootLimited();
    await verifiedEmailMember(base, mailer, { email: 'a@example.com', client: new ClientAt(base, Y) });
    for (let i = 1; i <= 30; i++) expect(await askReset(server, base, `203.0.113.${i}`, 'a@example.com')).toEqual({ status: 200, json: { ok: true } });
    expect(resetMails(mailer, 'a@example.com')).toHaveLength(20);
    // 23 小時後仍在同一個 24 小時窗口內：新位址的請求也不寄
    await clock.advance(23 * HOUR);
    expect(await askReset(server, base, '203.0.113.31', 'a@example.com')).toEqual({ status: 200, json: { ok: true } });
    expect(resetMails(mailer, 'a@example.com')).toHaveLength(20);
    // 過了 24 小時才再寄出
    await clock.advance(HOUR + MIN);
    expect(await askReset(server, base, '203.0.113.32', 'a@example.com')).toEqual({ status: 200, json: { ok: true } });
    expect(resetMails(mailer, 'a@example.com')).toHaveLength(21);
  });

  it('[ID-09f] 同一位址這一小時已讓 victim@gmail.com 收到 3 封驗證信：再以 Victim+1@gmail.com、v.ictim@gmail.com 申請註冊都沒有寄出驗證信，回應的狀態碼與格式相同', async () => {
    const { base, mailer, clock } = await bootLimited();
    const sent: Array<{ status: number; json: { user: Record<string, unknown> } }> = [];
    for (let i = 0; i < 3; i++) {
      sent.push(await registerFrom(base, X, 'victim@gmail.com'));
      await clock.advance(2 * MIN);
    }
    expect(mailer.to('victim@gmail.com')).toHaveLength(3);
    for (const variant of ['Victim+1@gmail.com', 'v.ictim@gmail.com']) {
      const r = await registerFrom(base, X, variant);
      expect(r.status).toBe(200);
      expect(r.json.user.pendingEmail).toBeNull();
      expect(shape(r.json)).toEqual(shape(sent[0]!.json));
      await clock.advance(2 * MIN);
    }
    expect(mailer.sent).toHaveLength(3);
  });

  it('[ID-04r] 冷卻中重寄或再次申請：10 秒後重寄、再以同一個 Email 申請都沒有寄出新信，原本的連結在同一個瀏覽器仍可完成註冊（以申請時的密碼）', async () => {
    const { base, mailer, clock } = await bootLimited();
    const { client: c } = await registerFrom(base, X, 'a@example.com', 'password-a');
    expect(mailer.to('a@example.com')).toHaveLength(1);
    const first = mailer.tokenFor('a@example.com');
    await clock.advance(10_000);
    expect(await c.req('POST', '/api/auth/resend', {})).toMatchObject({ status: 200, json: { ok: true } });
    const again = await c.req('POST', '/api/auth/register', { email: 'a@example.com', password: 'password-z' });
    expect(again.status).toBe(200);
    expect(again.json.user.pendingEmail).toBe('a@example.com');
    expect(mailer.sent).toHaveLength(1);
    expect((await c.req('POST', '/api/auth/verify', { token: first })).status).toBe(200);
    expect((await c.req('GET', '/api/me')).json.user).toMatchObject({ kind: 'member', emailVerified: true });
    expect((await new ClientAt(base, Y).req('POST', '/api/auth/login', { email: 'a@example.com', password: 'password-a' })).status).toBe(200);
    expect((await new ClientAt(base, Y).req('POST', '/api/auth/login', { email: 'a@example.com', password: 'password-z' })).status).toBe(401);
  });

  it('[ID-04l] 寄信服務不會回應、a@example.com 已註冊：對它與不存在的 z@example.com 送出重設請求都立即得到相同的成功回應', async () => {
    const hang = new HangingMailer();
    const { server, base } = await boot('sqlite::memory:', {}, { mailer: hang });
    const u = await server.ctx.identity.createGuest();
    // 寄信服務不會回應，不能走註冊流程：直接寫入已驗證的憑證
    await server.ctx.db
      .insertInto('credentials')
      .values({ id: randomUUID(), user_id: u.id, type: 'password', subject: 'a@example.com', secret_hash: await fakeHasher.hash('correct horse'), verified_at: Date.now(), created_at: Date.now() })
      .execute();
    const ask = async (email: string) => {
      const r = new Client(base).req('POST', '/api/auth/reset-request', { email }).then((x) => ({ status: x.status, json: x.json }));
      return Promise.race([r, new Promise<'timeout'>((ok) => setTimeout(() => ok('timeout'), 1_000))]);
    };
    const existing = await ask('a@example.com');
    const ghost = await ask('z@example.com');
    expect(existing).toEqual({ status: 200, json: { ok: true } });
    expect(ghost).toEqual(existing);
    // 背景處理仍照常進行：已向寄信服務送出 a@example.com 的重設信（它不會回應），沒有寄給 z@example.com
    await expect.poll(() => hang.to('a@example.com').length).toBe(1);
    expect(hang.to('z@example.com')).toEqual([]);
  }, 10_000);

  it('重設請求依序檢查 Email 功能、位址限流、輸入格式（design Decision 4）', async () => {
    const off = await boot('sqlite::memory:', { MAIL_TO_LOG: 'false', RATE_LIMIT_SCALE: '0.05' }, { mailer: null });
    // 額度 1：第二次仍回 email-disabled，而不是 429
    for (let i = 0; i < 2; i++) expect((await new Client(off.base).req('POST', '/api/auth/reset-request', { email: 'bad' })).json.error).toBe('email-disabled');
    const on = await boot('sqlite::memory:', { RATE_LIMIT_SCALE: '0.05' });
    expect((await new Client(on.base).req('POST', '/api/auth/reset-request', { email: 'bad' })).json.error).toBe('bad-request');
    expect((await new Client(on.base).req('POST', '/api/auth/reset-request', { email: 'bad' })).status).toBe(429);
  });
});

describe('OAuth callback 的順序與 cookie 檢查（ID-03b、ID-09c、ID-04p，harden-login C4）', () => {
  /** 自備的 OAuth 交易 cookie：模擬攻擊者或測試自己組出的 cookie（值與伺服器寫入的格式相同） */
  const forgeOAuthCookie = (c: Client, saved: unknown) => {
    c.cookie = `fp_oauth=${encodeURIComponent(JSON.stringify(saved))}`;
  };

  it('[ID-03b] 偽造的 callback：沒有 session 的用戶端自備 state 相符的交易 cookie 與 query、授權碼無效，導回 OAuth 失敗，使用者總數不變', async () => {
    const google = fakeOAuth();
    const { server, base } = await boot('sqlite::memory:', {}, { oauth: { google: google.provider } });
    const db = server.ctx.db;
    expect(await countRows(db, 'users')).toBe(0);
    const c = new Client(base);
    forgeOAuthCookie(c, { state: 's-forged', verifier: 'v-forged', p: 'google', mode: 'login', next: '/' });
    const r = await c.req('GET', '/api/auth/oauth/google/callback?code=bad&state=s-forged');
    expect(r.status).toBe(302);
    // 通過了 state 檢查、確實向 provider 換取過（不是在 oauth-state 就被擋下）
    expect(google.calls).toEqual([{ code: 'bad', verifier: 'v-forged' }]);
    expect(r.headers.get('location')).toBe(`${ORIGIN}/login?error=oauth-failed`);
    expect(await countRows(db, 'users')).toBe(0);
    expect(await countRows(db, 'sessions')).toBe(0);
    expect(r.headers.getSetCookie().some((x) => x.startsWith('fp_sid=') && !/max-age=0/i.test(x))).toBe(false);
  });

  it('沒有 session 時，換得 provider 身分之後才建立訪客承接並完成登入（ID-03b 的對照組）', async () => {
    const google = fakeOAuth({ subject: 'g-new', displayName: null });
    const { server, base } = await boot('sqlite::memory:', {}, { oauth: { google: google.provider } });
    const c = new Client(base);
    forgeOAuthCookie(c, { state: 's1', verifier: 'v1', p: 'google', mode: 'login', next: '/' });
    const r = await c.req('GET', '/api/auth/oauth/google/callback?code=ok&state=s1');
    expect(r.headers.get('location')).toBe(`${ORIGIN}/`);
    expect(await countRows(server.ctx.db, 'users')).toBe(1);
    expect((await c.req('GET', '/api/me')).json.user).toMatchObject({ kind: 'member', credentials: ['google'] });
  });

  it('[ID-09c] 同一位址已用完 callback 的額度：再呼叫一次 callback 時不向 provider 換取授權碼，導回登入頁並顯示請求過於頻繁', async () => {
    const google = fakeOAuth();
    const { server, base } = await boot('sqlite::memory:', {}, { oauth: { google: google.provider } });
    // 用完額度（認證額度，預設每分鐘 20 次）：沒有交易 cookie 的 callback 也計數
    for (let i = 0; i < 20; i++) {
      const r = await new Client(base).req('GET', `/api/auth/oauth/google/callback?code=ok&state=x${i}`);
      expect(r.headers.get('location')).toBe(`${ORIGIN}/login?error=oauth-state`);
    }
    // 之後才發起一筆正常的交易，callback 帶相符的 state 與有效的授權碼
    const c = new Client(base);
    const { state } = await startOAuth(c);
    const users = await countRows(server.ctx.db, 'users');
    const r = await c.req('GET', `/api/auth/oauth/google/callback?code=ok&state=${state}`);
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe(`${ORIGIN}/login?error=rate-limited`);
    expect(google.calls).toEqual([]);
    expect(await countRows(server.ctx.db, 'users')).toBe(users);
    expect(await countRows(server.ctx.db, 'credentials')).toBe(0);
  });

  it('[ID-04p] OAuth 登入成功後導回發起時指定的站內路徑 /verify?token=x', async () => {
    const google = fakeOAuth();
    const { base } = await boot('sqlite::memory:', {}, { oauth: { google: google.provider } });
    const c = new Client(base);
    const { state } = await startOAuth(c, 'google', { next: '/verify?token=x' });
    const r = await c.req('GET', `/api/auth/oauth/google/callback?code=ok&state=${state}`);
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe(`${ORIGIN}/verify?token=x`);
  });

  it('[ID-04p] OAuth 登入時指定的是站外路徑（//evil.example、/\\evil.example、https://evil.example）：登入成功後回到首頁', async () => {
    const google = fakeOAuth();
    const { base } = await boot('sqlite::memory:', {}, { oauth: { google: google.provider } });
    for (const next of ['//evil.example', '/\\evil.example', 'https://evil.example']) {
      const c = new Client(base);
      const { state } = await startOAuth(c, 'google', { next });
      const r = await c.req('GET', `/api/auth/oauth/google/callback?code=ok&state=${state}`);
      expect(r.headers.get('location'), next).toBe(`${ORIGIN}/`);
    }
  });

  it('callback 自己再檢查一次 next（ID-04p 的防線）：交易 cookie 裡的 next 是站外路徑或不是字串時，登入成功後回到首頁', async () => {
    const google = fakeOAuth();
    const { base } = await boot('sqlite::memory:', {}, { oauth: { google: google.provider } });
    for (const next of ['//evil.example', '/\\evil.example', 'https://evil.example', 42, null, '/\ud800']) {
      const c = new Client(base);
      forgeOAuthCookie(c, { state: 's', verifier: 'v', p: 'google', mode: 'login', next });
      const r = await c.req('GET', '/api/auth/oauth/google/callback?code=ok&state=s');
      expect(r.headers.get('location'), JSON.stringify(next)).toBe(`${ORIGIN}/`);
    }
  });

  it('發起時的 next 編碼後過長（1000 個中文字）或含單獨的 surrogate：發起仍成功並設定交易 cookie，登入成功後回到首頁', async () => {
    const google = fakeOAuth();
    const { base } = await boot('sqlite::memory:', {}, { oauth: { google: google.provider } });
    for (const next of [`/${'中'.repeat(1000)}`, '/\ud800']) {
      const c = new Client(base);
      const { res, state } = await startOAuth(c, 'google', { next });
      expect(setsOAuthCookie(res.headers)).toBe(true);
      const value = res.headers.getSetCookie().find((x) => x.startsWith('fp_oauth='))!.split(';')[0]!;
      expect(value.length).toBeLessThan(4000);
      const r = await c.req('GET', `/api/auth/oauth/google/callback?code=ok&state=${state}`);
      expect(r.headers.get('location'), JSON.stringify(next)).toBe(`${ORIGIN}/`);
    }
    // 一般長度的中文路徑照常導回
    const c = new Client(base);
    const { state } = await startOAuth(c, 'google', { next: '/u/小明' });
    const r = await c.req('GET', `/api/auth/oauth/google/callback?code=ok&state=${state}`);
    expect(decodeURIComponent(r.headers.get('location')!)).toBe(`${ORIGIN}/u/小明`);
  });

  it('[ID-04p] 發起時的站內 next 超過 2048 個字元：發起照常成功；放得進交易 cookie 就導回那個路徑，放不進就回到首頁', async () => {
    const google = fakeOAuth();
    const { base } = await boot('sqlite::memory:', {}, { oauth: { google: google.provider } });
    // 2100 個 ASCII 字元：仍放得進交易 cookie（上限 3500），導回原路徑
    const fits = `/rooms?x=${'a'.repeat(2100 - 9)}`;
    // 5000 個 ASCII 字元：超過交易 cookie 的上限，導回首頁
    const tooLong = `/rooms?x=${'a'.repeat(5000 - 9)}`;
    for (const [next, back] of [
      [fits, fits],
      [tooLong, '/'],
    ] as const) {
      const c = new Client(base);
      const { res, state } = await startOAuth(c, 'google', { next });
      expect(setsOAuthCookie(res.headers)).toBe(true);
      const r = await c.req('GET', `/api/auth/oauth/google/callback?code=ok&state=${state}`);
      expect(r.headers.get('location'), `${next.length}`).toBe(`${ORIGIN}${back}`);
    }
  });

  it('交易 cookie 的格式不合法（state 或 verifier 不是非空字串、mode 不是 login／bind、不是物件）時導回 state 錯誤，不向 provider 換取', async () => {
    const google = fakeOAuth();
    const { server, base } = await boot('sqlite::memory:', {}, { oauth: { google: google.provider } });
    const good = { state: 's', verifier: 'v', p: 'google', mode: 'login', next: '/' };
    const bad: unknown[] = [
      { ...good, verifier: '' },
      { ...good, verifier: 1 },
      { ...good, state: '' },
      { ...good, mode: 'admin' },
      { ...good, mode: undefined },
      { ...good, p: 'discord' },
      'state',
      null,
      ['s', 'v'],
    ];
    for (const saved of bad) {
      const c = new Client(base);
      forgeOAuthCookie(c, saved);
      // 空字串的 state 也讓 query 帶空 state，確認不是因為 state 不符才被擋
      const state = typeof saved === 'object' && saved && 'state' in saved ? String((saved as { state: unknown }).state) : 's';
      const r = await c.req('GET', `/api/auth/oauth/google/callback?code=ok&state=${encodeURIComponent(state)}`);
      expect(r.headers.get('location'), JSON.stringify(saved)).toBe(`${ORIGIN}/login?error=oauth-state`);
    }
    expect(google.calls).toEqual([]);
    expect(await countRows(server.ctx.db, 'users')).toBe(0);
  });

  it('綁定模式的 callback 成功後回到個人頁並帶 bound', async () => {
    const google = fakeOAuth();
    const { base } = await boot('sqlite::memory:', {}, { oauth: { google: google.provider } });
    const c = new Client(base);
    await c.req('POST', '/api/session', {});
    const { state } = await startOAuth(c, 'google', { mode: 'bind' });
    const r = await c.req('GET', `/api/auth/oauth/google/callback?code=ok&state=${state}`);
    expect(r.headers.get('location')).toBe(`${ORIGIN}/profile?bound=google`);
  });
});

describe('管理員同步（ID-12、ID-12a、ID-12b，harden-login B6）', () => {
  /** 能否使用管理員功能：以只給管理員的端點判斷（200＝可以、403＝不行） */
  const adminStatus = async (c: Client) => (await c.req('GET', '/api/admin/stats')).status;

  /** 假的 Google：以授權碼當作穩定 id，讓不同瀏覽器能以不同帳號登入 */
  const googleByCode: OAuthProvider = {
    authorizationURL(state) {
      const u = new URL('https://accounts.example/authorize');
      u.searchParams.set('state', state);
      return u;
    },
    async complete(code) {
      return { subject: code, displayName: null };
    },
  };

  /** 訪客以 Google 帳號 subject 登入（login 模式），回傳 Client */
  async function googleLogin(base: string, subject: string) {
    const c = new Client(base);
    await c.req('POST', '/api/session', {});
    const { state } = await startOAuth(c);
    const done = await c.req('GET', `/api/auth/oauth/google/callback?code=${encodeURIComponent(subject)}&state=${state}`);
    expect(done.headers.get('location')).toBe(`${ORIGIN}/`);
    return c;
  }

  /** 以檔案型 SQLite 啟動，restart 時關掉目前的伺服器、在同一個資料庫上以新設定再啟動一次 */
  async function bootFile(extra: Record<string, string>, serverOpts: Partial<Parameters<typeof createPlatformServer>[0]> = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'platform-admin-'));
    dirs.push(dir);
    const url = `sqlite:${join(dir, 'test.db')}`;
    const first = await boot(url, extra, serverOpts);
    const restart = async (next: Record<string, string>) => {
      await first.server.close();
      servers.splice(servers.indexOf(first.server), 1);
      return boot(url, next);
    };
    return { ...first, restart };
  }

  const adminCount = async (db: PlatformServer['ctx']['db']) =>
    Number((await db.selectFrom('users').select(sql<number>`count(*)`.as('n')).where('role', '=', 'admin').executeTakeFirstOrThrow()).n);

  it('[ID-12] 管理員 Email 為 admin@example.com：訪客以它申請註冊後還不能使用管理員功能，完成驗證後可以', async () => {
    const { base, mailer } = await boot('sqlite::memory:', { ADMIN_EMAILS: 'admin@example.com' });
    const c = new Client(base);
    await c.req('POST', '/api/session', {});
    expect((await c.req('POST', '/api/auth/register', { email: 'admin@example.com', password: 'correct horse' })).status).toBe(200);
    expect(await adminStatus(c)).toBe(403);
    expect((await c.req('POST', '/api/auth/verify', { token: mailer.tokenFor('admin@example.com') })).status).toBe(200);
    expect(await adminStatus(c)).toBe(200);
  });

  it('[ID-12] 會員只有升級前留下、未驗證的 admin@example.com：用寄到該信箱的連結重設密碼並重新登入後可以使用管理員功能', async () => {
    const { server, base, mailer } = await boot('sqlite::memory:', { ADMIN_EMAILS: 'admin@example.com' });
    const a = new Client(base);
    const aUser = (await a.req('POST', '/api/session', {})).json.user;
    await addLegacyEmail(server.ctx.db, aUser.id, 'admin@example.com');
    const before = new Client(base);
    expect((await before.req('POST', '/api/auth/login', { email: 'admin@example.com', password: 'legacy-pass' })).json.user.id).toBe(aUser.id);
    expect(await adminStatus(before)).toBe(403);
    expect((await new Client(base).req('POST', '/api/auth/reset-request', { email: 'admin@example.com' })).status).toBe(200);
    await server.drain();
    expect((await new Client(base).req('POST', '/api/auth/reset', { token: mailer.tokenFor('admin@example.com'), password: 'new password' })).status).toBe(200);
    const after = new Client(base);
    expect((await after.req('POST', '/api/auth/login', { email: 'admin@example.com', password: 'new password' })).json.user.id).toBe(aUser.id);
    expect(await adminStatus(after)).toBe(200);
  });

  it('[ID-12b] 沒有寄信設定、管理員 OAuth 為 google:g-1：以 Google g-1 登入的訪客可以使用管理員功能，以其他 Google 帳號登入的人不行', async () => {
    const { base } = await boot('sqlite::memory:', { ADMIN_OAUTH: 'google:g-1' }, { mailer: null, oauth: { google: googleByCode } });
    expect((await new Client(base).req('GET', '/api/config')).json.email).toBe(false);
    const admin = await googleLogin(base, 'g-1');
    expect(await adminStatus(admin)).toBe(200);
    const other = await googleLogin(base, 'g-2');
    expect(await adminStatus(other)).toBe(403);
  });

  it('[ID-12b] 管理員 OAuth 設定為 facebook:x 或缺少穩定 id：伺服器啟動失敗並指出 ADMIN_OAUTH', async () => {
    for (const bad of ['facebook:x', 'google:', 'google']) {
      await expect(boot('sqlite::memory:', { ADMIN_OAUTH: bad })).rejects.toThrow(/ADMIN_OAUTH/);
    }
  });

  it('ADMIN_OAUTH 的解析：逐項 trim、忽略空項目、以第一個冒號切開；大寫的 provider 視為格式錯誤', () => {
    const base = { NODE_ENV: 'test', PUBLIC_ORIGIN: ORIGIN };
    expect(loadConfig(base).adminOAuth).toEqual([]);
    expect(loadConfig({ ...base, ADMIN_OAUTH: ' google:g-1 , ,discord:d:2,' }).adminOAuth).toEqual([
      { provider: 'google', subject: 'g-1' },
      { provider: 'discord', subject: 'd:2' },
    ]);
    expect(() => loadConfig({ ...base, ADMIN_OAUTH: 'Google:g-1' })).toThrow(/ADMIN_OAUTH/);
    expect(() => loadConfig({ ...base, ADMIN_OAUTH: ':g-1' })).toThrow(/ADMIN_OAUTH/);
  });

  it('ADMIN_EMAILS 不為空但沒有寄信設定時，啟動 log 記一筆 warn；有寄信設定時不記', async () => {
    const warns: string[] = [];
    const log = { ...silentLogger, warn: (msg: string) => void warns.push(msg) };
    await boot('sqlite::memory:', { ADMIN_EMAILS: 'admin@example.com' }, { mailer: null, log });
    expect(warns.filter((m) => m.includes('ADMIN_EMAILS'))).toHaveLength(1);
    warns.length = 0;
    await boot('sqlite::memory:', { ADMIN_EMAILS: 'admin@example.com' }, { log });
    await boot('sqlite::memory:', {}, { mailer: null, log });
    expect(warns.filter((m) => m.includes('ADMIN_EMAILS'))).toEqual([]);
  });

  it('[ID-12a] admin@example.com 原本在管理員 Email 設定中且是管理員：設定改為不含它並重新啟動後，他不再能使用管理員功能', async () => {
    const first = await bootFile({ ADMIN_EMAILS: 'admin@example.com' });
    const { client } = await verifiedEmailMember(first.base, first.mailer, { email: 'admin@example.com' });
    expect(await adminStatus(client)).toBe(200);
    const second = await first.restart({ ADMIN_EMAILS: 'someone-else@example.com' });
    const again = new Client(second.base);
    again.cookie = client.cookie;
    expect((await again.req('GET', '/api/me')).json.user).toMatchObject({ kind: 'member', emailVerified: true });
    expect(await adminStatus(again)).toBe(403);
  });

  it('[ID-12a] 角色被直接在資料庫改成管理員、Email 與 OAuth 帳號都不在設定中：同一次啟動內仍是管理員，重新啟動後變回一般使用者', async () => {
    const settings = { ADMIN_EMAILS: 'admin@example.com', ADMIN_OAUTH: 'google:g-1' };
    const first = await bootFile(settings);
    const { client, guest } = await verifiedEmailMember(first.base, first.mailer, { email: 'manual@example.com' });
    await first.server.ctx.db.updateTable('users').set({ role: 'admin' }).where('id', '=', guest.id).execute();
    expect(await adminStatus(client)).toBe(200);
    const second = await first.restart(settings);
    const again = new Client(second.base);
    again.cookie = client.cookie;
    expect(await adminStatus(again)).toBe(403);
    expect(await adminCount(second.server.ctx.db)).toBe(0);
  });

  it('[ID-12a] 管理員 Email 設定為空、管理員 OAuth 為 google:g-1，綁定 g-1 的使用者是管理員：重新啟動後他仍是管理員', async () => {
    const settings = { ADMIN_OAUTH: 'google:g-1' };
    const first = await bootFile(settings, { oauth: { google: googleByCode } });
    const admin = await googleLogin(first.base, 'g-1');
    expect(await adminStatus(admin)).toBe(200);
    const second = await first.restart(settings);
    const again = new Client(second.base);
    again.cookie = admin.cookie;
    expect(await adminStatus(again)).toBe(200);
  });

  it('啟動時的單向授予：先以 Google g-1 登入（還沒有設定，不是管理員），把 google:g-1 加進 ADMIN_OAUTH 並重新啟動後成為管理員', async () => {
    const first = await bootFile({}, { oauth: { google: googleByCode } });
    const user = await googleLogin(first.base, 'g-1');
    expect(await adminStatus(user)).toBe(403);
    const second = await first.restart({ ADMIN_OAUTH: 'google:g-1' });
    const again = new Client(second.base);
    again.cookie = user.cookie;
    expect(await adminStatus(again)).toBe(200);
  });

  it('[ID-12a] 有一位管理員，兩個管理員設定都改為空：重新啟動後系統中沒有任何管理員', async () => {
    const first = await bootFile({ ADMIN_EMAILS: 'admin@example.com', ADMIN_OAUTH: 'google:g-1' }, { oauth: { google: googleByCode } });
    const { client } = await verifiedEmailMember(first.base, first.mailer, { email: 'admin@example.com' });
    const oauthAdmin = await googleLogin(first.base, 'g-1');
    expect(await adminStatus(client)).toBe(200);
    expect(await adminStatus(oauthAdmin)).toBe(200);
    const second = await first.restart({});
    expect(await adminCount(second.server.ctx.db)).toBe(0);
    const again = new Client(second.base);
    again.cookie = client.cookie;
    expect(await adminStatus(again)).toBe(403);
  });
});

describe('反向代理後的用戶端位址與限流鍵（ID-09b、ID-09g，harden-login C6）', () => {
  let seq = 0;
  /** 以指定的 X-Forwarded-For 送一次登入；每次用不同 Email，避開 ID-09a 的延遲。不給 xff 就不帶這個標頭 */
  const loginFrom = async (base: string, xff?: string) =>
    (await new Client(base).req('POST', '/api/auth/login', { email: `c6-${seq++}@example.com`, password: 'wrong password' }, ORIGIN, xff === undefined ? {} : { 'x-forwarded-for': xff })).status;
  /** 用完 ID-09 的登入額度（預設每分鐘 20 次），每次都應該是 401 */
  const exhaust = async (base: string, xffOf: (i: number) => string | undefined) => {
    const out: number[] = [];
    for (let i = 0; i < 20; i++) out.push(await loginFrom(base, xffOf(i)));
    expect(out.every((s) => s === 401)).toBe(true);
  };

  it('[ID-09b] 信任一層反向代理，用戶端自帶 X-Forwarded-For、代理附加實際來源 2.2.2.2：每次換一個自帶的位址也無法重置額度，限流以 2.2.2.2 計算', async () => {
    const { base } = await boot('sqlite::memory:', { TRUST_PROXY: 'true' });
    await exhaust(base, (i) => `1.1.1.${i}, 2.2.2.2`);
    expect(await loginFrom(base, '1.1.1.200, 2.2.2.2')).toBe(429);
    expect(await loginFrom(base, '2.2.2.2')).toBe(429);
    // 同樣自帶 1.1.1.1、實際來源不同的用戶端不受影響：鍵是代理附加的位址，不是連線來源也不是自帶的值
    expect(await loginFrom(base, '1.1.1.1, 3.3.3.3')).toBe(401);
  });

  it('[ID-09b] 信任兩層反向代理，但請求的 X-Forwarded-For 只有一個位址：限流以連線的來源位址計算', async () => {
    const { base } = await boot('sqlite::memory:', { TRUST_PROXY: 'true', TRUSTED_PROXY_HOPS: '2' });
    // 每次換一個位址，但都只有一個：全部算在連線來源（127.0.0.1）
    await exhaust(base, (i) => `9.9.9.${i}`);
    expect(await loginFrom(base, '8.8.8.8')).toBe(429);
    expect(await loginFrom(base)).toBe(429);
    // 位址數足夠時取由右往左第 2 個，不受連線來源的額度影響
    expect(await loginFrom(base, '7.7.7.7, 10.0.0.1')).toBe(401);
  });

  it('[ID-09g] 信任一層反向代理，2001:db8:1:2::1 已用完 ID-09 的額度：同一個 /64 的 2001:db8:1:2::ffff 回傳 429，另一個 /64 的 2001:db8:1:3::1 不受影響', async () => {
    const { base } = await boot('sqlite::memory:', { TRUST_PROXY: 'true' });
    await exhaust(base, () => '2001:db8:1:2::1');
    expect(await loginFrom(base, '2001:db8:1:2::ffff')).toBe(429);
    expect(await loginFrom(base, '2001:db8:1:3::1')).toBe(401);
  });

  it('[ID-09g] 信任一層反向代理，::ffff:1.2.3.4 已用完 ID-09 的額度：1.2.3.4 回傳 429，::ffff:1.2.3.5 不受影響', async () => {
    const { base } = await boot('sqlite::memory:', { TRUST_PROXY: 'true' });
    await exhaust(base, () => '::ffff:1.2.3.4');
    expect(await loginFrom(base, '1.2.3.4')).toBe(429);
    expect(await loginFrom(base, '::ffff:1.2.3.5')).toBe(401);
  });

  it('訪客建立與 OAuth callback 也以同一個限流鍵計算：同一個 /64 共用額度', async () => {
    const google = fakeOAuth();
    const { base } = await boot('sqlite::memory:', { TRUST_PROXY: 'true' }, { oauth: { google: google.provider } });
    const guest = async (xff: string) => (await new Client(base).req('POST', '/api/session', {}, ORIGIN, { 'x-forwarded-for': xff })).status;
    for (let i = 0; i < 20; i++) expect(await guest(`2001:db8:9:9::${i + 1}`)).toBe(200);
    expect(await guest('2001:db8:9:9::abcd')).toBe(429);
    expect(await guest('2001:db8:9:a::1')).toBe(200);
    const callback = async (xff: string) =>
      (await new Client(base).req('GET', '/api/auth/oauth/google/callback?code=ok&state=x', undefined, ORIGIN, { 'x-forwarded-for': xff })).headers.get('location');
    for (let i = 0; i < 20; i++) expect(await callback(`::ffff:5.6.7.8`)).toBe(`${ORIGIN}/login?error=oauth-state`);
    expect(await callback('5.6.7.8')).toBe(`${ORIGIN}/login?error=rate-limited`);
    expect(await callback('5.6.7.9')).toBe(`${ORIGIN}/login?error=oauth-state`);
  });

  it('即時連線的限流也依 X-Forwarded-For 由右往左第 N 個位址計算', async () => {
    const { base, port } = await boot('sqlite::memory:', { TRUST_PROXY: 'true', RATE_LIMIT_SCALE: '0.1' });
    const c = new Client(base);
    await c.req('POST', '/api/session', {});
    const upgrade = (xff: string) =>
      new Promise<number>((done) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { origin: ORIGIN, cookie: c.cookie, 'x-forwarded-for': xff } });
        ws.on('open', () => { ws.close(); done(101); });
        ws.on('unexpected-response', (_req, res) => done(res.statusCode ?? 0));
        ws.on('error', () => {});
      });
    // 預設每分鐘 30 次 × 0.1 = 3 次
    for (let i = 0; i < 3; i++) expect(await upgrade(`1.1.1.${i}, 4.4.4.4`)).toBe(101);
    expect(await upgrade('1.1.1.99, 4.4.4.4')).toBe(429);
    expect(await upgrade('4.4.4.5')).toBe(101);
  });

  it('TRUSTED_PROXY_HOPS：預設 1，只接受 1～10 的整數', () => {
    const base = { NODE_ENV: 'test', PUBLIC_ORIGIN: ORIGIN };
    expect(loadConfig(base).env.TRUSTED_PROXY_HOPS).toBe(1);
    expect(loadConfig({ ...base, TRUSTED_PROXY_HOPS: '10' }).env.TRUSTED_PROXY_HOPS).toBe(10);
    for (const bad of ['0', '11', '1.5', 'two', '-1']) expect(() => loadConfig({ ...base, TRUSTED_PROXY_HOPS: bad })).toThrow(/TRUSTED_PROXY_HOPS/);
  });

  it('TRUST_PROXY=true 時，啟動 log 記一筆 info 說明信任的代理層數；沒有信任代理時不記', async () => {
    const infos: Array<{ msg: string; data?: Record<string, unknown> }> = [];
    const log = { ...silentLogger, info: (msg: string, data?: Record<string, unknown>) => void infos.push({ msg, data }) };
    await boot('sqlite::memory:', { TRUST_PROXY: 'true', TRUSTED_PROXY_HOPS: '3' }, { log });
    expect(infos.filter((x) => x.msg.includes('TRUSTED_PROXY_HOPS'))).toEqual([{ msg: expect.stringContaining('TRUSTED_PROXY_HOPS'), data: { hops: 3 } }]);
    infos.length = 0;
    await boot('sqlite::memory:', { TRUSTED_PROXY_HOPS: '3' }, { log });
    expect(infos.filter((x) => x.msg.includes('TRUSTED_PROXY_HOPS'))).toEqual([]);
  });

  it('clientIp：以逗號分開、去掉空白與空值，取由右往左第 N 個；位址數不足或不信任代理時用連線來源', () => {
    const h = (xff: string | string[] | undefined) => ({ 'x-forwarded-for': xff });
    const trusted = (hops: number) => ({ trustProxy: true, hops });
    expect(clientIp(h('1.1.1.1, 2.2.2.2'), '127.0.0.1', trusted(1))).toBe('2.2.2.2');
    expect(clientIp(h('1.1.1.1, 2.2.2.2'), '127.0.0.1', trusted(2))).toBe('1.1.1.1');
    expect(clientIp(h('1.1.1.1, 2.2.2.2'), '127.0.0.1', trusted(3))).toBe('127.0.0.1');
    expect(clientIp(h(' 1.1.1.1 ,, 2.2.2.2 , '), '127.0.0.1', trusted(2))).toBe('1.1.1.1');
    expect(clientIp(h(',  ,'), '127.0.0.1', trusted(1))).toBe('127.0.0.1');
    // 多行標頭：Node 通常合併成逗號分隔，若以陣列傳入也一樣串起來
    expect(clientIp(h(['1.1.1.1', '2.2.2.2, 3.3.3.3']), '127.0.0.1', trusted(3))).toBe('1.1.1.1');
    expect(clientIp(h(undefined), '127.0.0.1', trusted(1))).toBe('127.0.0.1');
    expect(clientIp(h('1.1.1.1'), '127.0.0.1', { trustProxy: false, hops: 1 })).toBe('127.0.0.1');
    expect(clientIp(h(undefined), undefined, trusted(1))).toBe('unknown');
  });

  it('[ID-09b][ID-09g] 代理附加的值帶連接埠（IPv4:埠、[IPv6]:埠）：去掉連接埠再計算，換來源埠不會得到新的限流鍵', () => {
    const h = (xff: string) => ({ 'x-forwarded-for': xff });
    const one = { trustProxy: true, hops: 1 };
    const key = (xff: string) => rateLimitKey(clientIp(h(xff), '127.0.0.1', one));
    expect(clientIp(h('1.1.1.1, 203.0.113.5:41234'), '127.0.0.1', one)).toBe('203.0.113.5');
    expect(key('203.0.113.5:41234')).toBe(key('203.0.113.5:41235'));
    expect(key('203.0.113.5:41234')).toBe('203.0.113.5');
    expect(clientIp(h('[2001:db8:1:2::1]:443'), '127.0.0.1', one)).toBe('2001:db8:1:2::1');
    expect(clientIp(h('[2001:db8:1:2::1]'), '127.0.0.1', one)).toBe('2001:db8:1:2::1');
    expect(key('[2001:db8:1:2::1]:443')).toBe('2001:db8:1:2::/64');
    expect(key('[2001:db8:1:2::ffff]:8443')).toBe(key('2001:db8:1:2::1'));
    // 不帶埠的 IPv6（含多個冒號）與 IPv4-mapped 不動
    expect(clientIp(h('2001:db8:1:2::1'), '127.0.0.1', one)).toBe('2001:db8:1:2::1');
    expect(clientIp(h('::ffff:1.2.3.4'), '127.0.0.1', one)).toBe('::ffff:1.2.3.4');
  });

  it('[ID-09b] 信任一層反向代理、代理附加「位址:埠」：同一位址每次換來源埠也無法重置額度', async () => {
    const { base } = await boot('sqlite::memory:', { TRUST_PROXY: 'true' });
    await exhaust(base, (i) => `203.0.113.5:${40000 + i}`);
    expect(await loginFrom(base, '203.0.113.5:49999')).toBe(429);
    expect(await loginFrom(base, '203.0.113.6:40000')).toBe(401);
  });
});

describe('session 失效時關閉即時連線（ID-07c、ID-07d，harden-login C1）', () => {
  const SESSION_ENDED = { code: 4001, reason: 'session-ended' };
  /** 等一小段真實時間後確認連線仍開著（伺服器的關閉是同一輪送出的，等待是為了讓誤關的 close frame 有機會抵達） */
  const stillOpen = async (s: Socket) => {
    await new Promise((r) => setTimeout(r, 100));
    return s.ws.readyState === WebSocket.OPEN;
  };

  it('[ID-07c] 登出其他裝置：甲選擇後乙的即時連線以 4001 關閉，甲的即時連線不受影響', async () => {
    const { base, port, mailer } = await boot();
    const { client: a, email, password } = await verifiedEmailMember(base, mailer, { email: 'dev@example.com' });
    const b = new Client(base);
    expect((await b.req('POST', '/api/auth/login', { email, password })).status).toBe(200);
    const sa = await Socket.open(port, a.cookie);
    const sb = await Socket.open(port, b.cookie);
    expect((await a.req('POST', '/api/auth/logout-others', {})).status).toBe(200);
    expect(await sb.closed).toEqual(SESSION_ENDED);
    expect(await stillOpen(sa)).toBe(true);
    sa.close();
  });

  it('[ID-07c] 登出：同一個瀏覽器兩個分頁的即時連線都以 4001 關閉，其他瀏覽器的連線不受影響', async () => {
    const { base, port, mailer } = await boot();
    const { client, email, password } = await verifiedEmailMember(base, mailer, { email: 'out@example.com' });
    const other = new Client(base);
    expect((await other.req('POST', '/api/auth/login', { email, password })).status).toBe(200);
    const tab1 = await Socket.open(port, client.cookie);
    const tab2 = await Socket.open(port, client.cookie);
    const elsewhere = await Socket.open(port, other.cookie);
    expect((await client.req('POST', '/api/auth/logout', {})).status).toBe(200);
    expect(await tab1.closed).toEqual(SESSION_ENDED);
    expect(await tab2.closed).toEqual(SESSION_ENDED);
    expect(await stillOpen(elsewhere)).toBe(true);
    elsewhere.close();
  });

  it('[ID-07c] 重設密碼：他所有的即時連線都以 4001 關閉，其他使用者的連線不受影響', async () => {
    const { server, base, port, mailer } = await boot();
    const { client, email, password } = await verifiedEmailMember(base, mailer, { email: 'reset@example.com' });
    const second = new Client(base);
    expect((await second.req('POST', '/api/auth/login', { email, password })).status).toBe(200);
    const stranger = new Client(base);
    await stranger.req('POST', '/api/session', {});
    const s1 = await Socket.open(port, client.cookie);
    const s2 = await Socket.open(port, second.cookie);
    const s3 = await Socket.open(port, stranger.cookie);
    expect((await new Client(base).req('POST', '/api/auth/reset-request', { email })).status).toBe(200);
    await server.drain();
    expect((await new Client(base).req('POST', '/api/auth/reset', { token: mailer.tokenFor(email), password: 'brand new password' })).status).toBe(200);
    expect(await s1.closed).toEqual(SESSION_ENDED);
    expect(await s2.closed).toEqual(SESSION_ENDED);
    expect(await stillOpen(s3)).toBe(true);
    s3.close();
  });

  /** 等 promise 完成，超過 ms 毫秒就回 'timeout' */
  const within = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), ms))]);

  it('[ID-07c] 不回送 close frame 的用戶端：撤銷後從同一條連線送出的 room.join 不被處理，連線在數秒內被強制關閉', async () => {
    const { base, port, mailer } = await boot();
    const { client: victim, guest, email, password } = await verifiedEmailMember(base, mailer, { email: 'stolen@example.com' });
    const attacker = new Client(base);
    expect((await attacker.req('POST', '/api/auth/login', { email, password })).status).toBe(200);
    // 第三者開房並觀察房間狀態
    const host = new Client(base);
    await host.req('POST', '/api/session', {});
    const room = (await host.req('POST', '/api/rooms', { settings })).json;
    const hs = await Socket.open(port, host.cookie);
    await hs.wait('welcome');
    hs.send({ type: 'room.join', roomId: room.roomId });
    await hs.wait('room.state');
    const as = await Socket.open(port, attacker.cookie);
    await as.wait('welcome');
    // 不合作的用戶端：收到 close frame 時不回送，連線在它這一端維持 OPEN
    let gotClose = false;
    as.ws.close = () => void (gotClose = true);
    expect((await victim.req('POST', '/api/auth/logout-others', {})).status).toBe(200);
    for (let i = 0; i < 50 && !gotClose; i++) await new Promise((r) => setTimeout(r, 10));
    expect(gotClose).toBe(true);
    // 寬限期內送出指令：伺服器不再轉給 hub，房主看不到受害者的身分加入
    const before = hs.msgs.length;
    as.send({ type: 'room.join', roomId: room.roomId, as: 'player' });
    await new Promise((r) => setTimeout(r, 300));
    expect(hs.msgs.slice(before).filter((m) => m.type === 'room.state' && JSON.stringify(m).includes(guest.id))).toEqual([]);
    // 不等 30 秒的 closeTimeout：伺服器在寬限期後強制關閉
    expect(await within(as.closed, 3000)).not.toBe('timeout');
    hs.close();
  });

  it('[ID-07c] upgrade 查完 session、登記連線之前 session 被撤銷：連線建立後立即以 4001 關閉，不等定期檢查', async () => {
    const { server, base, port } = await boot();
    const c = new Client(base);
    await c.req('POST', '/api/session', {});
    const sid = decodeURIComponent(c.cookie.match(/fp_sid=([^;]+)/)![1]!);
    const identity = server.ctx.identity;
    const original = identity.userBySession.bind(identity);
    // 只攔截下一次查詢（upgrade 的那一次）：查到有效使用者之後、回傳之前把 session 刪掉，模擬撤銷剛好落在這段期間
    identity.userBySession = async (t) => {
      identity.userBySession = original;
      const u = await original(t);
      if (t === sid) await identity.logout(sid);
      return u;
    };
    const s = await Socket.open(port, c.cookie);
    expect(await within(s.closed, 3000)).toEqual(SESSION_ENDED);
  });

  it('[ID-07d] session 到期：時間再經過 60 秒後，以它建立的即時連線已以 4001 關閉', async () => {
    const clock = new FakeClock();
    const { server, base, port } = await boot('sqlite::memory:', {}, { clock });
    const c = new Client(base);
    await c.req('POST', '/api/session', {});
    const keep = new Client(base);
    await keep.req('POST', '/api/session', {});
    const s = await Socket.open(port, c.cookie);
    const live = await Socket.open(port, keep.cookie);
    // 直接把這個 session 的到期時間改成過去
    const sid = c.cookie.match(/fp_sid=([^;]+)/)![1]!;
    const hash = createHash('sha256').update(decodeURIComponent(sid)).digest('hex');
    await server.ctx.db.updateTable('sessions').set({ expires_at: clock.now() - 1 }).where('token_hash', '=', hash).execute();
    await clock.advance(60_000);
    expect(await s.closed).toEqual(SESSION_ENDED);
    expect(await stillOpen(live)).toBe(true);
    live.close();
  });

  it('[ID-07d] 輪換：訪客在一個分頁登入時不主動關閉，時間再經過 60 秒後另一個分頁以舊 session 建立的連線已以 4001 關閉', async () => {
    const clock = new FakeClock();
    const { base, port, mailer } = await boot('sqlite::memory:', {}, { clock });
    const { email, password } = await verifiedEmailMember(base, mailer, { email: 'rot@example.com' });
    const guest = new Client(base);
    await guest.req('POST', '/api/session', {});
    const tab1 = await Socket.open(port, guest.cookie);
    const tab2 = await Socket.open(port, guest.cookie);
    // tab1 停止自己的即時連線後登入（前端的做法，design Decision 7）；login 輪換 session，舊 session 被刪除
    tab1.close();
    await tab1.closed;
    expect((await guest.req('POST', '/api/auth/login', { email, password })).status).toBe(200);
    const fresh = await Socket.open(port, guest.cookie);
    // 輪換不主動關閉（design Decision 7）
    expect(await stillOpen(tab2)).toBe(true);
    await clock.advance(60_000);
    expect(await tab2.closed).toEqual(SESSION_ENDED);
    expect(await stillOpen(fresh)).toBe(true);
    fresh.close();
  });
});

describe('WebSocket 與對局', () => {
  it('[ID-08a] upgrade 要檢查 Origin 與 session', async () => {
    const { base, port } = await boot();
    const c = new Client(base);
    await expect(Socket.open(port, '')).rejects.toThrow('ws 401');
    await c.req('POST', '/api/session', {});
    await expect(Socket.open(port, c.cookie, 'https://evil.example')).rejects.toThrow('ws 403');
    const s = await Socket.open(port, c.cookie);
    expect((await s.wait('welcome')).user.kind).toBe('guest');
    s.close();
  });

  it('建房、補電腦、開局、送出合法指令；進行中拿不到重播與 seed（P-REC-02）', async () => {
    const { base, port } = await boot();
    const c = new Client(base);
    const me = (await c.req('POST', '/api/session', {})).json.user;
    const room = (await c.req('POST', '/api/rooms', { settings })).json;
    expect(room.code).toMatch(/^[A-Z2-9]{6}$/);
    expect((await c.req('GET', `/api/rooms/by-code/${room.code.toLowerCase()}`)).json.roomId).toBe(room.roomId);
    const s = await Socket.open(port, c.cookie);
    await s.wait('welcome');
    s.send({ type: 'room.join', roomId: room.roomId });
    await s.wait('room.state', (m) => m.room.seats[0]!.user?.id === me.id);
    s.send({ type: 'room.start', roomId: room.roomId });
    const first = await s.wait('view');
    expect(first.viewer).toEqual({ kind: 'seat', seat: 0 });
    expect(JSON.stringify(first)).not.toContain('seed');
    expect((await c.req('GET', `/api/matches/${first.matchId}/replay`)).status).toBe(404);

    // 用跟前端一樣的方式：拿 view 算出合法指令後送出（D-PLAT-14）
    let acted = 0;
    for (let i = 0; i < 40 && acted < 3; i++) {
      const v = s.msgs.filter((m): m is Extract<ServerMsg, { type: 'view' }> => m.type === 'view').at(-1)!;
      const mine = v.pending.find((p) => p.seat === 0);
      if (!mine || v.queued) {
        await s.wait('view', (m) => m.version > v.version || (!!m.pending.length && !m.queued && m !== v));
        continue;
      }
      const legal = sample.legal(v.view as never, 0) as unknown[];
      const commandId = randomUUID();
      s.send({ type: 'cmd', commandId, matchId: v.matchId, expectedVersion: v.version, payload: legal[0] });
      const res = await Promise.race([s.wait('ack', (m) => m.commandId === commandId), s.wait('queued', (m) => m.commandId === commandId), s.wait('reject', (m) => m.commandId === commandId)]);
      expect(res.type).not.toBe('reject');
      acted++;
      await s.wait('view', (m) => m.version > v.version || (res.type === 'queued' && m.version === v.version && !!m.queued));
    }
    expect(acted).toBeGreaterThan(0);

    // 舊版本號的指令被拒絕並要求重新同步
    const commandId = randomUUID();
    s.send({ type: 'cmd', commandId, matchId: first.matchId, expectedVersion: 0, payload: {} });
    const rej = await s.wait('reject', (m) => m.commandId === commandId);
    expect(rej).toMatchObject({ resync: true });
    s.close();
  });

  it('重啟：進行中的對局從資料庫恢復，重新連線拿到同一個版本（D-PLAT-10）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'platform-'));
    dirs.push(dir);
    const url = `sqlite:${join(dir, 'test.db')}`;
    const a = await boot(url);
    const c = new Client(a.base);
    await c.req('POST', '/api/session', {});
    const room = (await c.req('POST', '/api/rooms', { settings })).json;
    const s = await Socket.open(a.port, c.cookie);
    await s.wait('welcome');
    s.send({ type: 'room.join', roomId: room.roomId });
    await s.wait('room.state');
    s.send({ type: 'room.start', roomId: room.roomId });
    const v1 = await s.wait('view');
    await new Promise((r) => setTimeout(r, 200));
    const last = s.msgs.filter((m): m is Extract<ServerMsg, { type: 'view' }> => m.type === 'view').at(-1)!;
    s.close();
    await a.server.close();
    servers.splice(servers.indexOf(a.server), 1);

    const b = await boot(url);
    const s2 = await Socket.open(b.port, c.cookie);
    const welcome = await s2.wait('welcome');
    expect(welcome.activeMatch).toEqual({ matchId: v1.matchId, roomId: room.roomId });
    s2.send({ type: 'hello', resume: { matchId: v1.matchId, lastVersion: last.version } });
    const v2 = await s2.wait('view');
    expect(v2.version).toBeGreaterThanOrEqual(last.version);
    expect(v2.matchId).toBe(v1.matchId);
    s2.close();
  });
});

describe('暫存與續玩的路由（MATCH-30、MATCH-36、REC-07）', () => {
  it('[MATCH-36][REC-07] 練習局暫存 → 清單列出 → 發起續玩進續玩房 → 開始回到同一場對局；未登入與非座位玩家被拒絕；暫存中拿不到重播與 seed', async () => {
    const { base, port, server } = await boot('sqlite::memory:', { SUSPEND_TTL_DAYS: '10' });
    const c = new Client(base);
    const me = (await c.req('POST', '/api/session', {})).json.user;
    const room = (await c.req('POST', '/api/rooms', { settings })).json;
    const s = await Socket.open(port, c.cookie);
    await s.wait('welcome');
    s.send({ type: 'room.join', roomId: room.roomId });
    await s.wait('room.state', (m) => m.room.seats[0]!.user?.id === me.id);
    s.send({ type: 'room.start', roomId: room.roomId });
    const first = await s.wait('view');

    // 唯一的真人發起暫存：全員同意，對局暫存、原房間關閉
    s.send({ type: 'match.suspend', matchId: first.matchId, action: 'propose' });
    await s.wait('match.suspended', (m) => m.matchId === first.matchId);
    await s.wait('room.closed', (m) => m.roomId === room.roomId && m.reason === 'suspended');
    expect(server.ctx.matches.get(first.matchId)).toBeNull();
    expect((await c.req('GET', `/api/matches/${first.matchId}/replay`)).status).toBe(404);

    // REC-07：清單、到期時間依設定的保存天數
    expect((await new Client(base).req('GET', '/api/me/suspended')).status).toBe(401);
    const list = (await c.req('GET', '/api/me/suspended')).json as Array<{ matchId: string; suspendedAt: number; expiresAt: number; roomId: string | null; seats: unknown[] }>;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ matchId: first.matchId, roomId: null });
    expect(list[0]!.expiresAt - list[0]!.suspendedAt).toBe(10 * 24 * 3600_000);
    expect(list[0]!.seats).toHaveLength(3);
    const stranger = new Client(base);
    await stranger.req('POST', '/api/session', {});
    expect((await stranger.req('GET', '/api/me/suspended')).json).toEqual([]);

    // MATCH-36：未登入 401，非座位玩家 403，座位玩家取得續玩房
    expect((await new Client(base).req('POST', `/api/matches/${first.matchId}/resume`)).status).toBe(401);
    expect((await stranger.req('POST', `/api/matches/${first.matchId}/resume`)).status).toBe(403);
    expect((await c.req('POST', `/api/matches/${randomUUID()}/resume`)).status).toBe(404);
    const resumed = await c.req('POST', `/api/matches/${first.matchId}/resume`);
    expect(resumed.status).toBe(200);
    expect((await c.req('POST', `/api/matches/${first.matchId}/resume`)).json.roomId).toBe(resumed.json.roomId);
    expect((await c.req('GET', '/api/me/suspended')).json[0].roomId).toBe(resumed.json.roomId);

    s.send({ type: 'room.join', roomId: resumed.json.roomId });
    const state = await s.wait('room.state', (m) => m.room.id === resumed.json.roomId && m.room.seats[0]!.user?.id === me.id);
    expect(state.room.resume).toMatchObject({ matchId: first.matchId });
    s.send({ type: 'room.start', roomId: resumed.json.roomId });
    const again = await s.wait('view', (m) => m.roomId === resumed.json.roomId);
    expect(again).toMatchObject({ matchId: first.matchId, version: first.version });
    expect((await c.req('GET', '/api/me/suspended')).json).toEqual([]);
    s.close();
  });
});

describe('玩家資料（ID-11 系列、REC-06、SDK-06）', () => {
  const SAMPLE_FIELD = { key: 'gender', options: ['male', 'female'], labelKey: 'sample.field.gender', hintKey: 'sample.field.gender.hint' };

  it('[SDK-06] 公開設定帶出遊戲宣告的欄位（鍵、選項、說明 key）', async () => {
    const { base } = await boot();
    const cfg = (await new Client(base).req('GET', '/api/config')).json;
    expect(cfg.games.find((g: { id: string }) => g.id === 'sample').playerFields).toEqual([SAMPLE_FIELD]);
  });

  it('[SDK-07] 公開設定帶出遊戲宣告的統計鍵（名稱、種類、顯示文字 key）', async () => {
    const { base } = await boot();
    const cfg = (await new Client(base).req('GET', '/api/config')).json;
    expect(cfg.games.find((g: { id: string }) => g.id === 'sample').statKeys).toEqual([{ key: 'score', kind: 'number', labelKey: 'sample.stat.score' }]);
  });

  it('[ID-11] 訪客可以設定、清除；非法值、未知欄位與遊戲被拒絕；暱稱失敗時玩家資料不變，玩家資料不合法時暱稱也不變', async () => {
    const { base } = await boot();
    const c = new Client(base);
    const guest = (await c.req('POST', '/api/session', {})).json.user;
    // 預設沒有
    expect(guest).toMatchObject({ kind: 'guest', attributes: {} });
    const set = (attributes: unknown) => c.req('PATCH', '/api/me', { attributes });
    expect((await set({ sample: { gender: 'female' } })).json.user).toMatchObject({ id: guest.id, name: guest.name, attributes: { sample: { gender: 'female' } } });
    expect((await c.req('GET', '/api/me')).json.user.attributes).toEqual({ sample: { gender: 'female' } });
    expect((await c.req('POST', '/api/session', {})).json.user.attributes).toEqual({ sample: { gender: 'female' } });
    expect((await set({ sample: { gender: 'male' } })).json.user.attributes).toEqual({ sample: { gender: 'male' } });
    // 只改暱稱不動玩家資料；兩個一起改
    expect((await c.req('PATCH', '/api/me', { name: '範例牌局玩家' })).json.user).toMatchObject({ name: '範例牌局玩家', attributes: { sample: { gender: 'male' } } });
    expect((await c.req('PATCH', '/api/me', { name: '另一個名字', attributes: { sample: { gender: 'female' } } })).json.user).toMatchObject({ name: '另一個名字', attributes: { sample: { gender: 'female' } } });
    // 暱稱不合法：整個請求失敗，玩家資料維持原值
    const bad = await c.req('PATCH', '/api/me', { name: 'admin', attributes: { sample: { gender: 'male' } } });
    expect(bad.json.error).toBe('nickname-reserved');
    expect((await c.req('GET', '/api/me')).json.user.attributes).toEqual({ sample: { gender: 'female' } });
    // 玩家資料不合法：整個請求失敗，暱稱也不變
    const bad2 = await c.req('PATCH', '/api/me', { name: '會被拒絕的名字', attributes: { sample: { gender: 'other' } } });
    expect({ status: bad2.status, error: bad2.json.error }).toEqual({ status: 400, error: 'bad-request' });
    expect((await c.req('GET', '/api/me')).json.user).toMatchObject({ name: '另一個名字', attributes: { sample: { gender: 'female' } } });
    // 非法值、不存在的欄位與遊戲、空物件、未知欄位、錯誤型別
    for (const body of [
      { attributes: { sample: { gender: 'other' } } },
      { attributes: { sample: { gender: '' } } },
      { attributes: { sample: { gender: 'Male' } } },
      { attributes: { sample: { gender: 1 } } },
      { attributes: { sample: { nope: 'male' } } },
      { attributes: { ghost: { gender: 'male' } } },
      { attributes: ['male'] },
      { gender: 'male' },
      {},
      { attributes: {}, extra: 1 },
    ]) {
      const r = await c.req('PATCH', '/api/me', body);
      expect({ body, status: r.status, error: r.json.error }).toEqual({ body, status: 400, error: 'bad-request' });
    }
    expect((await c.req('GET', '/api/me')).json.user.attributes).toEqual({ sample: { gender: 'female' } });
    // null 清除
    expect((await set({ sample: { gender: null } })).json.user.attributes).toEqual({});
    // 沒有 session、Origin 不對
    expect((await new Client(base).req('PATCH', '/api/me', { attributes: { sample: { gender: 'male' } } })).status).toBe(401);
    expect((await c.req('PATCH', '/api/me', { attributes: { sample: { gender: 'male' } } }, 'https://evil.example')).status).toBe(403);
  });

  it('[ID-11b] 訪客升級為會員後保留；公開個人頁、排行榜、房間與對局座位都不含玩家資料，本人的帳號資料有', async () => {
    const { base, port, mailer } = await boot();
    const c = new Client(base);
    const guest = (await c.req('POST', '/api/session', {})).json.user;
    await c.req('PATCH', '/api/me', { attributes: { sample: { gender: 'female' } } });
    const { reg } = await verifiedEmailMember(base, mailer, { client: c });
    // 申請時仍是訪客（ID-04），完成驗證後升級為會員，玩家資料保留
    expect(reg.json.user).toMatchObject({ id: guest.id, kind: 'guest', attributes: { sample: { gender: 'female' } } });
    expect((await c.req('GET', '/api/me')).json.user).toMatchObject({ id: guest.id, kind: 'member', attributes: { sample: { gender: 'female' } } });

    const profile = await c.req('GET', `/api/users/${guest.id}`);
    expect(profile.status).toBe(200);
    expect(JSON.stringify(profile.json)).not.toMatch(/gender|attributes|female/);
    expect(JSON.stringify((await c.req('GET', '/api/leaderboard?gameId=sample')).json)).not.toMatch(/gender|attributes|female/);

    const room = (await c.req('POST', '/api/rooms', { settings })).json;
    const s = await Socket.open(port, c.cookie);
    await s.wait('welcome');
    s.send({ type: 'room.join', roomId: room.roomId });
    await s.wait('room.state', (m) => m.room.seats[0]!.user?.id === guest.id);
    s.send({ type: 'room.start', roomId: room.roomId });
    const first = await s.wait('view');
    // welcome、room.state 與 view 的座位資訊都沒有玩家資料；遊戲內容（view.view）由遊戲自己決定怎麼公開，平台不放
    for (const m of s.msgs) expect(JSON.stringify(m.type === 'view' ? { seats: m.seats, presence: m.presence } : m)).not.toMatch(/gender|attributes|female/);
    expect(first.seats.length).toBeGreaterThan(0);
    s.close();
  });

  it('[REC-06][REC-06a] 對局開始時快照；開局後改設定不影響，賽後重播 API 提供同一份快照', async () => {
    const { server, base, port } = await boot();
    const c = new Client(base);
    await c.req('POST', '/api/session', {});
    await c.req('PATCH', '/api/me', { attributes: { sample: { gender: 'female' } } });
    const room = (await c.req('POST', '/api/rooms', { settings })).json;
    const s = await Socket.open(port, c.cookie);
    await s.wait('welcome');
    s.send({ type: 'room.join', roomId: room.roomId });
    await s.wait('room.state');
    s.send({ type: 'room.start', roomId: room.roomId });
    const v = await s.wait('view');
    // 開局後才改成男：這一局仍然是女
    await c.req('PATCH', '/api/me', { attributes: { sample: { gender: 'male' } } });
    // 進行中拿不到重播；中止對局（與結束一樣可以重播）之後才提供
    expect((await c.req('GET', `/api/matches/${v.matchId}/replay`)).status).toBe(404);
    await server.ctx.matches.get(v.matchId)!.abort('test');
    const replay = await c.req('GET', `/api/matches/${v.matchId}/replay`);
    expect(replay.status).toBe(200);
    // 3 個座位：真人（女）＋ 2 個電腦
    expect(replay.json.seatInit).toEqual([{ attributes: { gender: 'female' } }, { attributes: {} }, { attributes: {} }]);
    expect(JSON.stringify(replay.json.seats)).not.toMatch(/gender|attributes|female/);
    s.close();
  });
});

describe('積分重算與個人戰績（REPORT-09、REPORT-09a、RATE-08）', () => {
  /** 兩位訪客與一場已結算的積分局（直接走結算入口） */
  async function playedRanked(server: PlatformServer) {
    const { db, identity } = server.ctx;
    const a = await identity.createGuest();
    const b = await identity.createGuest();
    await ladderFor(db, 'sample', 'sample/solo', 'sample:s1');
    const seat = (seat: number, userId: string, result: 'win' | 'loss') => ({ seat, participant: { kind: 'user' as const, userId }, result, team: `p${seat}`, stats: { score: 3 - seat } });
    const report = {
      format: 1,
      matchId: 'm1',
      gameId: 'sample',
      rulesVersion: '1',
      rulesetId: 'sample/solo@1',
      options: {},
      startedAt: 1000,
      endedAt: 2000,
      endReason: 'completed',
      ranked: true,
      ladder: { family: 'sample/solo', seasonId: 'sample:s1' },
      category: 'versus',
      seats: [seat(0, a.id, 'win'), seat(1, b.id, 'loss')],
    };
    await settle(db, report, { now: 3000, statKeys: () => sample.statKeys });
    return { a, b };
  }

  async function adminClient(server: PlatformServer, base: string) {
    const c = new Client(base);
    const guest = (await c.req('POST', '/api/session', {})).json.user;
    await c.req('POST', '/api/auth/register', { email: 'root@example.com', password: 'correct horse' });
    await server.ctx.db.updateTable('users').set({ role: 'admin' }).where('id', '=', guest.id).execute();
    return c;
  }

  it('[REPORT-09] 非管理員被拒絕；管理員預設只比對，不一致時回報、套用後修正', async () => {
    const { server, base } = await boot();
    const { a } = await playedRanked(server);
    const guest = new Client(base);
    await guest.req('POST', '/api/session', {});
    expect((await guest.req('POST', '/api/admin/ratings/recompute', {})).status).toBe(403);

    const admin = await adminClient(server, base);
    expect((await admin.req('POST', '/api/admin/ratings/recompute', {})).json).toEqual({ ok: true, applied: false, legacy: false, count: 0, mismatches: [] });

    await server.ctx.db.updateTable('ratings').set({ mu: 99 }).where('user_id', '=', a.id).execute();
    const dry = (await admin.req('POST', '/api/admin/ratings/recompute', { apply: false })).json;
    expect(dry).toMatchObject({ applied: false, count: 1 });
    expect((await server.ctx.db.selectFrom('ratings').select('mu').where('user_id', '=', a.id).executeTakeFirstOrThrow()).mu).toBe(99);

    const applied = (await admin.req('POST', '/api/admin/ratings/recompute', { apply: true })).json;
    expect(applied).toMatchObject({ applied: true, count: 1 });
    expect((await server.ctx.db.selectFrom('ratings').select('mu').where('user_id', '=', a.id).executeTakeFirstOrThrow()).mu).toBeLessThan(99);
    expect((await admin.req('POST', '/api/admin/ratings/recompute', {})).json).toMatchObject({ count: 0 });
  });

  it('[REPORT-09a] 有沒有對應報告的積分紀錄時，套用回 409 legacy-history 且積分不變；只比對仍可執行', async () => {
    const { server, base } = await boot();
    const { a } = await playedRanked(server);
    await server.ctx.db
      .insertInto('rating_events')
      .values({ seq: 0, games_after: 1, match_id: 'legacy', user_id: a.id, ladder_id: 'sample/solo:s1', mu_before: 25, sigma_before: 8, mu_after: 26, sigma_after: 7, created_at: 1 })
      .execute();
    const admin = await adminClient(server, base);
    const res = await admin.req('POST', '/api/admin/ratings/recompute', { apply: true });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ error: 'legacy-history' });
    expect((await admin.req('POST', '/api/admin/ratings/recompute', {})).json).toMatchObject({ applied: false, legacy: true });
  });

  it('[RATE-08] 公開個人頁的戰績從報告算出：總局數、勝場、積分與最近對局', async () => {
    const { server, base } = await boot();
    const { a } = await playedRanked(server);
    const p = (await new Client(base).req('GET', `/api/users/${a.id}`)).json;
    expect(p.totals).toEqual({ games: 1, wins: 1 });
    expect(p.byStat).toEqual([]);
    expect(p.ratings).toMatchObject([{ ladderId: 'sample/solo:s1', games: 1, provisional: true }]);
    expect(p.recent).toMatchObject([{ matchId: 'm1', gameId: 'sample', rulesetId: 'sample/solo@1', result: 'win', ranked: true, status: 'finished' }]);
  });
});

describe('[BOT-01] bot worker pool', () => {
  it('[BOT-01] 在 worker thread 裡算出合法指令，並傳遞遮蔽後歷史事件給電腦策略', async () => {
    // 沒有 GAMES_DIR 的非 production 環境：worker 用 workspace 內的遊戲原始碼
    const pool = new WorkerBotPool(1, silentLogger, { production: false });
    try {
      const s = sample.setup('sample/solo@1', {}, 4, new Uint8Array(32).fill(7));
      const p = sample.pending(s)[0]!;
      const view = sample.view(s, seatViewer(p.seat));
      const legal = sample.legal(view, p.seat) as unknown[];
      const cmd = await pool.decide({ gameId: 'sample', rulesVersion: sample.rulesVersion, rulesetId: 'sample/solo@1', level: 'normal', view, seat: p.seat, legal, budgetMs: 100, rngSeed: Array(32).fill(1), events: [] });
      expect(legal.map((x) => JSON.stringify(x))).toContain(JSON.stringify(cmd));
    } finally {
      await pool.close();
    }
  });
});

describe('成就的啟動補算（ACH-12）', () => {
  it('[ACH-12] 啟動時補算既有的報告並記錄指紋；定義沒有改變時再次啟動不重算', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'platform-ach-'));
    dirs.push(dir);
    const url = `sqlite:${join(dir, 'test.db')}`;

    const first = await boot(url);
    const { db, identity } = first.server.ctx;
    const a = await identity.createGuest();
    const b = await identity.createGuest();
    const seat = (n: number, userId: string, result: 'win' | 'loss') => ({ seat: n, participant: { kind: 'user' as const, userId }, result, team: `p${n}`, stats: { score: 2 - n } });
    const report = (id: string) => ({
      format: 1,
      matchId: id,
      gameId: 'sample',
      rulesVersion: '1',
      rulesetId: 'sample/solo@1',
      options: {},
      startedAt: 1000,
      endedAt: 2000,
      endReason: 'completed',
      ranked: false,
      ladder: null,
      category: 'versus',
      seats: [seat(0, a.id, 'win'), seat(1, b.id, 'loss')],
    });
    // 模擬部署前結算的報告：結算時沒有任何成就定義
    await settle(db, report('m1'), { now: 7000, statKeys: () => sample.statKeys, catalog: [] });
    expect(await db.selectFrom('achievement_progress').select('user_id').execute()).toEqual([]);
    // 部署前的資料庫沒有指紋（第一次啟動時的空資料庫記下的指紋不算）
    await db.deleteFrom('achievement_meta').execute();
    await first.server.close();
    servers.splice(servers.indexOf(first.server), 1);

    const second = await boot(url);
    const unlock = await second.server.ctx.db.selectFrom('achievement_unlocks').selectAll().where('user_id', '=', a.id).where('achievement_id', '=', 'platform:wins').executeTakeFirstOrThrow();
    expect(unlock).toMatchObject({ tier: 1, match_id: 'm1', unlocked_at: 7000 });
    expect((await second.server.ctx.db.selectFrom('achievement_meta').select('value').where('name', '=', 'fingerprint').executeTakeFirstOrThrow()).value).toMatch(/^[0-9a-f]{64}$/);

    // 動手腳後再次啟動：定義沒有改變，所以不重算
    await second.server.ctx.db.updateTable('achievement_progress').set({ state: '{"value":99}' }).where('user_id', '=', a.id).where('achievement_id', '=', 'platform:wins').execute();
    await second.server.close();
    servers.splice(servers.indexOf(second.server), 1);
    const third = await boot(url);
    expect(JSON.parse((await third.server.ctx.db.selectFrom('achievement_progress').select('state').where('user_id', '=', a.id).where('achievement_id', '=', 'platform:wins').executeTakeFirstOrThrow()).state)).toEqual({ value: 99 });
  });
});

describe('外接遊戲的註冊（EXT-01）', () => {
  const descriptor = {
    protocol: 1,
    id: 'arena',
    rulesVersion: '1',
    startUrl: 'http://127.0.0.1:9/start',
    playUrl: 'http://127.0.0.1:9/play',
    secretEnv: 'EXT_SECRET_ARENA',
    rulesets: [{ id: 'arena/ffa@1', family: 'arena/ffa', nameKey: 'arena.ffa', seats: { min: 2, max: 4 } }],
    statKeys: [{ key: 'kills', kind: 'number', labelKey: 'arena.kills' }],
    achievements: [],
    messages: { 'zh-TW': { 'arena.ffa': '混戰', 'arena.kills': '擊倒' }, en: { 'arena.ffa': 'Free for all', 'arena.kills': 'Kills' } },
  };

  it('[EXT-01] 啟動時載入描述資料檔：遊戲清單列出外接遊戲與它的字串，不外洩密鑰與開局通知網址', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'platform-ext-'));
    dirs.push(dir);
    const file = join(dir, 'external.json');
    writeFileSync(file, JSON.stringify([descriptor, { ...descriptor, id: 'broken', secretEnv: 'EXT_MISSING' }]));
    const { base } = await boot('sqlite::memory:', { EXTERNAL_GAMES_FILE: file, EXT_SECRET_ARENA: 'x'.repeat(40) });
    const cfg = (await new Client(base).req('GET', '/api/config')).json as { games: Array<{ id: string; external: { playUrl: string; messages: Record<string, Record<string, string>> } | null; rulesets: Array<{ rankedEligible: boolean }> }> };
    expect(cfg.games.map((g) => g.id).sort()).toEqual(['arena', 'big-two', 'mahjong', 'mini-bridge', 'sample']);
    const arena = cfg.games.find((g) => g.id === 'arena')!;
    expect(arena.external).toEqual({ playUrl: 'http://127.0.0.1:9/play', messages: descriptor.messages });
    expect(arena.rulesets.every((r) => !r.rankedEligible)).toBe(true);
    expect(cfg.games.find((g) => g.id === 'sample')!.external).toBeNull();
    const text = JSON.stringify(cfg);
    expect(text).not.toContain('x'.repeat(40));
    expect(text).not.toContain('/start');
  });
});

const ARENA_KEY = 'k'.repeat(40);
const arenaDescriptor = {
  protocol: 1,
  id: 'arena',
  rulesVersion: '1',
  startUrl: 'http://127.0.0.1:9/start',
  playUrl: 'http://127.0.0.1:9/play',
  secretEnv: 'EXT_SECRET_ARENA',
  rulesets: [{ id: 'arena/ffa@1', family: 'arena/ffa', nameKey: 'arena.ffa', seats: { min: 2, max: 4 } }],
  statKeys: [{ key: 'kills', kind: 'number', labelKey: 'arena.kills' }],
  achievements: [],
  messages: { 'zh-TW': { 'arena.ffa': '混戰', 'arena.kills': '擊倒' }, en: { 'arena.ffa': 'Free for all', 'arena.kills': 'Kills' } },
};
const arenaSettings = { ...settings, gameId: 'arena', rulesetId: 'arena/ffa@1', seats: 2, botFill: null };

/** 啟動帶 arena 外接遊戲的伺服器；遊戲伺服器的開局通知由 `notified` 記錄，回應 204 */
async function bootArena() {
  const dir = mkdtempSync(join(tmpdir(), 'platform-ext-'));
  dirs.push(dir);
  const file = join(dir, 'external.json');
  writeFileSync(file, JSON.stringify([arenaDescriptor]));
  const notified: string[] = [];
  const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    notified.push(String(init?.body ?? ''));
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  const booted = await boot('sqlite::memory:', { EXTERNAL_GAMES_FILE: file, EXT_SECRET_ARENA: ARENA_KEY }, { fetch: fakeFetch });
  return { ...booted, notified };
}

/** 兩位訪客進同一間 arena 房間、都準備好後由房主開始；回傳對局 id 與兩位玩家 */
async function startArenaMatch(base: string, port: number) {
  const [a, b] = [new Client(base), new Client(base)];
  const users = [(await a.req('POST', '/api/session', {})).json.user as { id: string }, (await b.req('POST', '/api/session', {})).json.user as { id: string }];
  const room = (await a.req('POST', '/api/rooms', { settings: arenaSettings })).json as { roomId: string };
  const sockets = [await Socket.open(port, a.cookie), await Socket.open(port, b.cookie)];
  for (const s of sockets) {
    await s.wait('welcome');
    s.send({ type: 'room.join', roomId: room.roomId });
    s.send({ type: 'room.ready', roomId: room.roomId, ready: true });
  }
  await sockets[0]!.wait('room.state', (m) => m.room.seats.every((x) => x.user && x.ready));
  sockets[0]!.send({ type: 'room.start', roomId: room.roomId });
  const started = await sockets[0]!.wait('room.state', (m) => m.room.state === 'playing');
  return { clients: [a, b], users, sockets, matchId: started.room.matchId!, roomId: room.roomId };
}

describe('外接對局的入場憑證路由（EXT-05、EXT-05a）', () => {
  it('[EXT-05] 座位玩家 POST 取得憑證；[EXT-05a] 未登入與非座位玩家被拒絕', async () => {
    const { base, port, notified } = await bootArena();
    const m = await startArenaMatch(base, port);
    expect(notified).toHaveLength(1);
    const ok = await m.clients[1]!.req('POST', `/api/matches/${m.matchId}/entry`);
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ playUrl: 'http://127.0.0.1:9/play' });
    expect(typeof ok.json.token).toBe('string');
    expect((await new Client(base).req('POST', `/api/matches/${m.matchId}/entry`)).status).toBe(401);
    const stranger = new Client(base);
    await stranger.req('POST', '/api/session', {});
    const denied = await stranger.req('POST', `/api/matches/${m.matchId}/entry`);
    expect(denied.status).toBe(403);
    expect(denied.json).toMatchObject({ error: 'not-in-match' });
    for (const s of m.sockets) s.close();
  });
});

describe('外接遊戲頁面的嵌入（EXT-13）', () => {
  it('[EXT-13] 頁面的 CSP 只放行外接遊戲玩家頁面的來源作為 frame-src；沒有外接遊戲時只有同源', async () => {
    const dist = mkdtempSync(join(tmpdir(), 'fp-web-'));
    dirs.push(dist);
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title></title><p>v1</p>');
    const dir = mkdtempSync(join(tmpdir(), 'platform-ext-'));
    dirs.push(dir);
    const file = join(dir, 'external.json');
    writeFileSync(file, JSON.stringify([{ ...arenaDescriptor, playUrl: 'http://127.0.0.1:9/play/index.html?x=1' }]));
    const withArena = await boot('sqlite::memory:', { WEB_DIST: dist, EXTERNAL_GAMES_FILE: file, EXT_SECRET_ARENA: ARENA_KEY });
    expect((await fetch(`${withArena.base}/`)).headers.get('content-security-policy')).toContain("frame-src 'self' http://127.0.0.1:9;");
    const plain = await boot('sqlite::memory:', { WEB_DIST: dist });
    expect((await fetch(`${plain.base}/`)).headers.get('content-security-policy')).toContain("frame-src 'self';");
  });
});

describe('外接報告送入的路由（EXT-06、EXT-07）', () => {
  const reportFor = (matchId: string, userIds: string[]) => ({
    format: 1,
    matchId,
    gameId: 'arena',
    rulesVersion: '1',
    rulesetId: 'arena/ffa@1',
    options: {},
    startedAt: Date.now(),
    endedAt: Date.now() + 1000,
    endReason: 'completed',
    ranked: false,
    ladder: null,
    category: 'versus',
    seats: userIds.map((userId, seat) => ({ seat, participant: { kind: 'user', userId }, result: seat === 0 ? 'win' : 'loss', team: `p${seat}`, stats: { kills: seat } })),
  });
  /** 不帶 Origin 的伺服器對伺服器請求；`headers` 由呼叫端用簽章工具產生 */
  const post = async (base: string, body: string, headers: Record<string, string>) => {
    const res = await fetch(`${base}/api/external/reports`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  it('[EXT-06] 錯誤的簽章、過期的時間戳、未註冊的伺服器 id、被改動的內容與缺少的標頭：全部被拒絕，沒有任何資料寫入', async () => {
    const { base, port, server } = await bootArena();
    const m = await startArenaMatch(base, port);
    const body = JSON.stringify(reportFor(m.matchId, m.users.map((u) => u.id)));
    const now = Date.now();
    const rejected = [
      ['錯誤的簽章', await post(base, body, signedHeaders('arena', 'z'.repeat(40), now, body)), 'bad-signature'],
      ['過期的時間戳', await post(base, body, signedHeaders('arena', ARENA_KEY, now - 6 * 60_000, body)), 'stale-timestamp'],
      ['未註冊的伺服器', await post(base, body, signedHeaders('ghost', ARENA_KEY, now, body)), 'unknown-server'],
      ['內容被改動', await post(base, body.replace('"kills":1', '"kills":99'), signedHeaders('arena', ARENA_KEY, now, body)), 'bad-signature'],
      ['沒有簽章標頭', await post(base, body, {}), 'unknown-server'],
    ] as const;
    for (const [name, res, code] of rejected) {
      expect(res.status, name).toBe(401);
      expect(res.json, name).toEqual({ error: code });
    }
    expect(await server.ctx.db.selectFrom('match_reports').selectAll().execute()).toEqual([]);
    expect((await server.ctx.db.selectFrom('external_matches').select('status').where('id', '=', m.matchId).executeTakeFirstOrThrow()).status).toBe('playing');
    for (const s of m.sockets) s.close();
  });

  it('[EXT-07] 帶有效簽章的報告被結算並回傳序號；相同內容重送回傳相同序號並標示重複；簽章有效但不是 JSON 是 400', async () => {
    const { base, port, server } = await bootArena();
    const m = await startArenaMatch(base, port);
    const body = JSON.stringify(reportFor(m.matchId, m.users.map((u) => u.id)));
    const first = await post(base, body, signedHeaders('arena', ARENA_KEY, Date.now(), body));
    expect(first).toEqual({ status: 200, json: { ok: true, seq: expect.any(Number), duplicate: false } });
    const again = await post(base, body, signedHeaders('arena', ARENA_KEY, Date.now(), body));
    expect(again).toEqual({ status: 200, json: { ok: true, seq: first.json.seq, duplicate: true } });
    expect(await server.ctx.db.selectFrom('match_reports').selectAll().execute()).toHaveLength(1);
    // 對局結束：房間離開進行中，座位玩家拿不到入場憑證
    expect((await m.clients[0]!.req('POST', `/api/matches/${m.matchId}/entry`)).status).toBe(403);
    // 外接對局沒有平台重播（EXT-10），個人頁標示為不可重播
    expect((await m.clients[0]!.req('GET', `/api/matches/${m.matchId}/replay`)).status).toBe(404);
    const profile = (await m.clients[0]!.req('GET', `/api/users/${m.users[0]!.id}`)).json as { recent: Array<{ matchId: string; replayable: boolean }> };
    expect(profile.recent).toEqual([expect.objectContaining({ matchId: m.matchId, replayable: false })]);
    const junk = 'not json';
    expect(await post(base, junk, signedHeaders('arena', ARENA_KEY, Date.now(), junk))).toEqual({ status: 400, json: { error: 'bad-request' } });
    for (const s of m.sockets) s.close();
  });
});

describe('檢舉與停權（CHAT-03）', () => {
  it('[CHAT-03] 玩家可檢舉其他玩家，管理員可查看並停權且即時踢下線與阻擋登入', async () => {
    const { server, base, port, mailer } = await boot();
    const reporter = new Client(base);
    await reporter.req('POST', '/api/session', {});
    const targetReg = await verifiedEmailMember(base, mailer, { email: 'badguy@example.com' });
    const targetWs = await Socket.open(port, targetReg.client.cookie);
    await targetWs.wait('welcome');

    const rep = await reporter.req('POST', '/api/reports', { targetUserId: targetReg.guest.id, reason: 'toxic chat' });
    expect(rep.status).toBe(200);
    expect((await reporter.req('GET', '/api/admin/reports')).status).toBe(403);

    const admin = new Client(base);
    const adminUser = (await admin.req('POST', '/api/session', {})).json.user;
    await server.ctx.db.updateTable('users').set({ role: 'admin' }).where('id', '=', adminUser.id).execute();

    const list = await admin.req('GET', '/api/admin/reports');
    expect(list.status).toBe(200);
    expect(list.json).toEqual([expect.objectContaining({ target_user_id: targetReg.guest.id, reason: 'toxic chat', status: 'open', banned: false })]);

    const banned = await admin.req('POST', `/api/admin/users/${targetReg.guest.id}/ban`, { banned: true });
    expect(banned.status).toBe(200);
    expect(await targetWs.closed).toEqual({ code: 4003, reason: 'banned' });
    expect((await targetReg.client.req('GET', '/api/me')).status).toBe(401);
    const relogin = await new Client(base).req('POST', '/api/auth/login', { email: targetReg.email, password: targetReg.password });
    expect(relogin.status).toBe(403);
    expect(relogin.json.error).toBe('banned');
  });
});
