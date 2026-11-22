/** 驗證遊戲套件的基本資料；建置時寫進 manifest.json，開發模式由平台直接讀取 */
export const meta = {
  id: 'sample',
  /** 遊戲名稱不給玩家當暱稱 */
  reservedNames: ['sample', '範例牌局'],
};
