// 遊戲套件載入（ADR-0005、GAME_MODULE §9）：用一款純 JS 的玩具遊戲模擬「平台以外建置的遊戲套件」
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { silentLogger, type Logger } from '@platform/core';
import { SDK_VERSION, resumeLevelOf } from '@platform/game-sdk';
import { afterEach, describe, expect, it } from 'vitest';
import { buildGamePackage } from '../../../packages/game-build/src/index';
import { createPlatformServer, type PlatformServer } from '../src/app';
import { loadConfig } from '../src/config';
import { buildRegistry, checkServerEntry, loadGames } from '../src/games';

const ORIGIN = 'http://localhost:5173';

/** 最小可註冊的 GameModule：只為了載入與上架，不會真的開局 */
const TOY_SERVER = `
const schema = { safeParse: (x) => ({ success: true, data: x }) };
const module = {
  id: 'toy', rulesVersion: '1', commandSchema: schema,
  rulesets: [{ id: 'toy/basic@1', family: 'toy/basic', nameKey: 'toy.basic', seats: { min: 2, max: 4 }, options: schema, rankedEligible: false }],
  setup: () => ({}), pending: () => [], apply: (s) => ({ ok: true, state: s, events: [] }), view: (s) => s,
  redact: (e) => e, legal: () => [], onTimeout: () => ({}), outcome: () => null, hiddenFacts: () => [],
};
export default { modules: [{ module, bots: { gameId: 'toy', policies: {} } }] };
`;

const dirs: string[] = [];
const servers: PlatformServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'platform-games-'));
  dirs.push(d);
  return d;
}

interface PkgOpts {
  dir: string;
  name: string;
  manifest?: Record<string, unknown>;
  server?: string;
  clientFiles?: string[];
}

function writePackage({ dir, name, manifest = {}, server = TOY_SERVER, clientFiles = ['client-abc.js', 'client-abc.css'] }: PkgOpts) {
  const root = join(dir, name);
  mkdirSync(join(root, 'server'), { recursive: true });
  mkdirSync(join(root, 'client'), { recursive: true });
  writeFileSync(join(root, 'server', 'server-abc.js'), server);
  for (const f of clientFiles) writeFileSync(join(root, 'client', f), f.endsWith('.js') ? 'export default {};' : '.toy{}');
  const m = {
    format: SDK_VERSION,
    id: 'toy',
    version: '1.2.3',
    server: 'server-abc.js',
    client: { script: 'client-abc.js', styles: ['client-abc.css'] },
    reservedNames: ['玩具'],
    ...manifest,
  };
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(m));
}

function recordingLogger() {
  const lines: Array<{ level: string; msg: string; data?: Record<string, unknown> }> = [];
  const log: Logger = {
    info: (msg, data) => lines.push({ level: 'info', msg, data }),
    warn: (msg, data) => lines.push({ level: 'warn', msg, data }),
    error: (msg, data) => lines.push({ level: 'error', msg, data }),
  };
  return { log, lines };
}

