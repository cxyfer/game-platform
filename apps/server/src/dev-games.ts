// 開發與測試：直接引用 workspace 內的遊戲原始碼（ADR-0005 第 7 點）。
// 正式建置（build.mjs）會把這個檔案換成 dev-games.stub.ts，所以伺服器的建置產物不含任何遊戲。
import type { DevGame } from './games';

// 維持 @sample/bundle 位於第 0 位，以相容既有測試對 cfg.games[0] 的預設假設
export const DEV_GAMES: (() => Promise<DevGame[]>) | null = async () => {
  const [
    sampleMeta,
    sampleServer,
    bigTwoMeta,
    bigTwoServer,
    miniBridgeMeta,
    miniBridgeServer,
    mahjongMeta,
    mahjongServer,
  ] = await Promise.all([
    import('@sample/bundle/meta'),
    import('@sample/bundle/server'),
    import('@big-two/bundle/meta'),
    import('@big-two/bundle/server'),
    import('@mini-bridge/bundle/meta'),
    import('@mini-bridge/bundle/server'),
    import('@mahjong/bundle/meta'),
    import('@mahjong/bundle/server'),
  ]);
  return [
    { id: sampleMeta.meta.id, entry: sampleServer.default, reservedNames: sampleMeta.meta.reservedNames },
    { id: bigTwoMeta.meta.id, entry: bigTwoServer.default, reservedNames: bigTwoMeta.meta.reservedNames },
    { id: miniBridgeMeta.meta.id, entry: miniBridgeServer.default, reservedNames: miniBridgeMeta.meta.reservedNames },
    { id: mahjongMeta.meta.id, entry: mahjongServer.default, reservedNames: mahjongMeta.meta.reservedNames },
  ];
};
