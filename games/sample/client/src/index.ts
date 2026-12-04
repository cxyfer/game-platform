import type { GameClientModule } from '@platform/ui-kit';
import type { SampleCmd, SampleEvent, SampleView } from '@sample/rules';
import { SAMPLE_MESSAGES } from './messages';
import { RulesHelp } from './RulesHelp';
import { SampleTable } from './Table';
import './table.css';

/** 驗證遊戲的前端模組 */
export const sampleClient: GameClientModule<SampleView, SampleCmd, SampleEvent> = {
  id: 'sample',
  nameKey: 'sample.name',
  taglineKey: 'sample.tagline',
  Table: SampleTable,
  RulesHelp,
  messages: SAMPLE_MESSAGES,
  supportsAutopass: true,
  async preload() {},
  formatStat(key, value) {
    void key;
    return String(value);
  },
  summary(view, t) {
    return {
      title: t(`sample.ruleset.${view.ruleset}`),
      detail: `${t('sample.label.deck')} ${view.deckCount}・${t('sample.label.discard')} ${view.discard.length}`,
    };
  },
};

export { SAMPLE_MESSAGES } from './messages';
