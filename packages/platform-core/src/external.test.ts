import { describe, expect, it } from 'vitest';
import { catalogOf } from './achievements';
import { loadExternalGames, type LoadExternalOptions } from './external';
import { profileOf } from './records';
import { GameRegistry } from './registry';
import { guest, makeReport, settleNow, testRegistry, world } from './testkit';
import type { Logger } from './util';

const SECRET = 's'.repeat(32);

const descriptor = (over: Record<string, unknown> = {}) => ({
  protocol: 1,
  id: 'arena',
  rulesVersion: '1',
  startUrl: 'https://arena.example/platform/start',
  playUrl: 'https://arena.example/play',
  secretEnv: 'EXT_SECRET_ARENA',
  rulesets: [{ id: 'arena/ffa@1', family: 'arena/ffa', nameKey: 'arena.ffa', seats: { min: 2, max: 8 } }],
  statKeys: [{ key: 'kills', kind: 'number', labelKey: 'arena.kills' }],
  achievements: [{ id: 'slayer', nameKey: 'arena.ach.slayer', descriptionKey: 'arena.ach.slayer.desc', categories: ['versus', 'other'], counter: { kind: 'sum', stat: 'kills' }, tiers: [10, 100] }],
  messages: {
    'zh-TW': { 'arena.ffa': '混戰', 'arena.kills': '擊倒', 'arena.ach.slayer': '殺手', 'arena.ach.slayer.desc': '累計擊倒' },
    en: { 'arena.ffa': 'Free for all', 'arena.kills': 'Kills', 'arena.ach.slayer': 'Slayer', 'arena.ach.slayer.desc': 'Total kills' },
  },
  ...over,
});

function recording() {
  const lines: Array<{ level: string; msg: string; data?: Record<string, unknown> }> = [];
  const log: Logger = {
    info: (msg, data) => lines.push({ level: 'info', msg, data }),
    warn: (msg, data) => lines.push({ level: 'warn', msg, data }),
    error: (msg, data) => lines.push({ level: 'error', msg, data }),
  };
  return { log, lines };
}

const load = (raw: unknown, over: Partial<LoadExternalOptions> = {}) => {
  const { log, lines } = recording();
  const games = loadExternalGames(raw, { env: { EXT_SECRET_ARENA: SECRET }, reservedIds: new Set(['sample']), allowLocalhostHttp: false, log, ...over });
  return { games, lines, errors: lines.filter((l) => l.level === 'error') };
};

describe('外接遊戲的描述資料（EXT-01）', () => {
  it('[EXT-01] 合法的描述資料被載入，密鑰取自環境變數、不在描述資料裡', () => {
    const { games, errors } = load([descriptor()]);
    expect(errors).toEqual([]);
    expect(games).toHaveLength(1);
    expect(games[0]!.secret).toBe(SECRET);
    expect(games[0]!.descriptor.id).toBe('arena');
    expect(JSON.stringify(games[0]!.descriptor)).not.toContain(SECRET);
  });

  it('[EXT-01][EXT-02] 註冊成外接條目：規則組、統計鍵與成就都從註冊表取得，規則組不是積分資格', () => {
    const registry = new GameRegistry();
    for (const g of load([descriptor()]).games) registry.registerExternal(g);
    const g = registry.current('arena')!;
    expect(g.external?.descriptor.playUrl).toBe('https://arena.example/play');
    expect(g.module.rulesets.map((r) => [r.id, r.seats, r.rankedEligible])).toEqual([['arena/ffa@1', { min: 2, max: 8 }, false]]);
    expect(g.module.statKeys).toEqual([{ key: 'kills', kind: 'number', labelKey: 'arena.kills' }]);
    expect(registry.ruleset('arena', 'arena/ffa@1')?.family).toBe('arena/ffa');
    expect(catalogOf(registry).map((e) => e.id)).toContain('arena:slayer');
    // 外接遊戲沒有規則：呼叫規則函式是 bug，立刻暴露
    expect(() => g.module.setup('arena/ffa@1', {}, 2, new Uint8Array(32))).toThrow(/external/);
  });
});

