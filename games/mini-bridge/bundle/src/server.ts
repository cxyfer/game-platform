import { miniBridgeBots } from '@mini-bridge/bots';
import { miniBridge } from '@mini-bridge/rules';
import type { GameServerEntry } from '@platform/game-sdk';

const entry: GameServerEntry = {
  modules: [{ module: miniBridge, bots: miniBridgeBots }],
};

export default entry;
