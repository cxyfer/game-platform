// 驗證遊戲套件的伺服器入口：規則引擎＋電腦策略
import type { GameServerEntry } from '@platform/game-sdk';
import { sampleBots } from '@sample/bots';
import { sample } from '@sample/rules';

const entry: GameServerEntry = {
  // 依規則版本由舊到新；之後改規則時把凍結的舊版本放在前面
  modules: [{ module: sample, bots: sampleBots }],
};

export default entry;
