import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { GameModule } from '@platform/game-sdk';
import { timerFraction, type GameClientModule } from '@platform/ui-kit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatGameStat, GAME_CLIENTS, GAME_RULES, hasGameStyles, legalCommands, loadGames, mountGameStyles, pickGame, preloadGame, rankedGames, registerGame, registerGameStyles, unmountGameStyles } from './games';
import { DEV_GAMES } from './dev-games';

const dummyRules = (id: string): GameModule<unknown, unknown, unknown, unknown> => ({
  id,
  rulesVersion: '1',
  rulesets: [],
  commandSchema: {} as GameModule<unknown, unknown, unknown, unknown>['commandSchema'],
  setup: () => ({}),
  pending: () => [],
  legal: () => [],
  apply: () => ({ ok: false, code: 'illegal', messageKey: 'test.err.illegal' }),
  view: () => ({}),
  redact: (e) => e,
  onTimeout: () => ({}),
  outcome: () => null,
  hiddenFacts: () => [],
});

const dummyClient = (id: string, overrides: Partial<GameClientModule> = {}): GameClientModule => ({
  id,
  nameKey: `${id}.name`,
  Table: () => null,
  RulesHelp: () => null,
  messages: { 'zh-TW': {}, en: {} },
  preload: async () => undefined,
  ...overrides,
});

const createdIds: string[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.unstubAllGlobals();
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
  for (const id of createdIds.splice(0)) {
    delete GAME_CLIENTS[id];
    delete GAME_RULES[id];
    registerGameStyles(id, []);
  }
});

