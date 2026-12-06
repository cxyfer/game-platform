import type { GameServerEntry } from '@platform/game-sdk';
import { cardGameBots } from '{{GAME_PKG}}/bots';
import { cardGameModule } from '{{GAME_PKG}}/rules';

const entry: GameServerEntry = {
  modules: [{ module: cardGameModule, bots: cardGameBots }],
};

export default entry;
