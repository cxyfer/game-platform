import type { MahjongCmd, MahjongEvent, MahjongView } from '@mahjong/rules';
import '@platform/card-game-kit/ui.css';
import type { GameClientModule } from '@platform/ui-kit';
import { MAHJONG_MESSAGES } from './messages';
import { ResultsSummary } from './ResultsSummary';
import { RulesHelp } from './RulesHelp';
import { MahjongTable } from './Table';
import './table.css';

/** 麻將前端模組（同時支援台灣 16 張與日本 13 張立直規則組） */
export const mahjongClient: GameClientModule<MahjongView, MahjongCmd, MahjongEvent> = {
  id: 'mahjong',
  nameKey: 'mahjong.name',
  taglineKey: 'mahjong.tagline',
  Table: MahjongTable,
  RulesHelp,
  ResultsSummary,
  messages: MAHJONG_MESSAGES,
  supportsAutopass: true,
  async preload() {},
  formatStat(_key, value) {
    return String(value);
  },
  summary(view, t) {
    return {
      title: t(`mahjong.ruleset.${view.ruleset}`),
      detail: `${t('mahjong.label.wall')} ${view.liveWallCount}・${t('mahjong.label.kongs')} ${view.totalKongs}/4`,
    };
  },
};

export { MAHJONG_MESSAGES } from './messages';
