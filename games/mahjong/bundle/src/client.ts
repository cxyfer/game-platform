import { mahjongClient } from '@mahjong/client';
import { mahjong } from '@mahjong/rules';
import type { GameClientEntry } from '@platform/ui-kit';

const entry: GameClientEntry = {
  client: mahjongClient,
  rules: [mahjong],
};

export default entry;
