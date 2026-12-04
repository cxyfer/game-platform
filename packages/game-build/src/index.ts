// 把一款遊戲建置成遊戲套件（ADR-0005、GAME_MODULE §9）：manifest.json＋server/＋client/
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { SDK_VERSION, SHARED_GLOBAL, SHARED_MODULES, gameManifest, type GameManifest } from '@platform/game-sdk';
import react from '@vitejs/plugin-react';
import { build as esbuild, type Metafile } from 'esbuild';
import { build as viteBuild, type Plugin as VitePlugin, type Rollup } from 'vite';

export interface BuildGameOptions {
  id: string;
  version: string;
  /** 伺服器入口原始碼；default export 是 GameServerEntry */
  server: string;
  /** 前端入口原始碼；default export 是 GameClientEntry */
  client: string;
  /** 會輸出到 <outDir>/<id>/；outDir 本身可以直接當 GAMES_DIR */
  outDir: string;
  reservedNames?: string[];
}

const SHARED = new Set<string>(SHARED_MODULES);
const SHARED_PREFIX = '\0platform-shared:';

/**
 * 共用模組改成讀平台的全域表（ADR-0005 第 4 點）。產生 CommonJS 形式的
 * `module.exports = globalThis.__platformShared[名稱]`，由打包器的 CommonJS 互通處理具名匯入，
 * 所以不必列出每個匯出名稱。
 */
export function sharedModulesPlugin(): VitePlugin {
  return {
    name: 'platform-shared-modules',
    enforce: 'pre',
    resolveId(id) {
      return SHARED.has(id) ? `${SHARED_PREFIX}${id}` : null;
    },
    load(id) {
      if (!id.startsWith(SHARED_PREFIX)) return null;
      const name = id.slice(SHARED_PREFIX.length);
      return [
        `const m = globalThis[${JSON.stringify(SHARED_GLOBAL)}]?.[${JSON.stringify(name)}];`,
        `if (!m) throw new Error(${JSON.stringify(`platform shared module is missing: ${name}`)});`,
        'module.exports = m;',
      ].join('\n');
    },
  };
}

function serverEntry(meta: Metafile): string {
  for (const [file, out] of Object.entries(meta.outputs)) if (out.entryPoint && file.endsWith('.js')) return basename(file);
  throw new Error('server entry output not found');
}

const COMPRESSIBLE = /\.(js|mjs|css|svg|json|txt)$/;

/** 為前端檔案產生 .br 與 .gz，平台依 Accept-Encoding 直接送出（P-NFR-03） */
function precompress(dir: string): void {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) precompress(p);
    else if (COMPRESSIBLE.test(name) && st.size >= 1024) {
      const buf = readFileSync(p);
      writeFileSync(`${p}.br`, brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: buf.length } }));
      writeFileSync(`${p}.gz`, gzipSync(buf, { level: 9 }));
    }
  }
}

/**
 * 前端入口：和平台前端同一套 Vite（Rolldown）建置成 ESM。
 * 不用 esbuild：esbuild 會把 zod 的命名空間整包帶進來（含所有語系），體積多出三倍
 */
async function buildClient(entry: string, outDir: string): Promise<{ script: string; styles: string[] }> {
  const result = await viteBuild({
    configFile: false,
    root: dirname(entry),
    logLevel: 'warn',
    mode: 'production',
    plugins: [sharedModulesPlugin(), react()],
    // 即使在 vitest（NODE_ENV=test）下呼叫 buildGamePackage，也強制以 production JSX runtime（react/jsx-runtime）建置
    oxc: { jsx: { development: false } },
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      outDir,
      emptyOutDir: true,
      target: 'es2022',
      sourcemap: true,
      minify: true,
      cssCodeSplit: false,
      // 小檔案也輸出成檔案，CSP 不必開放 data:
      assetsInlineLimit: 0,
      reportCompressedSize: false,
      lib: { entry, formats: ['es'] },
      rollupOptions: {
        output: {
          entryFileNames: 'client-[hash].js',
          chunkFileNames: 'chunk-[hash].js',
          assetFileNames: (a) => (a.names?.some((n) => n.endsWith('.css')) ? 'client-[hash][extname]' : 'assets/[name]-[hash][extname]'),
        },
      },
    },
  });
  const outputs = (Array.isArray(result) ? result : [result]) as Rollup.RollupOutput[];
  const files = outputs.flatMap((o) => o.output);
  const script = files.find((f): f is Rollup.OutputChunk => f.type === 'chunk' && f.isEntry)?.fileName;
  if (!script) throw new Error('client entry output not found');
  const styles = files.filter((f) => f.type === 'asset' && f.fileName.endsWith('.css')).map((f) => f.fileName);
  return { script, styles };
}

export async function buildGamePackage(opts: BuildGameOptions): Promise<GameManifest> {
  const dir = resolve(opts.outDir, opts.id);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });

  // 伺服器入口：Node 用的單一 ESM；遊戲的相依（含 game-sdk 的純函式）全部打包進來
  const server = await esbuild({
    entryPoints: { server: opts.server },
    outdir: join(dir, 'server'),
    entryNames: '[name]-[hash]',
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: true,
    metafile: true,
    // CommonJS 相依在 ESM bundle 裡需要 require
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
    logLevel: 'warning',
  });

  const client = await buildClient(resolve(opts.client), join(dir, 'client'));

  const manifest = gameManifest.parse({
    format: SDK_VERSION,
    id: opts.id,
    version: opts.version,
    server: serverEntry(server.metafile),
    client,
    reservedNames: opts.reservedNames ?? [],
  });
  precompress(join(dir, 'client'));
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  if (!existsSync(join(dir, 'client', manifest.client.script))) throw new Error('client entry missing after build');
  return manifest;
}
