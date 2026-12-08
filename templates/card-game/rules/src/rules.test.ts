import { verifyCardGameModule } from '@platform/card-game-kit/testing';
import { describe, it } from 'vitest';
import { cardGameModule } from './module';

describe('{{GAME_ID}} rules', () => {
  it('passes card-game-kit module invariants and redaction checks', () => {
    verifyCardGameModule(cardGameModule, {
      fuzzGames: 8,
      seed: 101,
      throwOnFailure: true,
    });
  });
});
