// 建置驗證遊戲套件：輸出到 dist/sample/，dist/ 可以直接當 GAMES_DIR
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildGamePackage } from '@platform/game-build';
import { meta } from '../src/meta';

const root = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(`${root}/package.json`, 'utf8')) as { version: string };

const manifest = await buildGamePackage({
  id: meta.id,
  version: pkg.version,
  server: `${root}/src/server.ts`,
  client: `${root}/src/client.ts`,
  outDir: `${root}/dist`,
  reservedNames: meta.reservedNames,
});
console.log(`game package ${manifest.id}@${manifest.version}: server/${manifest.server}, client/${manifest.client.script}`);
