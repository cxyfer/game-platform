import type { PublicConfig } from '@platform/protocol';

/**
 * 設定介面要列出的遊戲（ID-11）：只留有宣告欄位的遊戲；`gameId` 有給時只留該遊戲。
 * 沒有宣告欄位的遊戲不出現，所以不顯示任何設定。
 */
export function gamesWithFields(games: PublicConfig['games'], gameId?: string): PublicConfig['games'] {
  return games.filter((g) => g.playerFields.length > 0 && (!gameId || g.id === gameId));
}
