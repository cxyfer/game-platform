import type { BotProvider, GameModule } from './types';

/**
 * 遊戲套件格式版本（ADR-0005、GAME_MODULE §9）。
 * 前端共用模組的大版本（React 19、ui-kit v1）綁在這裡：任何一個的介面改變就遞增，所有遊戲重新建置。
 * 2：座位快照由 `{ gender }` 改成 `{ attributes }`，遊戲以 `playerFields` 宣告玩家資料欄位（SDK-06b）。
 * 3：對局結果的統計鍵必須由 `statKeys` 宣告（SDK-07、SDK-07b）；未宣告的鍵在結算時被丟棄。
 * 4：`GameModule.achievements` 宣告遊戲成就（SDK-08、SDK-08b）。
 * 5：`GameModule.resume` 宣告續玩層級（SDK-09、SDK-09b）。
 * 6：支援非枚舉指令空間（`legal?`、`sampleCommand?`）、選答待決行動（`Pending.optional?`）、
 *    電腦事件紀錄與延遲重查（`BotInput.events?`、`BotDecision`）及 `RulesetDef` 擴充（SDK-10～SDK-14）。
 */
export const SDK_VERSION = 6;

/** 前端共用模組：一律由平台提供單一份，遊戲建置時不能自己打包 */
export const SHARED_MODULES = ['react', 'react-dom', 'react/jsx-runtime', '@platform/ui-kit'] as const;
export type SharedModuleId = (typeof SHARED_MODULES)[number];

/** 平台放共用模組的全域變數名稱（globalThis[SHARED_GLOBAL][模組名稱]） */
export const SHARED_GLOBAL = '__platformShared';

/* eslint-disable @typescript-eslint/no-explicit-any */
/** 伺服器入口的 default export：依規則版本由舊到新，最後一個是新對局用的版本 */
export interface GameServerEntry {
  modules: Array<{ module: GameModule<any, any, any, any>; bots: BotProvider<any, any> }>;
}
/* eslint-enable @typescript-eslint/no-explicit-any */
