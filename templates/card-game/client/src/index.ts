import '@platform/card-game-kit/ui.css';
import type { GameClientModule } from '@platform/ui-kit';
import type { CardGameCmd, CardGameEvent, CardGameView } from '{{GAME_PKG}}/rules';
import { CARD_GAME_MESSAGES } from './messages';
import { RulesHelp } from './RulesHelp';
import { CardGameTable } from './Table';
import './table.css';

export const cardGameClient: GameClientModule<CardGameView, CardGameCmd, CardGameEvent> = {
  id: '{{GAME_ID}}',
  nameKey: '{{GAME_ID}}.name',
  taglineKey: '{{GAME_ID}}.tagline',
  Table: CardGameTable,
  RulesHelp,
  messages: CARD_GAME_MESSAGES,
  async preload() {},
  formatStat(_key, value) {
    return String(value);
  },
  summary(view, t) {
    return {
      title: `${t('{{GAME_ID}}.label.round')} ${view.round}`,
      detail: `${t('{{GAME_ID}}.label.deck')} ${view.zones.deckCount} · ${t('{{GAME_ID}}.label.discard')} ${view.zones.discard.length}`,
    };
  },
};

export { CARD_GAME_MESSAGES } from './messages';
