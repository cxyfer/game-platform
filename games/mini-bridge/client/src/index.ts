import type { MiniBridgeCmd, MiniBridgeEvent, MiniBridgeView } from '@mini-bridge/rules';
import '@platform/card-game-kit/ui.css';
import type { GameClientModule } from '@platform/ui-kit';
import { formatContractLabel } from './format';
import { MINI_BRIDGE_MESSAGES } from './messages';
import { ResultsSummary } from './ResultsSummary';
import { RulesHelp } from './RulesHelp';
import { MiniBridgeTable } from './Table';
import './table.css';

export const miniBridgeClient: GameClientModule<MiniBridgeView, MiniBridgeCmd, MiniBridgeEvent> = {
  id: 'mini-bridge',
  nameKey: 'mini-bridge.name',
  taglineKey: 'mini-bridge.tagline',
  Table: MiniBridgeTable,
  RulesHelp,
  ResultsSummary,
  messages: MINI_BRIDGE_MESSAGES,
  supportsAutopass: false,
  async preload() {},
  formatStat(_key, value) {
    return String(value);
  },
  summary(view, t) {
    const contractText = view.contract
      ? formatContractLabel(view.contract.trump, view.contract.targetTricks)
      : t('mini-bridge.label.contractPending');
    return {
      title: t('mini-bridge.ruleset.single'),
      detail: `${contractText} · NS ${view.tricksWon.ns} / EW ${view.tricksWon.ew}`,
    };
  },
};

export { MINI_BRIDGE_MESSAGES } from './messages';
export { ResultsSummary } from './ResultsSummary';
export { RulesHelp } from './RulesHelp';
export { MiniBridgeTable } from './Table';