describe('遊戲套件載入（ADR-0005）', () => {
  it('[PKG-02][PKG-03][PKG-04][SDK-06b][SDK-07b] 只載入合格的套件（格式版本必須等於平台支援的版本，舊格式與新格式都跳過），其他的跳過並記錄原因（D-PLAT-30）', async () => {
    const dir = tmp();
    writePackage({ dir, name: 'toy' });
    writePackage({ dir, name: 'future', manifest: { id: 'future', format: SDK_VERSION + 1 } });
    writePackage({ dir, name: 'legacy', manifest: { id: 'legacy', format: 2 } }); // 舊格式（SDK-06b、SDK-07b）
    writePackage({ dir, name: 'renamed' }); // 目錄名稱與 id 不符
    writePackage({ dir, name: 'nomodules', manifest: { id: 'nomodules' }, server: 'export default {};' });
    writePackage({ dir, name: 'noclient', manifest: { id: 'noclient' }, clientFiles: [] });
    writePackage({ dir, name: 'escape', manifest: { id: 'escape', server: '../../evil.js' } });
    writePackage({ dir, name: 'admin', manifest: { id: 'admin' } }); // 跟平台路徑 /admin 撞名（D-PLAT-37）
    mkdirSync(join(dir, 'empty'));
    mkdirSync(join(dir, '.cache'));
    writeFileSync(join(dir, 'README.txt'), 'not a game');

    const { log, lines } = recordingLogger();
    const games = await loadGames({ gamesDir: dir, production: true }, log);
    expect(games.map((g) => g.id)).toEqual(['toy']);
    expect(games[0]).toMatchObject({ version: '1.2.3', reservedNames: ['玩具'], client: { script: 'client-abc.js', styles: ['client-abc.css'] } });

    const skipped = Object.fromEntries(
      lines.filter((l) => l.msg === 'game package skipped').map((l) => [String(l.data?.dir).split(/[\\/]/).pop(), String(l.data?.error)]),
    );
    expect(Object.keys(skipped).sort()).toEqual(['admin', 'empty', 'escape', 'future', 'legacy', 'noclient', 'nomodules', 'renamed']);
    expect(skipped.admin).toMatch(/reserved by the platform/);
    expect(skipped.future).toMatch(/unsupported package format/);
    // 統計宣告使格式遞增為 3（SDK-07b）；之後的版本仍然拒絕格式 2 的套件
    expect(SDK_VERSION).toBeGreaterThanOrEqual(3);
    expect(skipped.legacy).toMatch(/unsupported package format 2 /);
    expect(skipped.renamed).toMatch(/does not match game id/);
    expect(skipped.nomodules).toMatch(/modules/);
    expect(skipped.noclient).toMatch(/client file is missing/);
    expect(skipped.escape).toMatch(/invalid manifest/);
    expect(skipped.empty).toMatch(/manifest.json is missing/);
  });

  it('[PKG-01] 依載入順序註冊，同一款遊戲的最後一個版本給新對局用', async () => {
    const dir = tmp();
    writePackage({ dir, name: 'toy' });
    const [toy] = await loadGames({ gamesDir: dir, production: true }, silentLogger);
    const v1 = toy!.entry.modules[0]!;
    const v2 = { ...v1, module: { ...v1.module, rulesVersion: '2' } };
    const registry = buildRegistry([{ ...toy!, entry: { modules: [v1, v2] } }]);
    expect(registry.current('toy')?.module.rulesVersion).toBe('2');
    // 舊版本留著給進行中的對局與重播（GAME_MODULE §8）
    expect(registry.get('toy', '1')?.module.rulesVersion).toBe('1');
  });

  it('[PKG-01] production 沒有 GAMES_DIR 就以零款遊戲啟動；開發模式用 workspace 的遊戲', async () => {
    const { log, lines } = recordingLogger();
    expect(await loadGames({ production: true }, log)).toEqual([]);
    expect(lines.some((l) => l.level === 'warn' && /GAMES_DIR/.test(l.msg))).toBe(true);
    const dev = await loadGames({ production: false }, silentLogger);
    expect(dev.map((g) => g.id)).toEqual(['sample', 'big-two', 'mini-bridge', 'mahjong']);
    expect(dev.every((g) => g.client === null)).toBe(true);
    expect(await loadGames({ gamesDir: join(tmp(), 'missing'), production: true }, silentLogger)).toEqual([]);
  });

  it('[PKG-03] 入口形狀檢查：bots 與模組的 id 必須一致', () => {
    const ok = { modules: [{ module: { id: 'toy', rulesVersion: '1', rulesets: [{ id: 'toy/basic@1', family: 'toy/basic' }], commandSchema: { safeParse() {} }, ...fns() }, bots: { gameId: 'toy', policies: {} } }] };
    expect(() => checkServerEntry(ok, 'toy')).not.toThrow();
    expect(() => checkServerEntry({ modules: [{ ...ok.modules[0], bots: { gameId: 'other', policies: {} } }] }, 'toy')).toThrow(/bots.gameId/);
    expect(() => checkServerEntry({ modules: [{ ...ok.modules[0], module: { ...ok.modules[0]!.module, apply: 1 } }] }, 'toy')).toThrow(/apply/);
    expect(() => checkServerEntry(undefined, 'toy')).toThrow();
  });
});

function fns() {
  const f = () => null;
  return { setup: f, pending: f, apply: f, view: f, redact: f, legal: f, onTimeout: f, outcome: f };
}

describe('平台提供遊戲套件（D-PLAT-32、D-PLAT-34）', () => {
  it('注入遊戲清單、提供前端檔案、不公開伺服器入口、套用保留暱稱', async () => {
    const games = tmp();
    writePackage({ dir: games, name: 'toy' });
    const web = tmp();
    mkdirSync(join(web, 'assets'));
    writeFileSync(join(web, 'index.html'), '<!doctype html><html><head><title>t</title></head><body></body></html>');

    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: 'sqlite::memory:', PUBLIC_ORIGIN: ORIGIN, BOT_WORKERS: '0', WEB_DIST: web, GAMES_DIR: games });
    const server = await createPlatformServer({ config, log: silentLogger, mailer: null });
    servers.push(server);
    const base = `http://127.0.0.1:${await server.listen(0, '127.0.0.1')}`;

    for (const path of ['/', '/index.html', '/u/someone']) {
      const html = await (await fetch(base + path)).text();
      const json = html.match(/<script type="application\/json" id="platform-games">(.*?)<\/script>/)?.[1];
      expect(JSON.parse(json!)).toEqual([{ id: 'toy', version: '1.2.3', script: '/games/toy/client-abc.js', styles: ['/games/toy/client-abc.css'] }]);
      expect(html).toContain('<link rel="modulepreload" href="/games/toy/client-abc.js">');
      expect(html).not.toContain('<link rel="stylesheet"');
    }

    const js = await fetch(`${base}/games/toy/client-abc.js`);
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toMatch(/javascript/);
    expect(js.headers.get('cache-control')).toContain('immutable');
    // 伺服器入口與 manifest 不對外；找不到的檔案回 404，不回 index.html
    expect((await fetch(`${base}/games/toy/server-abc.js`)).status).toBe(404);
    expect((await fetch(`${base}/games/toy/manifest.json`)).status).toBe(404);
    expect((await fetch(`${base}/games/toy/missing.js`)).status).toBe(404);
    expect((await fetch(`${base}/games/other/client-abc.js`)).status).toBe(404);

    const cfg = (await (await fetch(`${base}/api/config`)).json()) as { games: Array<{ id: string }> };
    expect(cfg.games.map((g) => g.id)).toEqual(['toy']);

    // 遊戲提供的保留暱稱（D-PLAT-34）
    const s = await fetch(`${base}/api/session`, { method: 'POST', headers: { origin: ORIGIN } });
    const cookie = s.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const rename = (name: string) =>
      fetch(`${base}/api/me`, { method: 'PATCH', headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
    const bad = await rename('玩具');
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toBe('nickname-reserved');
    expect((await rename('範例牌局玩家')).status).toBe(200);
  });
});

