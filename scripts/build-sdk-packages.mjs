// 建置並封裝 @platform/{game-sdk,ui-kit,game-build} 至乾淨 staging 目錄（PKG-06a），
// 映射為 GitHub Packages 允許的 @cxyfer/platform-* 範圍與 SemVer，供外部遊戲 repo 透過 alias 消費。
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const reqRoot = createRequire(join(REPO_ROOT, 'package.json'));
const reqBuild = createRequire(join(REPO_ROOT, 'packages/game-build/package.json'));

/** @type {typeof import('typescript')} */
const ts = reqRoot('typescript');
/** @type {typeof import('esbuild')} */
const esbuild = reqBuild('esbuild');

const SCOPE = '@cxyfer';
const REGISTRY = 'https://npm.pkg.github.com';
const DEFAULT_VERSION = '6.0.1';

const PACKAGE_MAP = {
  '@platform/game-sdk': `${SCOPE}/platform-game-sdk`,
  '@platform/ui-kit': `${SCOPE}/platform-ui-kit`,
  '@platform/card-game-kit': `${SCOPE}/platform-card-game-kit`,
  '@platform/game-build': `${SCOPE}/platform-game-build`,
};

const SPECS = [
  {
    dir: 'game-sdk',
    entries: {
      index: 'index.ts',
      'testing/index': 'testing/index.ts',
    },
    platform: 'node',
    assets: [],
    exports: {
      '.': { types: './dist/index.d.ts', import: './dist/index.js' },
      './testing': { types: './dist/testing/index.d.ts', import: './dist/testing/index.js' },
    },
  },
  {
    dir: 'ui-kit',
    entries: { index: 'index.ts' },
    platform: 'browser',
    assets: ['tokens.css', 'kit.css'],
    exports: {
      '.': { types: './dist/index.d.ts', import: './dist/index.js' },
      './tokens.css': './dist/tokens.css',
      './kit.css': './dist/kit.css',
    },
  },
  {
    dir: 'card-game-kit',
    entries: {
      index: 'index.ts',
      'ui/index': 'ui/index.ts',
      'testing/index': 'testing/index.ts',
    },
    platform: 'browser',
    assets: ['ui.css'],
    exports: {
      '.': { types: './dist/index.d.ts', import: './dist/index.js' },
      './ui': { types: './dist/ui/index.d.ts', import: './dist/ui/index.js' },
      './ui.css': './dist/ui.css',
      './testing': { types: './dist/testing/index.d.ts', import: './dist/testing/index.js' },
    },
  },
  {
    dir: 'game-build',
    entries: { index: 'index.ts' },
    platform: 'node',
    assets: [],
    exports: {
      '.': { types: './dist/index.d.ts', import: './dist/index.js' },
    },
  },
];

const DEFAULT_OUT_DIR = join(REPO_ROOT, '.dist-npm');

