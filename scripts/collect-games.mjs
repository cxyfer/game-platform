// 把 games/*/bundle/dist/<id>/ 收集到 dist/games/<id>/（ADR-0005）。
// dist/games 可以直接當 GAMES_DIR：本機 pnpm start、e2e 與 Docker 的 bundled stage 都用它。
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const out = join(root, 'dist', 'games');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

for (const game of readdirSync(join(root, 'games'))) {
  const dist = join(root, 'games', game, 'bundle', 'dist');
  if (!existsSync(dist)) continue;
  for (const id of readdirSync(dist)) {
    if (existsSync(join(out, id))) throw new Error(`duplicate game package id: ${id}`);
    cpSync(join(dist, id), join(out, id), { recursive: true });
    console.log(`collected game package ${id} → dist/games/${id}`);
  }
}
