import type { PublicConfig } from '@platform/protocol';
import { describe, expect, it } from 'vitest';
import { gamesWithFields } from './playerFields';

const field = { key: 'gender', options: ['male', 'female'], labelKey: 'a.gender', hintKey: 'a.gender.hint' };
const game = (id: string, playerFields: PublicConfig['games'][number]['playerFields']): PublicConfig['games'][number] => ({ id, rulesVersion: '1', rulesets: [], playerFields, statKeys: [], season: null, external: null });

describe('玩家資料設定介面要列出哪些遊戲', () => {
  const games = [game('a', [field]), game('b', []), game('c', [{ ...field, key: 'color' }])];

  it('[ID-11] 沒有宣告欄位的遊戲不列出，所以沒有任何設定介面', () => {
    expect(gamesWithFields(games).map((g) => g.id)).toEqual(['a', 'c']);
    expect(gamesWithFields([game('b', [])])).toEqual([]);
    // 指定一款沒有欄位的遊戲（例如它的等待中房間）：什麼都不顯示
    expect(gamesWithFields(games, 'b')).toEqual([]);
  });

  it('[ID-11] 指定 gameId 時只留該遊戲（等待中的房間只顯示這款遊戲的欄位）', () => {
    expect(gamesWithFields(games, 'c').map((g) => g.id)).toEqual(['c']);
    expect(gamesWithFields(games, 'ghost')).toEqual([]);
  });
});