/** child 是否等於 parent 或位於 parent 之內（`..foo` 這種以兩個點開頭的目錄名不是上層路徑） */
function isWithin(child, parent) {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function lexists(p) {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** realpath 正規化：取最深的既有上層目錄做 realpath，再接回尚不存在的剩餘路徑 */
function realResolve(p) {
  let cur = resolve(p);
  const rest = [];
  while (!lexists(cur)) {
    const parent = dirname(cur);
    if (parent === cur) break;
    rest.unshift(basename(cur));
    cur = parent;
  }
  try {
    return join(realpathSync(cur), ...rest);
  } catch {
    // 懸空的符號連結等無法 realpath 的情況：退回字面路徑，後面的符號連結檢查仍會拒絕
    return resolve(p);
  }
}

/**
 * 清空 outDir 前的防護：
 * - 以 realpath 正規化後，位於 repo 之內時只允許 `.dist-npm`（含子目錄）；repo 本身、repo 上層、檔案系統根目錄與家目錄一律拒絕；
 * - outDir 本身，以及它在 repo 內時一路往上到 repo 之間的既有目錄都不得是符號連結，
 *   避免 `.dist-npm` 是 symlink 時沿連結刪到別處的原始碼。
 */
function assertSafeOutDir(absOut) {
  const refuse = (why) => {
    throw new Error(`Refusing to wipe unsafe outDir: ${absOut} (${why})`);
  };
  const realOut = realResolve(absOut);
  const realRoot = realpathSync(REPO_ROOT);
  const realDefault = join(realRoot, '.dist-npm');
  const absTmp = resolve(tmpdir());
  const realTmp = realResolve(tmpdir());
  if (realOut === parse(realOut).root) refuse('filesystem root');
  if (realOut === realResolve(homedir())) refuse('home directory');
  if (realOut === realTmp) refuse('system temp root');
  if (isWithin(realRoot, realOut)) refuse('repository root or one of its parents');
  if (isWithin(realOut, realRoot) && !isWithin(realOut, realDefault)) refuse('inside the repository but not .dist-npm');
  // 檢查 outDir 與其上層路徑是否含符號連結（包括 repo 外如 /tmp/sym/sub 的中間目錄），只停在 repo 根目錄或系統 tmp 根邊界
  for (let p = absOut; ; p = dirname(p)) {
    if (p === REPO_ROOT || p === absTmp || p === realTmp) break;
    if (lexists(p) && lstatSync(p).isSymbolicLink()) refuse(`symbolic link: ${p}`);
    if (dirname(p) === p) break;
  }
}

function parseArgs(argv) {
  let outDir = DEFAULT_OUT_DIR;
  let version = DEFAULT_VERSION;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out-dir' && argv[i + 1]) outDir = resolve(argv[++i]);
    else if (a === '--version' && argv[i + 1]) version = argv[++i];
    else if (a?.startsWith('--out-dir=')) outDir = resolve(a.slice('--out-dir='.length));
    else if (a?.startsWith('--version=')) version = a.slice('--version='.length);
  }
  if (!/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version)) {
    throw new Error(`Invalid SemVer version: ${version}`);
  }
  return { outDir, version };
}

function collectSources(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectSources(full));
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function emitDeclarations(srcDir, distDir, outRoot, useBuiltSdk) {
  const files = collectSources(srcDir);
  const rawOptions = {
    target: 'ES2023',
    module: 'ESNext',
    moduleResolution: 'Bundler',
    lib: ['ES2023', 'DOM', 'DOM.Iterable'],
    types: ['node'],
    jsx: 'react-jsx',
    strict: true,
    noImplicitOverride: true,
    noFallthroughCasesInSwitch: true,
    isolatedModules: true,
    verbatimModuleSyntax: true,
    skipLibCheck: true,
    declaration: true,
    emitDeclarationOnly: true,
    rootDir: srcDir,
    outDir: distDir,
    ...(useBuiltSdk
      ? {
          baseUrl: outRoot,
          paths: {
            '@platform/game-sdk': ['./game-sdk/dist/index.d.ts'],
            '@platform/game-sdk/testing': ['./game-sdk/dist/testing/index.d.ts'],
            '@platform/ui-kit': ['./ui-kit/dist/index.d.ts'],
          },
        }
      : {}),
  };
  const { options, errors } = ts.convertCompilerOptionsFromJson(rawOptions, REPO_ROOT);
  if (errors.length) {
    throw new Error(`Invalid compiler options for ${srcDir}: ${errors.map((e) => e.messageText).join('; ')}`);
  }
  const program = ts.createProgram(files, options);
  const emitResult = program.emit();
  const diags = [...ts.getPreEmitDiagnostics(program), ...emitResult.diagnostics].filter(
    (d) => d.category === ts.DiagnosticCategory.Error,
  );
  if (diags.length) {
    const formatted = ts.formatDiagnosticsWithColorAndContext(diags, {
      getCurrentDirectory: () => REPO_ROOT,
      getCanonicalFileName: (f) => f,
      getNewLine: () => '\n',
    });
    throw new Error(`TypeScript declaration emit failed for ${srcDir}:\n${formatted}`);
  }
  rewriteDtsRelativeSpecifiers(distDir);
}