/** 用 node:http 送請求，才能自訂 Host 標頭 */
function rawGet(port: number, path: string, host: string, method = 'GET'): Promise<{ status: number; location?: string }> {
  return new Promise((ok, fail) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { host } }, (res) => {
      res.resume();
      ok({ status: res.statusCode ?? 0, location: res.headers.location });
    });
    req.on('error', fail);
    req.end();
  });
}

describe('平台名稱與網址（D-PLAT-36、D-PLAT-37、D-OPS-03）', () => {
  it('PLATFORM_NAME 決定預設寄件人；明確設定的 SMTP_FROM 優先', () => {
    const base = { NODE_ENV: 'test', DATABASE_URL: 'sqlite::memory:' } as const;
    expect(loadConfig(base).env.PLATFORM_NAME).toBe('DDDDD');
    expect(loadConfig(base).env.SMTP_FROM).toBe('"DDDDD" <no-reply@localhost>');
    expect(loadConfig({ ...base, PLATFORM_NAME: 'Dev 平台', PUBLIC_ORIGIN: 'https://ddddd.app' }).env.SMTP_FROM).toBe('"Dev 平台" <no-reply@ddddd.app>');
    expect(loadConfig({ ...base, SMTP_FROM: 'Ops <ops@example.com>' }).env.SMTP_FROM).toBe('Ops <ops@example.com>');
    expect(() => loadConfig({ ...base, PLATFORM_NAME: '  ' })).toThrow(/PLATFORM_NAME/);
  });

  it('首頁注入平台名稱；遊戲子網域 301 轉回主網域', async () => {
    const games = tmp();
    writePackage({ dir: games, name: 'toy' });
    const web = tmp();
    writeFileSync(join(web, 'index.html'), '<!doctype html><html><head><title></title></head><body></body></html>');
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'sqlite::memory:',
      PUBLIC_ORIGIN: ORIGIN,
      BOT_WORKERS: '0',
      WEB_DIST: web,
      GAMES_DIR: games,
      PLATFORM_NAME: 'D<&>"',
    });
    const server = await createPlatformServer({ config, log: silentLogger, mailer: null });
    servers.push(server);
    const port = await server.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${port}`;

    // 名稱要轉義，不能變成 HTML
    expect(await (await fetch(`${base}/toy`)).text()).toContain('<title>D&#60;&#38;&#62;&#34;</title>');
    const cfg = (await (await fetch(`${base}/api/config`)).json()) as { platform: { name: string } };
    expect(cfg.platform.name).toBe('D<&>"');

    // 子網域首頁轉到 /<gameId>，其他路徑原樣轉過去；轉址目標永遠是 PUBLIC_ORIGIN
    expect(await rawGet(port, '/', 'toy.localhost:3000')).toEqual({ status: 301, location: `${ORIGIN}/toy` });
    expect(await rawGet(port, '/room/abc?watch=1', 'TOY.localhost')).toEqual({ status: 301, location: `${ORIGIN}/room/abc?watch=1` });
    // 不是已安裝遊戲的子網域、主網域本身、會改變狀態的請求都不轉
    expect((await rawGet(port, '/', 'other.localhost')).status).toBe(200);
    expect((await rawGet(port, '/', 'localhost:5173')).status).toBe(200);
    expect((await rawGet(port, '/api/session', 'toy.localhost', 'POST')).status).toBe(403);
  });
});

describe('載入時拒絕識別字不合法的遊戲（SDK-07c）', () => {
  const LONG = 'x'.repeat(65);
  // 在玩具遊戲的模組上疊加欄位，產生各種不合法的宣告
  const serverWith = (patch: string) => TOY_SERVER.replace("export default", `Object.assign(module, ${patch});\nexport default`);

  it('[SDK-07c] 過長或為空的規則版本、規則組 id、規則組家族、統計鍵名稱與重複的統計鍵：套件被跳過並記錄錯誤，合格的照常上架', async () => {
    const dir = tmp();
    writePackage({ dir, name: 'toy' });
    const cases: Record<string, string> = {
      longkey: serverWith(`{ statKeys: [{ key: '${LONG}', kind: 'number', labelKey: 'k' }] }`),
      emptykey: serverWith(`{ statKeys: [{ key: '', kind: 'number', labelKey: 'k' }] }`),
      dupkey: serverWith(`{ statKeys: [{ key: 'a', kind: 'number', labelKey: 'k' }, { key: 'a', kind: 'category', labelKey: 'k' }] }`),
      longversion: serverWith(`{ rulesVersion: '${LONG}' }`),
      emptyrsid: serverWith(`{ rulesets: [{ ...module.rulesets[0], id: '' }] }`),
      longfamily: serverWith(`{ rulesets: [{ ...module.rulesets[0], family: '${LONG}' }] }`),
    };
    for (const [name, server] of Object.entries(cases)) {
      // 套件 id 要等於目錄名稱，模組的 id 也要跟著換
      writePackage({ dir, name, manifest: { id: name }, server: server.replace("id: 'toy', rulesVersion", `id: '${name}', rulesVersion`).replace("gameId: 'toy'", `gameId: '${name}'`) });
    }

    const { log, lines } = recordingLogger();
    const games = await loadGames({ gamesDir: dir, production: true }, log);
    expect(games.map((g) => g.id)).toEqual(['toy']);
    const skipped = Object.fromEntries(
      lines.filter((l) => l.msg === 'game package skipped').map((l) => [String(l.data?.dir).split(/[\\/]/).pop(), String(l.data?.error)]),
    );
    expect(Object.keys(skipped).sort()).toEqual(Object.keys(cases).sort());
    expect(skipped.longkey).toMatch(/statKeys/);
    expect(skipped.dupkey).toMatch(/duplicate/);
    expect(skipped.longversion).toMatch(/rulesVersion/);
    expect(skipped.emptyrsid).toMatch(/ruleset/);
    expect(skipped.longfamily).toMatch(/family/);
  });

  it('[SDK-07c] 剛好 64 個字元的識別字通過', () => {
    const edge = 'x'.repeat(64);
    const e = checkServerEntry(
      {
        modules: [
          {
            module: {
              ...TOY_MODULE_SHAPE,
              rulesVersion: edge,
              statKeys: [{ key: edge, kind: 'category', labelKey: 'k' }],
              rulesets: [{ id: edge, family: edge }],
            },
            bots: { gameId: 'toy', policies: {} },
          },
        ],
      },
      'toy',
    );
    expect(e.modules).toHaveLength(1);
  });
});

const TOY_MODULE_SHAPE = Object.fromEntries([
  ['id', 'toy'],
  ['commandSchema', { safeParse: () => ({ success: true }) }],
  ...['setup', 'pending', 'apply', 'view', 'redact', 'legal', 'onTimeout', 'outcome'].map((fn) => [fn, () => null]),
]);

describe('成就宣告（SDK-08）', () => {
  const ACH = (patch: string) => `{ id: 'streak', nameKey: 'a.n', descriptionKey: 'a.d', categories: ['versus'], counter: { kind: 'streak', when: { result: 'win' } }, tiers: [2, 3], ${patch} }`;
  const serverWith = (name: string, achievements: string, extra = '') =>
    TOY_SERVER.replace("id: 'toy', rulesVersion", `id: '${name}', rulesVersion`)
      .replace("gameId: 'toy'", `gameId: '${name}'`)
      .replace('export default', `Object.assign(module, { ${extra} achievements: ${achievements} });\nexport default`);

  it('[SDK-08b] 成就宣告使格式版本遞增為 4，之後的版本仍然拒絕格式 3 的套件', async () => {
    expect(SDK_VERSION).toBeGreaterThanOrEqual(4);
    const dir = tmp();
    writePackage({ dir, name: 'toy' });
    writePackage({ dir, name: 'three', manifest: { id: 'three', format: 3 } });
    const { log, lines } = recordingLogger();
    const games = await loadGames({ gamesDir: dir, production: true }, log);
    expect(games.map((g) => g.id)).toEqual(['toy']);
    expect(lines.find((l) => l.msg === 'game package skipped' && /three/.test(String(l.data?.dir)))?.data?.error).toMatch(/unsupported package format 3 /);
  });

  it('[SDK-08] 宣告成就的遊戲正常上架，成就宣告原樣保留在模組上', async () => {
    const dir = tmp();
    writePackage({ dir, name: 'toy', server: serverWith('toy', `[${ACH('')}]`) });
    const games = await loadGames({ gamesDir: dir, production: true }, silentLogger);
    expect(games.map((g) => g.id)).toEqual(['toy']);
    expect(games[0]!.entry.modules[0]!.module.achievements?.map((a) => a.id)).toEqual(['streak']);
  });

  it('[SDK-08a] 引用沒有宣告的統計鍵、門檻不是由小到大、識別字重複、去重型：套件被跳過並記錄錯誤，其他遊戲照常上架', async () => {
    const dir = tmp();
    writePackage({ dir, name: 'toy' });
    const cases: Record<string, string> = {
      undeclared: serverWith('undeclared', `[${ACH("counter: { kind: 'sum', stat: 'nope' }")}]`),
      badtiers: serverWith('badtiers', `[${ACH('tiers: [5, 3]')}]`),
      dupid: serverWith('dupid', `[${ACH('')}, ${ACH('')}]`),
      distinct: serverWith('distinct', `[${ACH("counter: { kind: 'distinct', of: 'game' }")}]`),
      notarray: serverWith('notarray', `'nope'`),
    };
    for (const [name, server] of Object.entries(cases)) writePackage({ dir, name, manifest: { id: name }, server });
    const { log, lines } = recordingLogger();
    const games = await loadGames({ gamesDir: dir, production: true }, log);
    expect(games.map((g) => g.id)).toEqual(['toy']);
    const skipped = Object.fromEntries(lines.filter((l) => l.msg === 'game package skipped').map((l) => [String(l.data?.dir).split(/[\\/]/).pop(), String(l.data?.error)]));
    expect(Object.keys(skipped).sort()).toEqual(Object.keys(cases).sort());
    expect(skipped.undeclared).toMatch(/nope/);
    expect(skipped.badtiers).toMatch(/tiers/);
    expect(skipped.dupid).toMatch(/duplicate/);
    expect(skipped.distinct).toMatch(/counter/);
    expect(skipped.notarray).toMatch(/array/);
  });
});

describe('續玩層級的宣告（SDK-09）', () => {
  const serverWith = (name: string, resume: string) =>
    TOY_SERVER.replace("id: 'toy', rulesVersion", `id: '${name}', rulesVersion`)
      .replace("gameId: 'toy'", `gameId: '${name}'`)
      .replace('export default', `Object.assign(module, { resume: ${resume} });\nexport default`);

  it('[SDK-09b] 續玩層級使格式版本遞增為 5，之後的版本仍然拒絕格式 4 的套件', async () => {
    expect(SDK_VERSION).toBeGreaterThanOrEqual(5);
    const dir = tmp();
    writePackage({ dir, name: 'toy' });
    writePackage({ dir, name: 'four', manifest: { id: 'four', format: 4 } });
    const { log, lines } = recordingLogger();
    const games = await loadGames({ gamesDir: dir, production: true }, log);
    expect(games.map((g) => g.id)).toEqual(['toy']);
    expect(lines.find((l) => l.msg === 'game package skipped' && /four/.test(String(l.data?.dir)))?.data?.error).toMatch(/unsupported package format 4 /);
  });

  it('[SDK-09] 宣告暫存續玩或不支援的遊戲正常上架，宣告原樣保留；沒有宣告的視為不支援', async () => {
    const dir = tmp();
    writePackage({ dir, name: 'toy' });
    writePackage({ dir, name: 'saver', manifest: { id: 'saver' }, server: serverWith('saver', `'suspend'`) });
    writePackage({ dir, name: 'plain', manifest: { id: 'plain' }, server: serverWith('plain', `'none'`) });
    const games = await loadGames({ gamesDir: dir, production: true }, silentLogger);
    const registry = buildRegistry(games);
    expect(games.map((g) => g.id).sort()).toEqual(['plain', 'saver', 'toy']);
    expect(registry.current('saver')?.module.resume).toBe('suspend');
    expect(registry.current('plain')?.module.resume).toBe('none');
    expect(registry.current('toy')?.module.resume).toBeUndefined();
    expect(resumeLevelOf(registry.current('toy')!.module)).toBe('none');
  });

  it('[SDK-09a] 宣告補位續玩或未知層級的套件被跳過並記錄錯誤，其他遊戲照常上架', async () => {
    const dir = tmp();
    writePackage({ dir, name: 'toy' });
    const cases: Record<string, string> = {
      substitute: serverWith('substitute', `'substitute'`),
      unknown: serverWith('unknown', `'rewind'`),
      nonstring: serverWith('nonstring', `true`),
    };
    for (const [name, server] of Object.entries(cases)) writePackage({ dir, name, manifest: { id: name }, server });
    const { log, lines } = recordingLogger();
    const games = await loadGames({ gamesDir: dir, production: true }, log);
    expect(games.map((g) => g.id)).toEqual(['toy']);
    const skipped = Object.fromEntries(lines.filter((l) => l.msg === 'game package skipped').map((l) => [String(l.data?.dir).split(/[\\/]/).pop(), String(l.data?.error)]));
    expect(Object.keys(skipped).sort()).toEqual(['nonstring', 'substitute', 'unknown']);
    expect(skipped.substitute).toMatch(/substitute.*reserved/);
    expect(skipped.unknown).toMatch(/resume/);
    expect(skipped.nonstring).toMatch(/resume/);
  });
});

describe('SDK v6 模組與規則組載入檢核', () => {
  it('[SDK-14] 平台支援的格式版本是 6，格式 5 的套件被跳過', async () => {
    expect(SDK_VERSION).toBe(6);
    const dir = tmp();
    writePackage({ dir, name: 'toy' });
    writePackage({ dir, name: 'five', manifest: { id: 'five', format: 5 } });
    const { log, lines } = recordingLogger();
    const games = await loadGames({ gamesDir: dir, production: true }, log);
    expect(games.map((g) => g.id)).toEqual(['toy']);
    expect(lines.find((l) => l.msg === 'game package skipped' && /five/.test(String(l.data?.dir)))?.data?.error).toMatch(/unsupported package format 5 /);
  });

  it('[SDK-10][SDK-10a] 省略 legal 但提供 sampleCommand 的套件可載入；兩者皆無的套件被拒絕', async () => {
    const dir = tmp();
    writePackage({ dir, name: 'toy' });
    writePackage({
      dir,
      name: 'sampler',
      manifest: { id: 'sampler' },
      server: TOY_SERVER.replace("id: 'toy'", "id: 'sampler'")
        .replace("gameId: 'toy'", "gameId: 'sampler'")
        .replace('legal: () => [],', 'sampleCommand: () => null,'),
    });
    writePackage({
      dir,
      name: 'neither',
      manifest: { id: 'neither' },
      server: TOY_SERVER.replace("id: 'toy'", "id: 'neither'")
        .replace("gameId: 'toy'", "gameId: 'neither'")
        .replace('legal: () => [],', ''),
    });
    const { log, lines } = recordingLogger();
    const games = await loadGames({ gamesDir: dir, production: true }, log);
    expect(games.map((g) => g.id).sort()).toEqual(['sampler', 'toy']);
    expect(lines.find((l) => l.msg === 'game package skipped' && /neither/.test(String(l.data?.dir)))?.data?.error).toMatch(/legal or sampleCommand/);
  });

  it('[SDK-13][SDK-13a][SDK-13b] 保留合法的規則組擴充宣告，並拒絕無效的擴充欄位', async () => {
    const dir = tmp();
    writePackage({
      dir,
      name: 'good',
      manifest: { id: 'good' },
      server: TOY_SERVER.replace("id: 'toy'", "id: 'good'")
        .replace("gameId: 'toy'", "gameId: 'good'")
        .replace(
          "rankedEligible: false }",
          "rankedEligible: false, groupKey: 'catan.base', quickMatchEligible: false, botLevels: ['easy', 'normal'], defaultTiming: 'untimed', timeBankMs: 300000, graceMs: 120000 }",
        ),
    });
    const badRuleset = (name: string, patch: string) =>
      TOY_SERVER.replace("id: 'toy'", `id: '${name}'`)
        .replace("gameId: 'toy'", `gameId: '${name}'`)
        .replace('rankedEligible: false }', `rankedEligible: false, ${patch} }`);
    const badCases: Record<string, string> = {
      emptybot: badRuleset('emptybot', 'botLevels: []'),
      dupbot: badRuleset('dupbot', "botLevels: ['easy', 'easy']"),
      badgroup: badRuleset('badgroup', "groupKey: ''"),
      badbank: badRuleset('badbank', 'timeBankMs: 0'),
      badgrace: badRuleset('badgrace', 'graceMs: -5'),
    };
    for (const [name, server] of Object.entries(badCases)) writePackage({ dir, name, manifest: { id: name }, server });
    const { log, lines } = recordingLogger();
    const games = await loadGames({ gamesDir: dir, production: true }, log);
    expect(games.map((g) => g.id)).toEqual(['good']);
    const rs = games[0]!.entry.modules[0]!.module.rulesets[0]!;
    expect(rs).toMatchObject({
      groupKey: 'catan.base',
      quickMatchEligible: false,
      botLevels: ['easy', 'normal'],
      defaultTiming: 'untimed',
      timeBankMs: 300_000,
      graceMs: 120_000,
    });
    const skipped = Object.fromEntries(lines.filter((l) => l.msg === 'game package skipped').map((l) => [String(l.data?.dir).split(/[\\/]/).pop(), String(l.data?.error)]));
    expect(Object.keys(skipped).sort()).toEqual(Object.keys(badCases).sort());
  });

  it('[CHAT-02a] 檢查模組 quickPhrases 宣告（非空、無重複、長度 ≤ 32）', async () => {
    const dir = tmp();
    const withPhrases = (name: string, patch: string) =>
      TOY_SERVER.replace("id: 'toy'", `id: '${name}'`)
        .replace("gameId: 'toy'", `gameId: '${name}'`)
        .replace('rulesVersion: \'1\',', `rulesVersion: '1', ${patch},`);
    writePackage({ dir, name: 'okp', manifest: { id: 'okp' }, server: withPhrases('okp', "quickPhrases: ['trade', 'robber']") });
    const bad: Record<string, string> = {
      emptyp: withPhrases('emptyp', 'quickPhrases: []'),
      dupp: withPhrases('dupp', "quickPhrases: ['a', 'a']"),
      blankp: withPhrases('blankp', "quickPhrases: ['']"),
      longp: withPhrases('longp', `quickPhrases: ['${'x'.repeat(33)}']`),
    };
    for (const [name, server] of Object.entries(bad)) writePackage({ dir, name, manifest: { id: name }, server });
    const { log, lines } = recordingLogger();
    const games = await loadGames({ gamesDir: dir, production: true }, log);
    expect(games.map((g) => g.id)).toEqual(['okp']);
    expect(games[0]!.entry.modules[0]!.module.quickPhrases).toEqual(['trade', 'robber']);
    const skipped = Object.fromEntries(lines.filter((l) => l.msg === 'game package skipped').map((l) => [String(l.data?.dir).split(/[\\/]/).pop(), String(l.data?.error)]));
    expect(Object.keys(skipped).sort()).toEqual(Object.keys(bad).sort());
  });
});

describe('[PKG-06][RATE-03a][RATE-03b][RATE-03c] 多遊戲外殼：樣式不預載、賽季依遊戲隔離與公開設定透傳', () => {
  it('[PKG-06][RATE-03a][RATE-03b][RATE-03c][CHAT-02a] 只為可計分遊戲建賽季、/api/config 分別回報、/api/leaderboard 與換季端點隔離純休閒遊戲', async () => {
    const games = tmp();
    writePackage({
      dir: games,
      name: 'casualg',
      manifest: { id: 'casualg' },
      server: TOY_SERVER.replace("id: 'toy'", "id: 'casualg'")
        .replace("gameId: 'toy'", "gameId: 'casualg'")
        .replace("rankedEligible: false }", "rankedEligible: false, groupKey: 'casualg.base', quickMatchEligible: false, botLevels: ['easy'], defaultTiming: 'untimed' }"),
    });
    writePackage({
      dir: games,
      name: 'rankedg',
      manifest: { id: 'rankedg' },
      server: TOY_SERVER.replace("id: 'toy'", "id: 'rankedg'")
        .replace("gameId: 'toy'", "gameId: 'rankedg'")
        .replace("rulesVersion: '1',", "rulesVersion: '1', quickPhrases: ['trade'],")
        .replace("rankedEligible: false }", "rankedEligible: true, groupKey: 'rankedg.base', botLevels: ['easy', 'normal'], defaultTiming: 'standard', timeBankMs: 90000 }"),
    });
    const web = tmp();
    writeFileSync(join(web, 'index.html'), '<!doctype html><html><head><title>t</title></head><body></body></html>');

    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: 'sqlite::memory:', PUBLIC_ORIGIN: ORIGIN, BOT_WORKERS: '0', WEB_DIST: web, GAMES_DIR: games });
    const server = await createPlatformServer({ config, log: silentLogger, mailer: null });
    servers.push(server);
    const base = `http://127.0.0.1:${await server.listen(0, '127.0.0.1')}`;

    const html = await (await fetch(base + '/')).text();
    expect(html).not.toContain('<link rel="stylesheet"');

    // [RATE-03a] 全休閒遊戲 casualg 不會產生賽季列
    const seasonRows = await server.ctx.db.selectFrom('seasons').selectAll().execute();
    expect(seasonRows.map((s) => s.game_id)).toEqual(['rankedg']);

    // [RATE-03b] /api/config 依各遊戲回傳各自 season 與 ruleset 擴充欄位
    const cfg = (await (await fetch(`${base}/api/config`)).json()) as {
      games: Array<{
        id: string;
        season: { id: string; name: string } | null;
        quickPhrases?: string[];
        rulesets: Array<{ groupKey?: string; quickMatchEligible?: boolean; botLevels?: string[]; defaultTiming?: string; timeBankMs?: number }>;
      }>;
    };
    const cg = cfg.games.find((g) => g.id === 'casualg')!;
    const rg = cfg.games.find((g) => g.id === 'rankedg')!;
    expect(cg.season).toBeNull();
    expect(cg.rulesets[0]).toMatchObject({ groupKey: 'casualg.base', quickMatchEligible: false, botLevels: ['easy'], defaultTiming: 'untimed' });
    expect(rg.season).toEqual({ id: 'rankedg:s1', name: 'S1' });
    expect(rg.quickPhrases).toEqual(['trade']);
    expect(rg.rulesets[0]).toMatchObject({ groupKey: 'rankedg.base', botLevels: ['easy', 'normal'], defaultTiming: 'standard', timeBankMs: 90_000 });

    // [RATE-03c] 排行榜對純休閒遊戲回 404，省略 gameId 時跳過純休閒遊戲
    expect((await fetch(`${base}/api/leaderboard?gameId=casualg`)).status).toBe(404);
    expect((await fetch(`${base}/api/leaderboard`)).status).toBe(200);

    // [RATE-03c] 管理員對純休閒遊戲換季被拒絕
    const adminRes = await fetch(`${base}/api/session`, { method: 'POST', headers: { origin: ORIGIN } });
    const cookie = adminRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const adminUser = ((await adminRes.json()) as { user: { id: string } }).user;
    await server.ctx.db.updateTable('users').set({ role: 'admin' }).where('id', '=', adminUser.id).execute();
    const nextRes = await fetch(`${base}/api/admin/seasons/next`, {
      method: 'POST',
      headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ gameId: 'casualg' }),
    });
    expect(nextRes.status).toBe(400);
    expect((await nextRes.json()) as { error: string }).toMatchObject({ error: 'ranked-ruleset' });
  });
});

