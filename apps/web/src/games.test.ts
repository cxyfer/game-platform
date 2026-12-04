import type { GameModule } from '@platform/game-sdk';
import { timerFraction, type GameClientModule } from '@platform/ui-kit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatGameStat, GAME_CLIENTS, GAME_RULES, legalCommands, pickGame, preloadGame, registerGame } from './games';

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

afterEach(() => {
  for (const id of createdIds.splice(0)) {
    delete GAME_CLIENTS[id];
    delete GAME_RULES[id];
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
});