/** 為 "type": "module" 套件的 .d.ts 相對路徑補齊 .js 副檔名，支援 Node16/NodeNext 解析 */
function rewriteDtsRelativeSpecifiers(distDir) {
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.name.endsWith('.d.ts')) continue;
      const orig = readFileSync(full, 'utf8');
      const base = dirname(full);
      const fixSpec = (spec) => {
        if (!spec.startsWith('./') && !spec.startsWith('../')) return spec;
        if (/\.(?:[cm]?js|json|css|d\.[cm]?ts)$/.test(spec)) return spec;
        if (existsSync(resolve(base, `${spec}.d.ts`))) return `${spec}.js`;
        if (existsSync(resolve(base, spec, 'index.d.ts'))) return `${spec}/index.js`;
        return spec;
      };
      const next = orig
        .replace(/(from\s+['"])(\.\.?\/[^'"]+)(['"])/g, (_, a, s, b) => `${a}${fixSpec(s)}${b}`)
        .replace(/(import\s*\(\s*['"])(\.\.?\/[^'"]+)(['"]\s*\))/g, (_, a, s, b) => `${a}${fixSpec(s)}${b}`)
        .replace(/(import\s+['"])(\.\.?\/[^'"]+)(['"])/g, (_, a, s, b) => `${a}${fixSpec(s)}${b}`);
      if (next !== orig) writeFileSync(full, next);
    }
  };
  walk(distDir);
}

function rewriteDeps(deps, version) {
  if (!deps) return undefined;
  const out = {};
  for (const [k, v] of Object.entries(deps)) {
    const target = PACKAGE_MAP[k];
    out[k] = target ? `npm:${target}@${version}` : v;
  }
  return Object.keys(out).length ? out : undefined;
}

async function main() {
  const { outDir, version } = parseArgs(process.argv.slice(2));
  const absOut = resolve(outDir);
  assertSafeOutDir(absOut);
  rmSync(absOut, { recursive: true, force: true });
  mkdirSync(absOut, { recursive: true });

  for (const spec of SPECS) {
    const pkgRoot = join(REPO_ROOT, 'packages', spec.dir);
    const srcDir = join(pkgRoot, 'src');
    const stageDir = join(outDir, spec.dir);
    const distDir = join(stageDir, 'dist');
    mkdirSync(distDir, { recursive: true });

    const rawPkg = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8'));
    const scopedName = PACKAGE_MAP[rawPkg.name];
    if (!scopedName) throw new Error(`Missing PACKAGE_MAP entry for ${rawPkg.name}`);

    const entryPoints = Object.fromEntries(Object.entries(spec.entries).map(([k, rel]) => [k, join(srcDir, rel)]));
    await esbuild.build({
      entryPoints,
      outdir: distDir,
      bundle: true,
      format: 'esm',
      platform: spec.platform,
      target: spec.platform === 'browser' ? 'es2022' : 'node22',
      jsx: 'automatic',
      packages: 'external',
      sourcemap: true,
      logLevel: 'warning',
    });

    emitDeclarations(srcDir, distDir, outDir, spec.dir !== 'game-sdk');

    for (const asset of spec.assets) {
      copyFileSync(join(srcDir, asset), join(distDir, asset));
    }

    const dependencies = rewriteDeps(rawPkg.dependencies, version);
    const stagedPkg = {
      name: scopedName,
      version,
      type: 'module',
      repository: { type: 'git', url: 'git+https://github.com/cxyfer/game-platform.git' },
      // 發佈 workflow 以 gitHead 判斷同版本是否來自同一個 commit（避免同版本不同內容混發）
      ...(process.env.GITHUB_SHA ? { gitHead: process.env.GITHUB_SHA } : {}),
      ...(rawPkg.sideEffects !== undefined ? { sideEffects: rawPkg.sideEffects } : {}),
      main: './dist/index.js',
      types: './dist/index.d.ts',
      exports: spec.exports,
      files: ['dist'],
      publishConfig: { registry: REGISTRY },
      ...(dependencies ? { dependencies } : {}),
      ...(rawPkg.peerDependencies ? { peerDependencies: rawPkg.peerDependencies } : {}),
    };
    writeFileSync(join(stageDir, 'package.json'), `${JSON.stringify(stagedPkg, null, 2)}\n`);
  }

  console.log(`Built SDK packages v${version} in ${outDir}`);
}

await main();
