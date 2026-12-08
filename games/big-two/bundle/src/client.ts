// 大老二套件前端入口：牌桌元件＋前端規則（legal 與重播）
import type { GameClientEntry } from '@platform/ui-kit';
import { bigTwoClient } from '@big-two/client';
import { bigTwo } from '@big-two/rules';

const entry: GameClientEntry = {
  client: bigTwoClient,
  rules: [bigTwo],
};

export default entry;
