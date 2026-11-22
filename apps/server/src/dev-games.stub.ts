// 正式建置用：不帶任何 workspace 遊戲，遊戲一律從 GAMES_DIR 載入（ADR-0005）
import type { DevGame } from './games';

export const DEV_GAMES: (() => Promise<DevGame[]>) | null = null;
