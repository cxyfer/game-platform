// 遊戲套件的 manifest.json 格式（GAME_MODULE §9）；和 package.ts 分開，前端只用常數時不必帶進 zod
import { z } from 'zod';

/** 套件內的檔名：只能是單一檔名，不能帶路徑，避免 manifest 指到套件目錄以外 */
const fileName = z.string().regex(/^[\w.-]+$/).refine((s) => s !== '.' && s !== '..');

export const gameManifest = z.object({
  format: z.number().int(),
  /** 與 GameModule.id 相同，也是套件目錄名稱與網址的一段 */
  id: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/),
  version: z.string().min(1).max(32),
  /** server/ 底下的入口檔名 */
  server: fileName,
  /** client/ 底下的入口與樣式檔名 */
  client: z.object({ script: fileName, styles: z.array(fileName) }),
  /** 不給玩家使用的暱稱（例如遊戲名稱）；平台另有自己的保留字 */
  reservedNames: z.array(z.string().min(1).max(32)).default([]),
});
export type GameManifest = z.infer<typeof gameManifest>;
