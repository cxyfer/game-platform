import '@platform/card-game-kit/ui.css';
import type { GameClientModule, OptionFieldDef } from '@platform/ui-kit';
import type { BigTwoCmd, BigTwoEvent, BigTwoView } from '@big-two/rules';
import { BIG_TWO_MESSAGES } from './messages';
import { ResultsSummary } from './ResultsSummary';
import { RulesHelp } from './RulesHelp';
import { BigTwoTable } from './Table';
import './table.css';

export const BIG_TWO_OPTION_FIELDS: readonly OptionFieldDef[] = [
  {
    key: 'suitOrder',
    labelKey: 'big-two.opt.suitOrder',
    type: 'select',
    default: 'taiwan',
    options: [
      { value: 'taiwan', labelKey: 'big-two.opt.suitOrder.taiwan' },
      { value: 'hk', labelKey: 'big-two.opt.suitOrder.hk' },
    ],
  },
  {
    key: 'mustStartClubThree',
    labelKey: 'big-two.opt.mustStartClubThree',
    type: 'boolean',
    default: true,
  },
];

export const bigTwoClient: GameClientModule<BigTwoView, BigTwoCmd, BigTwoEvent> = {
  id: 'big-two',
  nameKey: 'big-two.name',
  taglineKey: 'big-two.tagline',
  Table: BigTwoTable,
  RulesHelp,
  ResultsSummary,
  messages: BIG_TWO_MESSAGES,
  optionFields: BIG_TWO_OPTION_FIELDS,
  async preload() {},
  formatStat(key, value) {
    if (key === 'score' && typeof value === 'number') {
      return value > 0 ? `+${value}` : String(value);
    }
    return String(value);
  },
  summary(view, t) {
    const suitLabel = t(`big-two.opt.suitOrder.${view.options.suitOrder}`);
    const detail = view.currentCombo
      ? `${suitLabel}・${t(`big-two.combo.${view.currentCombo.kind}`)}`
      : `${suitLabel}・${t('big-two.label.freeLead')}`;
    return {
      title: t('big-two.ruleset.classic'),
      detail,
    };
  },
};

export { BIG_TWO_MESSAGES } from './messages';
export { ResultsSummary } from './ResultsSummary';
export { RulesHelp } from './RulesHelp';
export { BigTwoTable } from './Table';
