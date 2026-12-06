import { verifyCardGameModule } from '@platform/card-game-kit/testing';
import { cardGameModule } from '{{GAME_PKG}}/rules';
import { describe, it } from 'vitest';
import { cardGameBots } from './index';

describe('{{GAME_ID}} bots', () => {
  it('completes full bot games across easy, normal, and hard', () => {
    verifyCardGameModule(cardGameModule, {
      bots: cardGameBots,
      fuzzGames: 4,
      botGamesPerLevel: 2,
      seed: 202,
      throwOnFailure: true,
    });
  });
});
