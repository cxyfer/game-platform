import { miniBridgeClient } from '@mini-bridge/client';
import { miniBridge } from '@mini-bridge/rules';
import type { GameClientEntry } from '@platform/ui-kit';

const entry: GameClientEntry = {
  client: miniBridgeClient,
  rules: [miniBridge],
};

export default entry;
