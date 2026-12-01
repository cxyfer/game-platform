import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { seatViewer } from '@platform/game-sdk';
import { ladderFor, settle, signedHeaders, silentLogger, type Mailer, type PasswordHasher } from '@platform/core';
import type { ServerMsg } from '@platform/protocol';
import { sample } from '@sample/rules';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createPlatformServer, type PlatformServer } from '../src/app';
import { WorkerBotPool } from '../src/bot-pool';
import { loadConfig } from '../src/config';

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
  async req(method: string, path: string, body?: unknown, origin: string | null = ORIGIN) {
    const headers: Record<string, string> = { cookie: this.cookie };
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
    return { status: res.status, json: text ? JSON.parse(text) : null };
  }
}

/**
 * 建立「已驗證 Email 的會員」並回傳其 Client：目前走「訪客 session → 註冊 → 開啟驗證連結」。
 * 之後註冊改成先驗證才完成時，只需要改這一個 helper。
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
  constructor(readonly ws: WebSocket) {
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
    expect((await c.req('GET', '/healthz')).json).toMatchObject({ ok: true });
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

  it('訪客建立依 IP 限流：預設每分鐘 20 次；RATE_LIMIT_SCALE 調整額度（端到端測試用它避免被 429）', async () => {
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

  it('註冊、驗證、登入會輪換 session；登出後 session 失效', async () => {
    const { base, mailer } = await boot();
    const c = new Client(base);
    const guest = (await c.req('POST', '/api/session', {})).json.user;
    const before = c.cookie;
    const reg = await c.req('POST', '/api/auth/register', { email: 'ann@example.com', password: 'correct horse' });
    expect(reg.json.user).toMatchObject({ id: guest.id, kind: 'member', emailVerified: false });
    expect(c.cookie).not.toBe(before);
    expect((await c.req('POST', '/api/auth/verify', { token: mailer.token() })).status).toBe(200);
    expect((await c.req('GET', '/api/me')).json.user.emailVerified).toBe(true);
    await c.req('POST', '/api/auth/logout', {});
    expect((await c.req('GET', '/api/me')).status).toBe(401);
    const other = new Client(base);
    expect((await other.req('POST', '/api/auth/login', { email: 'ann@example.com', password: 'nope-nope' })).status).toBe(401);
    expect((await other.req('POST', '/api/auth/login', { email: 'ann@example.com', password: 'correct horse' })).json.user.id).toBe(guest.id);
  });
});

describe('WebSocket 與對局', () => {
  it('upgrade 要檢查 Origin 與 session', async () => {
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
    expect(reg.json.user).toMatchObject({ id: guest.id, kind: 'member', attributes: { sample: { gender: 'female' } } });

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

describe('bot worker pool（P-BOT-01）', () => {
  it('在 worker thread 裡算出合法指令', async () => {
    // 沒有 GAMES_DIR 的非 production 環境：worker 用 workspace 內的遊戲原始碼
    const pool = new WorkerBotPool(1, silentLogger, { production: false });
    try {
      const s = sample.setup('sample/solo@1', {}, 4, new Uint8Array(32).fill(7));
      const p = sample.pending(s)[0]!;
      const view = sample.view(s, seatViewer(p.seat));
      const legal = sample.legal(view, p.seat) as unknown[];
      const cmd = await pool.decide({ gameId: 'sample', rulesVersion: sample.rulesVersion, level: 'normal', view, seat: p.seat, legal, budgetMs: 100, rngSeed: Array(32).fill(1) });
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
    expect(cfg.games.map((g) => g.id).sort()).toEqual(['arena', 'sample']);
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
