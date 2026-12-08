// 大老二套件伺服器入口：規則引擎＋三級電腦策略
import type { GameServerEntry } from '@platform/game-sdk';
import { bigTwoBots } from '@big-two/bots';
import { bigTwo } from '@big-two/rules';

const entry: GameServerEntry = {
  modules: [{ module: bigTwo, bots: bigTwoBots }],
};

export default entry;