describe('多款範例牌桌遊戲並存整合（CARDKIT-12）', () => {
  const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

  it('[CARDKIT-12] 開發模式載入四款內建遊戲且 sample 維持於第 0 位，/api/config 回傳完整四款遊戲、規則組與賽季', async () => {
    const dev = await loadGames({ production: false }, silentLogger);
    expect(dev.map((g) => g.id)).toEqual(['sample', 'big-two', 'mini-bridge', 'mahjong']);
    for (const id of ['big-two', 'mini-bridge', 'mahjong']) {
      const g = dev.find((x) => x.id === id)!;
      expect(g.entry.modules.every((m) => m.module.resume === 'suspend')).toBe(true);
    }

    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: 'sqlite::memory:', PUBLIC_ORIGIN: ORIGIN, BOT_WORKERS: '0' });
    const server = await createPlatformServer({ config, log: silentLogger, mailer: null });
    servers.push(server);
    const base = `http://127.0.0.1:${await server.listen(0, '127.0.0.1')}`;

    const cfg = (await (await fetch(`${base}/api/config`)).json()) as {
      games: Array<{
        id: string;
        external: unknown;
        season: { id: string; name: string } | null;
        rulesets: Array<{ id: string }>;
      }>;
    };
    expect(cfg.games[0]?.id).toBe('sample');
    expect(cfg.games.map((g) => g.id)).toEqual(['sample', 'big-two', 'mini-bridge', 'mahjong']);
    const byId = Object.fromEntries(cfg.games.map((g) => [g.id, g]));
    expect(byId['sample']!.rulesets.map((r) => r.id)).toEqual(['sample/solo@1', 'sample/teams@1']);
    expect(byId['big-two']!.rulesets.map((r) => r.id)).toEqual(['big-two/classic@1']);
    expect(byId['mini-bridge']!.rulesets.map((r) => r.id)).toEqual(['mini-bridge/single@1']);
    expect(byId['mahjong']!.rulesets.map((r) => r.id)).toEqual(['mahjong/tw16@1', 'mahjong/jp13@1']);
    for (const id of ['sample', 'big-two', 'mini-bridge', 'mahjong']) {
      expect(byId[id]!.external).toBeNull();
      expect(byId[id]!.season).toEqual({ id: `${id}:s1`, name: 'S1' });
    }
  });

  it('[CARDKIT-12] 四款遊戲套件皆建置為格式版本 6、具獨立樣式資產且首頁不預載樣式表', async () => {
    const gamesDir = tmp();
    const expectedIds = ['big-two', 'mahjong', 'mini-bridge', 'sample'] as const;
    const expectedPrefixes: Record<(typeof expectedIds)[number], string> = {
      'big-two': '.b2-',
      mahjong: '.mj-',
      'mini-bridge': '.mb-',
      sample: '.sm-',
    };

    for (const id of expectedIds) {
      const bundleRoot = join(REPO_ROOT, 'games', id, 'bundle');
      const pkg = JSON.parse(readFileSync(join(bundleRoot, 'package.json'), 'utf8')) as { version: string };
      const manifest = await buildGamePackage({
        id,
        version: pkg.version,
        server: join(bundleRoot, 'src', 'server.ts'),
        client: join(bundleRoot, 'src', 'client.ts'),
        outDir: gamesDir,
      });
      expect(manifest.format).toBe(SDK_VERSION);
      expect(manifest.id).toBe(id);
      expect(manifest.client.styles.length).toBeGreaterThan(0);
    }

    const web = tmp();
    writeFileSync(join(web, 'index.html'), '<!doctype html><html><head><title>t</title></head><body></body></html>');
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: 'sqlite::memory:', PUBLIC_ORIGIN: ORIGIN, BOT_WORKERS: '0', WEB_DIST: web, GAMES_DIR: gamesDir });
    const server = await createPlatformServer({ config, log: silentLogger, mailer: null });
    servers.push(server);
    const base = `http://127.0.0.1:${await server.listen(0, '127.0.0.1')}`;

    const html = await (await fetch(`${base}/`)).text();
    // 首頁不預載任何遊戲樣式表（按遊戲掛載隔離）
    expect(html).not.toContain('<link rel="stylesheet"');
    const rawList = html.match(/<script type="application\/json" id="platform-games">(.*?)<\/script>/)?.[1];
    const assets = JSON.parse(rawList!) as Array<{ id: string; script: string; styles: string[] }>;
    expect(assets.map((a) => a.id)).toEqual([...expectedIds]);

    for (const asset of assets) {
      expect(asset.styles.length).toBeGreaterThan(0);
      const cssParts = await Promise.all(
        asset.styles.map(async (href) => {
          const res = await fetch(`${base}${href}`);
          expect(res.status, href).toBe(200);
          return res.text();
        }),
      );
      const css = cssParts.join('\n');
      const ownPrefix = expectedPrefixes[asset.id as (typeof expectedIds)[number]];
      expect(css).toContain(ownPrefix);
      for (const [otherId, otherPrefix] of Object.entries(expectedPrefixes)) {
        if (otherId !== asset.id) {
          expect(css, `${asset.id} CSS 不應包含 ${otherId} 前綴 ${otherPrefix}`).not.toContain(otherPrefix);
        }
      }
    }

    const cfg = (await (await fetch(`${base}/api/config`)).json()) as { games: Array<{ id: string }> };
    expect(cfg.games.map((g) => g.id)).toEqual([...expectedIds]);
  }, 60_000);
});
