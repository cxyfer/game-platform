// 開發與測試：直接引用 workspace 內的遊戲原始碼（ADR-0005 第 7 點）。
// 正式建置（build.mjs）會把這個檔案換成 dev-games.stub.ts，所以伺服器的建置產物不含任何遊戲。
import type { DevGame } from './games';

export const DEV_GAMES: (() => Promise<DevGame[]>) | null = async () => {
  const [{ meta }, server] = await Promise.all([import('@sample/bundle/meta'), import('@sample/bundle/server')]);
  return [{ id: meta.id, entry: server.default, reservedNames: meta.reservedNames }];
};
