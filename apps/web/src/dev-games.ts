// 開發模式：直接引用 workspace 內的遊戲原始碼（ADR-0005 第 7 點）。
// 只在 import.meta.env.DEV 的分支裡動態載入，正式建置不會包含這個檔案與任何遊戲程式碼
import sample from '@sample/bundle/client';
import type { GameClientEntry } from '@platform/ui-kit';

export const DEV_GAMES: GameClientEntry[] = [sample];
