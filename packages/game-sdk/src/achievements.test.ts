import { describe, expect, it } from 'vitest';
import { achievementProblems } from './achievements';
import type { AchievementDef, StatKeyDef } from './types';

const STATS: StatKeyDef[] = [
  { key: 'style', kind: 'category', labelKey: 'k.style' },
  { key: 'score', kind: 'number', labelKey: 'k.score' },
];

const good: AchievementDef = {
  id: 'winning-streak',
  nameKey: 'a.streak',
  descriptionKey: 'a.streak.desc',
  categories: ['versus', 'other'],
  counter: { kind: 'streak', when: { result: 'win' } },
  tiers: [2, 3, 5],
};
const check = (patch: Partial<AchievementDef> | Record<string, unknown>, stats: readonly StatKeyDef[] | undefined = STATS) => achievementProblems([{ ...good, ...patch } as AchievementDef], stats);

describe('成就宣告檢查（SDK-08a）', () => {
  it('[SDK-08a] 合法的宣告通過：四種計數器、兩種條件', () => {
    const defs: AchievementDef[] = [
      good,
      { ...good, id: 'sum', counter: { kind: 'sum', stat: 'score' }, tiers: [10] },
      { ...good, id: 'best', counter: { kind: 'best', stat: 'score' }, tiers: [1.5, 3] },
      { ...good, id: 'count', counter: { kind: 'count' }, categories: ['versus'] },
      { ...good, id: 'count-style', counter: { kind: 'count', when: { stat: 'style', equals: 'a' } } },
    ];
    expect(achievementProblems(defs, STATS)).toEqual([]);
    expect(achievementProblems(undefined, undefined)).toEqual([]);
    expect(achievementProblems([], undefined)).toEqual([]);
  });

  it('[SDK-08a] 識別字：重複、為空、含冒號、超過 64 字元（剛好 64 通過）', () => {
    expect(achievementProblems([good, good], STATS).join()).toMatch(/duplicate/);
    expect(check({ id: '' }).join()).toMatch(/id/);
    expect(check({ id: 'a:b' }).join()).toMatch(/id/);
    expect(check({ id: 'x'.repeat(65) }).join()).toMatch(/id/);
    expect(check({ id: 'x'.repeat(64) })).toEqual([]);
  });

  it('[SDK-08a] 名稱與說明的 key 不能為空', () => {
    expect(check({ nameKey: '' }).join()).toMatch(/nameKey/);
    expect(check({ descriptionKey: '' }).join()).toMatch(/descriptionKey/);
  });

  it('[SDK-08a] 分類：不能為空、不能重複、只能是 versus 或 other', () => {
    expect(check({ categories: [] }).join()).toMatch(/categories/);
    expect(check({ categories: ['versus', 'versus'] }).join()).toMatch(/categories/);
    expect(check({ categories: ['coop'] as never }).join()).toMatch(/categories/);
  });

  it('[SDK-08a] 門檻：至少一級、正數、嚴格由小到大、有限數字', () => {
    for (const tiers of [[], [0], [-1], [5, 3], [3, 3], [Number.NaN], [Number.POSITIVE_INFINITY]]) {
      expect(check({ tiers }).join(), JSON.stringify(tiers)).toMatch(/tiers/);
    }
  });

  it('[SDK-08a] 累計與單局最佳必須引用已宣告的數值統計鍵', () => {
    expect(check({ counter: { kind: 'sum', stat: 'nope' } }).join()).toMatch(/nope/);
    expect(check({ counter: { kind: 'sum', stat: 'style' } }).join()).toMatch(/style.*number/);
    expect(check({ counter: { kind: 'best', stat: 'nope' } }).join()).toMatch(/nope/);
    expect(achievementProblems([{ ...good, counter: { kind: 'sum', stat: 'score' } }], undefined).join()).toMatch(/score/);
  });

  it('[SDK-08a] 條件必須引用已宣告的類別統計鍵、勝負和只能是 win／loss／draw；連續型必須有條件', () => {
    expect(check({ counter: { kind: 'count', when: { stat: 'nope', equals: 'a' } } }).join()).toMatch(/nope/);
    expect(check({ counter: { kind: 'count', when: { stat: 'score', equals: 'a' } } }).join()).toMatch(/score.*category/);
    expect(check({ counter: { kind: 'count', when: { result: 'maybe' } } as never }).join()).toMatch(/when/);
    expect(check({ counter: { kind: 'streak' } as never }).join()).toMatch(/when/);
    expect(check({ counter: { kind: 'count', when: { stat: 'style', equals: 'x'.repeat(65) } } }).join()).toMatch(/equals/);
  });

  it('[SDK-08a] 遊戲不能宣告平台專屬的去重型，也不能宣告未知的計數器', () => {
    expect(check({ counter: { kind: 'distinct', of: 'game' } as never }).join()).toMatch(/counter/);
    expect(check({ counter: { kind: 'median' } as never }).join()).toMatch(/counter/);
    expect(check({ counter: undefined as never }).join()).toMatch(/counter/);
  });

  it('[SDK-08a] 不是陣列或元素不是物件：回報而不是丟錯', () => {
    expect(achievementProblems('x' as never, STATS).join()).toMatch(/array/);
    expect(achievementProblems([null as never], STATS).join()).toMatch(/object/);
  });
});
