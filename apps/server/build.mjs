// 把伺服器打包成 dist/main.js 與 dist/bot-worker.js；原生模組不打包，另外產生 dist/package.json 讓部署時安裝
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const NATIVE = ['better-sqlite3', '@node-rs/argon2'];
// pg 的選用相依：實際上不會載入
const OPTIONAL = ['pg-native', 'pg-cloudflare'];

rmSync('dist', { recursive: true, force: true });

// 正式建置不帶任何遊戲（ADR-0005）：開發用的 workspace 遊戲清單換成空的版本
const noDevGames = {
  name: 'no-dev-games',
  setup(b) {
    b.onResolve({ filter: /^\.\/dev-games$/ }, () => ({ path: fileURLToPath(new URL('./src/dev-games.stub.ts', import.meta.url)) }));
  },
};

await build({
  entryPoints: { main: 'src/main.ts', 'bot-worker': 'src/bot-worker.ts' },
  plugins: [noDevGames],
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  external: [...NATIVE, ...OPTIONAL],
  // CommonJS 相依在 ESM bundle 裡需要 require
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  logLevel: 'info',
});

const dependencies = Object.fromEntries(
  NATIVE.map((name) => [name, JSON.parse(readFileSync(new URL(`./node_modules/${name}/package.json`, import.meta.url), 'utf8')).version]),
);
writeFileSync('dist/package.json', `${JSON.stringify({ name: 'platform-server-runtime', private: true, type: 'module', dependencies }, null, 2)}\n`);
console.log('runtime dependencies:', dependencies);
