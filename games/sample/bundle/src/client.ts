// 驗證遊戲套件的前端入口：牌桌畫面＋前端用的規則（legal 與重播）
import type { GameClientEntry } from '@platform/ui-kit';
import { sampleClient } from '@sample/client';
import { sample } from '@sample/rules';

const entry: GameClientEntry = {
  client: sampleClient,
  rules: [sample],
};

export default entry;