describe('preloadGame', () => {
  it('對同一款遊戲只呼叫一次 preload，且不阻塞於失敗', async () => {
    const preload = vi.fn(async () => undefined);
    createdIds.push('alpha');
    registerGame({ client: dummyClient('alpha', { preload }), rules: [dummyRules('alpha')] });

    await preloadGame('alpha');
    await preloadGame('alpha');
    expect(preload).toHaveBeenCalledTimes(1);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    createdIds.push('broken');
    registerGame({
      client: dummyClient('broken', { preload: async () => Promise.reject(new Error('boom')) }),
      rules: [dummyRules('broken')],
    });
    await expect(preloadGame('broken')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();

    await expect(preloadGame('missing-game')).resolves.toBeUndefined();
  });
});

describe('多遊戲與零遊戲選擇輔助', () => {
  it('pickGame 處理 0 款、單款與多款遊戲查詢', () => {
    expect(pickGame([], 'alpha')).toBeUndefined();
    const games = [{ id: 'alpha' }, { id: 'beta' }];
    expect(pickGame(games, null)?.id).toBe('alpha');
    expect(pickGame(games, 'beta')?.id).toBe('beta');
    expect(pickGame(games, 'unknown')?.id).toBe('alpha');
  });

  it('formatGameStat 依偏好與已安裝遊戲格式化統計值，0 款時原樣回傳', () => {
    expect(formatGameStat([], 'faction', 'tide', 'zh-TW')).toBe('tide');

    createdIds.push('alpha', 'beta');
    registerGame({
      client: dummyClient('alpha', {
        formatStat: (k, v) => (k === 'faction' && v === 'alpha-f' ? 'Alpha Faction' : String(v)),
      }),
      rules: [dummyRules('alpha')],
    });
    registerGame({
      client: dummyClient('beta', {
        formatStat: (k, v) => (k === 'faction' && v === 'tide' ? '青潮會' : String(v)),
      }),
      rules: [dummyRules('beta')],
    });

    const games = [{ id: 'alpha' }, { id: 'beta' }];
    expect(formatGameStat(games, 'faction', 'tide', 'zh-TW')).toBe('青潮會');
    expect(formatGameStat(games, 'faction', 'alpha-f', 'en', ['beta'])).toBe('Alpha Faction');
    expect(formatGameStat(games, 'faction', 'unknown', 'zh-TW')).toBe('unknown');
  });

  it('[SDK-10] 省略 legal 的遊戲模組於前端安全退回空陣列，正常模組回傳合法指令', () => {
    const { legal: _omitted, ...withoutLegal } = dummyRules('katan');
    expect(legalCommands(withoutLegal, {}, 0)).toEqual([]);
    const withLegal: GameModule<unknown, unknown, unknown, unknown> = { ...withoutLegal, legal: () => [{ t: 'roll' }] };
    expect(legalCommands(withLegal, {}, 0)).toEqual([{ t: 'roll' }]);
    const broken: GameModule<unknown, unknown, unknown, unknown> = {
      ...withoutLegal,
      legal: () => {
        throw new Error('bad view');
      },
    };
    expect(legalCommands(broken, {}, 0)).toEqual([]);
  });

  it('[MATCH-43] 計時環比例依規則組時間銀行上限計算（預設 60_000）', () => {
    expect(timerFraction(0, 40_000, 150_000, 300_000)).toEqual({ inBank: true, shown: 150_000, frac: 0.5 });
    expect(timerFraction(0, 40_000, 30_000)).toEqual({ inBank: true, shown: 30_000, frac: 0.5 });
    expect(timerFraction(20_000, 40_000, 300_000, 300_000)).toEqual({ inBank: false, shown: 20_000, frac: 0.5 });
  });

  it('[PKG-06] loadGames 不預先注入樣式表，僅於 mountGameStyles 掛載並於 unmountGameStyles 卸載', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'web-pkg06-'));
    tempDirs.push(dir);
    const makeMod = (id: string) => {
      const f = join(dir, `${id}.mjs`);
      writeFileSync(
        f,
        `export default {
          client: { id: '${id}', nameKey: '${id}.name', Table: () => null, RulesHelp: () => null, messages: { 'zh-TW': { '${id}.name': '${id}' }, en: { '${id}.name': '${id}' } }, preload: async () => undefined },
          rules: [{ id: '${id}', rulesVersion: '1', rulesets: [], commandSchema: {}, setup: () => ({}), pending: () => [], apply: () => ({ ok: true, state: {}, events: [] }), view: () => ({}), redact: (e) => e, onTimeout: () => ({}), outcome: () => null, hiddenFacts: () => [] }]
        };`,
      );
      return pathToFileURL(f).href;
    };
    const assets = [
      { id: 'ga', version: '1.0.0', script: makeMod('ga'), styles: ['/games/ga/a.css'] },
      { id: 'gb', version: '1.0.0', script: makeMod('gb'), styles: ['/games/gb/b.css'] },
    ];
    createdIds.push('ga', 'gb');

    const headLinks: Array<{ rel: string; href: string; dataset: Record<string, string>; remove: () => void }> = [];
    const fakeDocument = {
      getElementById: (id: string) => (id === 'platform-games' ? { textContent: JSON.stringify(assets) } : null),
      createElement: () => {
        const listeners: Record<string, Array<() => void>> = {};
        const el = {
          rel: '',
          href: '',
          dataset: {} as Record<string, string>,
          sheet: null as unknown,
          addEventListener: (ev: string, fn: () => void) => {
            (listeners[ev] ??= []).push(fn);
          },
          remove: () => {
            const idx = headLinks.indexOf(el);
            if (idx >= 0) headLinks.splice(idx, 1);
          },
          _emitLoad: () => {
            el.sheet = {};
            for (const fn of listeners.load ?? []) fn();
          },
        };
        return el;
      },
      querySelector: (sel: string) => {
        const gid = sel.match(/data-game-style="([^"]+)"/)?.[1];
        const href = sel.match(/href="([^"]+)"/)?.[1];
        return headLinks.find((l) => (!gid || l.dataset.gameStyle === gid) && (!href || l.href === href)) ?? null;
      },
      querySelectorAll: (sel: string) => {
        const gid = sel.match(/data-game-style="([^"]+)"/)?.[1];
        return headLinks.filter((l) => !gid || l.dataset.gameStyle === gid);
      },
      head: {
        append: (el: (typeof headLinks)[number] & { _emitLoad?: () => void }) => {
          headLinks.push(el);
          el._emitLoad?.();
        },
      },
    };
    vi.stubGlobal('CSS', { escape: (s: string) => s });
    vi.stubGlobal('document', fakeDocument);

    await loadGames();
    expect(headLinks).toEqual([]);
    expect(hasGameStyles('ga')).toBe(true);
    expect(hasGameStyles('gb')).toBe(true);

    await mountGameStyles('ga');
    expect(headLinks.map((l) => [l.dataset.gameStyle, l.href])).toEqual([['ga', '/games/ga/a.css']]);

    unmountGameStyles('ga');
    expect(headLinks).toEqual([]);

    // 已存在但尚未載入完成的 <link> 須等待 load 事件後才 resolve
    let triggerExistingLoad!: () => void;
    const pendingLink = {
      rel: 'stylesheet',
      href: '/games/gb/b.css',
      dataset: { gameStyle: 'gb' } as Record<string, string>,
      sheet: null as unknown,
      addEventListener: (ev: string, fn: () => void) => {
        if (ev === 'load') triggerExistingLoad = fn;
      },
      remove: () => {
        const idx = headLinks.indexOf(pendingLink);
        if (idx >= 0) headLinks.splice(idx, 1);
      },
    };
    headLinks.push(pendingLink);
    let resolved = false;
    const p = mountGameStyles('gb').then(() => {
      resolved = true;
    });
    await Promise.resolve();
    expect(resolved).toBe(false);
    pendingLink.sheet = {};
    triggerExistingLoad();
    await p;
    expect(resolved).toBe(true);
    expect(pendingLink.dataset.loaded).toBe('1');
  });

  it('[RATE-03c] rankedGames 只保留至少有一個可計分規則組的遊戲', () => {
    expect(
      rankedGames([
        { id: 'casual', rulesets: [{ rankedEligible: false }] },
        { id: 'mixed', rulesets: [{ rankedEligible: false }, { rankedEligible: true }] },
      ]).map((g) => g.id),
    ).toEqual(['mixed']);
  });

  it('[CARDKIT-12] 前端 DEV_GAMES 同時註冊四款範例遊戲且 sample 位於第 0 位，雙語鍵完整且樣式按遊戲隔離掛載與卸載', async () => {
    expect(DEV_GAMES.map((g) => g.client.id)).toEqual(['sample', 'big-two', 'mini-bridge', 'mahjong']);

    for (const entry of DEV_GAMES) {
      const { client } = entry;
      expect(typeof client.Table).toBe('function');
      expect(typeof client.RulesHelp).toBe('function');
      const zhKeys = Object.keys(client.messages['zh-TW']).sort();
      const enKeys = Object.keys(client.messages.en).sort();
      expect(zhKeys.length).toBeGreaterThan(0);
      expect(enKeys).toEqual(zhKeys);
      expect(zhKeys.every((k) => k.startsWith(`${client.id}.`))).toBe(true);
    }

    const headLinks: Array<{ rel: string; href: string; dataset: Record<string, string>; remove: () => void }> = [];
    const fakeDocument = {
      createElement: () => {
        const listeners: Record<string, Array<() => void>> = {};
        const el = {
          rel: '',
          href: '',
          dataset: {} as Record<string, string>,
          sheet: null as unknown,
          addEventListener: (ev: string, fn: () => void) => {
            (listeners[ev] ??= []).push(fn);
          },
          remove: () => {
            const idx = headLinks.indexOf(el);
            if (idx >= 0) headLinks.splice(idx, 1);
          },
          _emitLoad: () => {
            el.sheet = {};
            for (const fn of listeners.load ?? []) fn();
          },
        };
        return el;
      },
      querySelector: (sel: string) => {
        const gid = sel.match(/data-game-style="([^"]+)"/)?.[1];
        const href = sel.match(/href="([^"]+)"/)?.[1];
        return headLinks.find((l) => (!gid || l.dataset.gameStyle === gid) && (!href || l.href === href)) ?? null;
      },
      querySelectorAll: (sel: string) => {
        const gid = sel.match(/data-game-style="([^"]+)"/)?.[1];
        return headLinks.filter((l) => !gid || l.dataset.gameStyle === gid);
      },
      head: {
        append: (el: (typeof headLinks)[number] & { _emitLoad?: () => void }) => {
          headLinks.push(el);
          el._emitLoad?.();
        },
      },
    };
    vi.stubGlobal('CSS', { escape: (s: string) => s });
    vi.stubGlobal('document', fakeDocument);

    const gameIds = ['sample', 'big-two', 'mini-bridge', 'mahjong'] as const;
    for (const id of gameIds) {
      createdIds.push(id);
      registerGameStyles(id, [`/games/${id}/client.css`]);
    }
    expect(headLinks).toEqual([]);

    for (const id of gameIds) {
      await mountGameStyles(id);
      expect(headLinks.map((l) => [l.dataset.gameStyle, l.href])).toEqual([[id, `/games/${id}/client.css`]]);
      unmountGameStyles(id);
      expect(headLinks).toEqual([]);
    }
  });
});
