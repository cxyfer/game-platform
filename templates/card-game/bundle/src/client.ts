import type { GameClientEntry } from '@platform/ui-kit';
import { cardGameClient } from '{{GAME_PKG}}/client';
import { cardGameModule } from '{{GAME_PKG}}/rules';

const entry: GameClientEntry = {
  client: cardGameClient,
  rules: [cardGameModule],
};

export default entry;
