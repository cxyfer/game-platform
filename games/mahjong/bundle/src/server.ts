import { mahjongBots } from '@mahjong/bots';
import { mahjong } from '@mahjong/rules';
import type { GameServerEntry } from '@platform/game-sdk';

const entry: GameServerEntry = {
  modules: [{ module: mahjong, bots: mahjongBots }],
};

export default entry;