describe('描述資料不合法的外接遊戲被跳過（EXT-01a）', () => {
  const cases: Array<[string, unknown, RegExp]> = [
    ['id 與託管遊戲重複', descriptor({ id: 'sample' }), /reserved|already/],
    ['id 與平台路徑撞名', descriptor({ id: 'api' }), /reserved|platform/],
    ['缺少密鑰', descriptor({ secretEnv: 'EXT_MISSING' }), /secret/],
    ['密鑰太短', descriptor({ secretEnv: 'EXT_SHORT' }), /secret/],
    ['開局通知網址不是 https', descriptor({ startUrl: 'http://arena.example/start' }), /https/],
    ['玩家頁面網址不是 https', descriptor({ playUrl: 'http://arena.example/play' }), /https/],
    ['規則組 id 重複', descriptor({ rulesets: [descriptor().rulesets[0], descriptor().rulesets[0]] }), /duplicate/],
    ['統計鍵重複', descriptor({ statKeys: [descriptor().statKeys[0], descriptor().statKeys[0]] }), /duplicate/],
    ['成就引用未宣告的統計鍵', descriptor({ achievements: [{ ...descriptor().achievements[0], counter: { kind: 'sum', stat: 'nope' } }] }), /nope/],
    ['缺少英文字串', descriptor({ messages: { 'zh-TW': descriptor().messages['zh-TW'], en: { 'arena.ffa': 'x' } } }), /en.*arena\.kills|missing/],
    ['缺少繁中字串', descriptor({ messages: { 'zh-TW': {}, en: descriptor().messages.en } }), /zh-TW|missing/],
    ['字串 key 沒有遊戲 id 前綴（會蓋掉平台字串）', descriptor({ messages: { 'zh-TW': { ...descriptor().messages['zh-TW'], 'common.ok': '好' }, en: { ...descriptor().messages.en, 'common.ok': 'ok' } } }), /prefix|arena\./],
    ['協定版本不支援', descriptor({ protocol: 2 }), /protocol/],
    ['形狀不符', { id: 'x' }, /./],
  ];

  it.each(cases)('[EXT-01a] %s', (_name, bad, pattern) => {
    const good = descriptor({ id: 'good', rulesets: [{ id: 'good/a@1', family: 'good/a', nameKey: 'good.a', seats: { min: 1, max: 2 } }], statKeys: [], achievements: [], messages: { 'zh-TW': { 'good.a': 'A' }, en: { 'good.a': 'A' } } });
    const { games, errors } = load([bad, good], { env: { EXT_SECRET_ARENA: SECRET, EXT_SHORT: 'short' } });
    expect(games.map((g) => g.descriptor.id)).toEqual(['good']);
    expect(errors).toHaveLength(1);
    expect(JSON.stringify(errors[0])).toMatch(pattern);
  });

  it('[EXT-01a] 同一個 id 出現兩次：第二款被跳過；描述資料檔不是陣列：全部跳過並記錄錯誤', () => {
    const { games, errors } = load([descriptor(), descriptor()]);
    expect(games).toHaveLength(1);
    expect(errors).toHaveLength(1);
    expect(load({ games: [] }).errors).toHaveLength(1);
    expect(load('x').games).toEqual([]);
  });

  it('[EXT-12] 描述資料宣告不支援的協定版本時，該遊戲被跳過', () => {
    const { games, errors } = load([descriptor({ protocol: 2 })]);
    expect(games).toEqual([]);
    expect(JSON.stringify(errors)).toMatch(/protocol/);
  });

  it('[EXT-01a] 開發環境允許 http://localhost，正式環境不允許', () => {
    const local = descriptor({ startUrl: 'http://localhost:9000/start', playUrl: 'http://127.0.0.1:9000/play' });
    expect(load([local], { allowLocalhostHttp: true }).games).toHaveLength(1);
    expect(load([local], { allowLocalhostHttp: false }).games).toHaveLength(0);
    expect(load([descriptor({ startUrl: 'http://evil.example/start' })], { allowLocalhostHttp: true }).games).toHaveLength(0);
  });

  it('[EXT-01a] 描述資料錯誤的訊息不含密鑰', () => {
    const { errors } = load([descriptor({ playUrl: 'http://arena.example/play' })]);
    expect(JSON.stringify(errors)).not.toContain(SECRET);
  });
});

describe('外接遊戲與託管遊戲共用統計與成就（EXT-02）', () => {
  it('[EXT-02] 外接遊戲的報告依它的統計宣告驗證，成就照常計算並出現在個人頁', async () => {
    const w = await world();
    for (const g of load([descriptor()]).games) w.registry.registerExternal(g);
    const [a, b] = [(await guest(w)).id, (await guest(w)).id];
    await settleNow(w, makeReport({ matchId: 'x1', gameId: 'arena', users: [a, b], stats: [{ kills: 12 }, { kills: 3 }] }));
    const p = (await profileOf(w.db, w.registry, a))!;
    const slayer = p.achievements.find((x) => x.id === 'arena:slayer')!;
    expect(slayer).toMatchObject({ scope: 'game', gameId: 'arena', progress: 12, tiers: [{ threshold: 10, matchId: 'x1' }, { threshold: 100, unlockedAt: null }] });
    expect(slayer.tiers[0]!.unlockedAt).not.toBeNull();
    // 未宣告的統計鍵照樣被拒絕
    await expect(settleNow(w, makeReport({ matchId: 'x2', gameId: 'arena', users: [a, b], stats: [{ kills: 1, extra: 1 }, { kills: 3 }] }))).rejects.toThrow(/undeclared-stat/);
  });

  it('[EXT-02] 外接遊戲不影響託管遊戲：測試註冊表仍只有 sample 時兩者並列', () => {
    const registry = testRegistry();
    for (const g of load([descriptor()]).games) registry.registerExternal(g);
    expect(registry.list().map((m) => m.id).sort()).toEqual(['arena', 'sample']);
    expect(registry.current('sample')?.external).toBeUndefined();
  });
});
