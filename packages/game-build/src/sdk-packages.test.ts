import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SDK_VERSION, SHARED_GLOBAL, SHARED_MODULES } from '@platform/game-sdk';
import { afterEach, describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const BUILD_SCRIPT = join(REPO_ROOT, 'scripts/build-sdk-packages.mjs');
const reqRoot = createRequire(join(REPO_ROOT, 'package.json'));
const reqBuild = createRequire(join(REPO_ROOT, 'packages/game-build/package.json'));
const reqSdk = createRequire(join(REPO_ROOT, 'packages/game-sdk/package.json'));
const reqUi = createRequire(join(REPO_ROOT, 'packages/ui-kit/package.json'));
const ts = reqRoot('typescript') as typeof import('typescript');

const tempDirs: string[] = [];
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeTemp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

describe('跨 Repo SDK 套件發佈建置（PKG-06a）', () => {
  it('[PKG-06a] 不安全的 --out-dir（repo 內非 .dist-npm、`..dist` 這類 repo 內目錄、repo 本身或其上層、符號連結）被拒絕且不刪除原始碼', () => {
    const run = (outDir: string) => execFileSync(process.execPath, [BUILD_SCRIPT, '--out-dir', outDir], { cwd: REPO_ROOT, stdio: 'pipe' });
    for (const bad of ['packages', 'packages/game-sdk', '..dist', '.', '..']) {
      expect(() => run(bad), bad).toThrow(/Refusing to wipe unsafe outDir/);
    }
    // 符號連結：指向 repo 內原始碼、或指向一般暫存目錄的連結都拒絕（不沿連結清空目標）
    const tmp = makeTemp('sdk-link-');
    mkdirSync(join(tmp, 'target', 'nested-real'), { recursive: true });
    writeFileSync(join(tmp, 'target', 'keep.txt'), 'keep');
    writeFileSync(join(tmp, 'target', 'nested-real', 'keep.txt'), 'keep');
    symlinkSync(join(REPO_ROOT, 'packages'), join(tmp, 'to-repo'), 'dir');
    symlinkSync(join(tmp, 'target'), join(tmp, 'to-tmp'), 'dir');
    for (const link of ['to-repo', 'to-tmp', 'to-tmp/nested-real']) expect(() => run(join(tmp, link)), link).toThrow(/Refusing to wipe unsafe outDir/);
    expect(existsSync(join(tmp, 'target', 'keep.txt'))).toBe(true);
    expect(existsSync(join(tmp, 'target', 'nested-real', 'keep.txt'))).toBe(true);
    expect(existsSync(join(REPO_ROOT, 'packages/game-sdk/package.json'))).toBe(true);
    expect(existsSync(join(REPO_ROOT, 'packages/game-build/src/index.ts'))).toBe(true);
    expect(existsSync(join(REPO_ROOT, '..dist'))).toBe(false);
  });

  it('[PKG-06a] 建置映射至 @cxyfer/platform-*、無未解析 workspace:*、並可於外部獨立目錄透過 alias 建置遊戲套件', async () => {
    const version = `${SDK_VERSION}.0.0`;
    const staging = makeTemp('sdk-stage-');
    execFileSync(process.execPath, [BUILD_SCRIPT, '--out-dir', staging, '--version', version], { cwd: REPO_ROOT, env: { ...process.env, GITHUB_SHA: 'deadbeef' } });

    for (const [dir, scoped] of [
      ['game-sdk', '@cxyfer/platform-game-sdk'],
      ['ui-kit', '@cxyfer/platform-ui-kit'],
      ['game-build', '@cxyfer/platform-game-build'],
    ] as const) {
      const root = join(staging, dir);
      const raw = readFileSync(join(root, 'package.json'), 'utf8');
      expect(raw).not.toContain('workspace:');
      const pkg = JSON.parse(raw) as {
        name: string;
        version: string;
        private?: boolean;
        publishConfig?: { registry?: string };
        dependencies?: Record<string, string>;
      };
      expect(pkg.name).toBe(scoped);
      expect(pkg.version).toBe(version);
      expect(pkg.private).toBeUndefined();
      expect(pkg.publishConfig?.registry).toBe('https://npm.pkg.github.com');
      expect((pkg as { repository?: { url?: string } }).repository?.url).toBe('git+https://github.com/cxyfer/game-platform.git');
      expect((pkg as { gitHead?: string }).gitHead).toBe('deadbeef');
      expect(existsSync(join(root, 'dist/index.js'))).toBe(true);
      expect(existsSync(join(root, 'dist/index.d.ts'))).toBe(true);
      if (dir !== 'game-sdk') {
        expect(pkg.dependencies?.['@platform/game-sdk']).toBe(`npm:@cxyfer/platform-game-sdk@${version}`);
      }
      if (dir === 'game-sdk') {
        expect(existsSync(join(root, 'dist/testing/index.js'))).toBe(true);
        expect(existsSync(join(root, 'dist/testing/index.d.ts'))).toBe(true);
      }
      if (dir === 'ui-kit') {
        expect(existsSync(join(root, 'dist/tokens.css'))).toBe(true);
        expect(existsSync(join(root, 'dist/kit.css'))).toBe(true);
      }
      if (dir === 'game-build') {
        expect(pkg.dependencies?.vite).toBeTruthy();
        expect(pkg.dependencies?.esbuild).toBeTruthy();
        expect(pkg.dependencies?.['@vitejs/plugin-react']).toBeTruthy();
      }
    }

    // 模擬外部獨立目錄（不在 game-platform workspace 內）透過 npm:@cxyfer/platform-* alias 安裝並建置遊戲套件
    const ext = makeTemp('ext-game-');
    writeFileSync(
      join(ext, 'package.json'),
      JSON.stringify({
        name: 'ext-toy-game',
        private: true,
        type: 'module',
        dependencies: {
          '@platform/game-sdk': `npm:@cxyfer/platform-game-sdk@${version}`,
          '@platform/ui-kit': `npm:@cxyfer/platform-ui-kit@${version}`,
          '@platform/game-build': `npm:@cxyfer/platform-game-build@${version}`,
        },
      }),
    );
    const nm = join(ext, 'node_modules');
    mkdirSync(join(nm, '@platform'), { recursive: true });
    cpSync(join(staging, 'game-sdk'), join(nm, '@platform/game-sdk'), { recursive: true });
    cpSync(join(staging, 'ui-kit'), join(nm, '@platform/ui-kit'), { recursive: true });
    cpSync(join(staging, 'game-build'), join(nm, '@platform/game-build'), { recursive: true });
    const resolvePkgRoot = (req: NodeJS.Require, name: string): string => {
      try {
        return dirname(realpathSync(req.resolve(`${name}/package.json`)));
      } catch {
        let dir = dirname(realpathSync(req.resolve(name)));
        while (true) {
          const pkgPath = join(dir, 'package.json');
          if (existsSync(pkgPath) && (JSON.parse(readFileSync(pkgPath, 'utf8')) as { name?: string }).name === name) {
            return dir;
          }
          const parent = dirname(dir);
          if (parent === dir) throw new Error(`Could not resolve package root for ${name}`);
          dir = parent;
        }
      }
    };
    const linkDep = (req: NodeJS.Require, name: string) => {
      const target = resolvePkgRoot(req, name);
      const dest = join(nm, name);
      mkdirSync(dirname(dest), { recursive: true });
      if (!existsSync(dest)) symlinkSync(target, dest, 'dir');
    };
    linkDep(reqSdk, 'zod');
    linkDep(reqUi, 'react');
    linkDep(reqBuild, 'vite');
    linkDep(reqBuild, 'esbuild');
    linkDep(reqBuild, '@vitejs/plugin-react');
    linkDep(reqRoot, '@types/node');
    linkDep(reqRoot, '@types/react');

    mkdirSync(join(ext, 'src'), { recursive: true });
    writeFileSync(
      join(ext, 'src/typecheck-nodenext.ts'),
      `import type { GameModule, BotPolicy } from '@platform/game-sdk';
import { fuzz } from '@platform/game-sdk/testing';
import { Button, type GameClientModule } from '@platform/ui-kit';
import { buildGamePackage, sharedModulesPlugin } from '@platform/game-build';
export type Check = [GameModule<unknown, unknown, unknown, unknown>, BotPolicy<unknown, unknown>, GameClientModule, typeof fuzz, typeof Button, typeof buildGamePackage, typeof sharedModulesPlugin];
`,
    );
    const { options, errors } = ts.convertCompilerOptionsFromJson(
      {
        target: 'ES2023',
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        lib: ['ES2023', 'DOM', 'DOM.Iterable'],
        types: ['node'],
        jsx: 'react-jsx',
        strict: true,
        skipLibCheck: true,
        noEmit: true,
      },
      ext,
    );
    expect(errors).toEqual([]);
    const program = ts.createProgram([join(ext, 'src/typecheck-nodenext.ts')], options);
    const diags = ts.getPreEmitDiagnostics(program).filter((d) => d.category === ts.DiagnosticCategory.Error);
    expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([]);
    writeFileSync(
      join(ext, 'src/server.ts'),
      `import { z } from 'zod';
import type { GameModule } from '@platform/game-sdk';
const schema = z.object({});
const module: GameModule<{}, {}, {}, {}> = {
  id: 'exttoy',
  rulesVersion: '1',
  commandSchema: schema,
  rulesets: [{ id: 'exttoy/basic@1', family: 'exttoy/basic', nameKey: 'exttoy.basic', seats: { min: 2, max: 2 }, options: schema, rankedEligible: false }],
  setup: () => ({}),
  pending: () => [],
  apply: (s) => ({ ok: true, state: s, events: [] }),
  view: (s) => s,
  redact: (e) => e,
  legal: () => [],
  onTimeout: () => ({}),
  outcome: () => null,
  hiddenFacts: () => [],
};
export default { modules: [{ module, bots: { gameId: 'exttoy', policies: {} } }] };
`,
    );
    writeFileSync(
      join(ext, 'src/client.tsx'),
      `import { Button, type GameClientModule } from '@platform/ui-kit';
const client: GameClientModule = {
  id: 'exttoy',
  nameKey: 'exttoy.name',
  Table: () => <Button>ok</Button>,
  RulesHelp: () => null,
  messages: { 'zh-TW': { 'exttoy.name': '玩具' }, en: { 'exttoy.name': 'Toy' } },
  preload: async () => undefined,
};
export default { client, rules: [] };
`,
    );

    const { buildGamePackage } = (await import(pathToFileURL(join(nm, '@platform/game-build/dist/index.js')).href)) as {
      buildGamePackage: (opts: { id: string; version: string; server: string; client: string; outDir: string }) => Promise<{
        format: number;
        id: string;
        server: string;
        client: { script: string; styles: string[] };
      }>;
    };

    const outGames = join(ext, 'dist-games');
    const manifest = await buildGamePackage({
      id: 'exttoy',
      version: '1.0.0',
      server: join(ext, 'src/server.ts'),
      client: join(ext, 'src/client.tsx'),
      outDir: outGames,
    });
    expect(manifest.format).toBe(SDK_VERSION);
    expect(manifest.id).toBe('exttoy');
    expect(existsSync(join(outGames, 'exttoy/manifest.json'))).toBe(true);
    expect(existsSync(join(outGames, 'exttoy/server', manifest.server))).toBe(true);
    const clientJs = readFileSync(join(outGames, 'exttoy/client', manifest.client.script), 'utf8');
    expect(clientJs).toContain(SHARED_GLOBAL);
    expect(clientJs).toContain('@platform/ui-kit');
    expect(clientJs).toContain('react/jsx-runtime');
  });

  it('[PKG-06d] 產出 @cxyfer/platform-card-game-kit（含 ESM/.d.ts/ui.css 與精確版本相依）並可於隔離環境建置遊戲套件', async () => {
    const version = `${SDK_VERSION}.0.0`;
    const staging = makeTemp('sdk-cardkit-stage-');
    execFileSync(process.execPath, [BUILD_SCRIPT, '--out-dir', staging, '--version', version], { cwd: REPO_ROOT });

    const root = join(staging, 'card-game-kit');
    const raw = readFileSync(join(root, 'package.json'), 'utf8');
    expect(raw).not.toContain('workspace:');
    const pkg = JSON.parse(raw) as {
      name: string;
      version: string;
      private?: boolean;
      sideEffects?: string[];
      exports?: Record<string, unknown>;
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    expect(pkg.name).toBe('@cxyfer/platform-card-game-kit');
    expect(pkg.version).toBe(version);
    expect(pkg.private).toBeUndefined();
    expect(pkg.dependencies?.['@platform/game-sdk']).toBe(`npm:@cxyfer/platform-game-sdk@${version}`);
    expect(pkg.dependencies?.['@platform/ui-kit']).toBe(`npm:@cxyfer/platform-ui-kit@${version}`);
    expect(pkg.exports).toMatchObject({
      '.': { types: './dist/index.d.ts', import: './dist/index.js' },
      './ui': { types: './dist/ui/index.d.ts', import: './dist/ui/index.js' },
      './ui.css': './dist/ui.css',
      './testing': { types: './dist/testing/index.d.ts', import: './dist/testing/index.js' },
    });
    for (const rel of [
      'dist/index.js',
      'dist/index.d.ts',
      'dist/ui/index.js',
      'dist/ui/index.d.ts',
      'dist/testing/index.js',
      'dist/testing/index.d.ts',
      'dist/ui.css',
    ]) {
      expect(existsSync(join(root, rel)), rel).toBe(true);
    }

    // 隔離外部目錄透過 npm:@cxyfer/platform-* alias 安裝四個套件並建置使用 card-game-kit 的遊戲
    const ext = makeTemp('ext-cardkit-game-');
    writeFileSync(
      join(ext, 'package.json'),
      JSON.stringify({
        name: 'ext-card-game',
        private: true,
        type: 'module',
        dependencies: {
          '@platform/game-sdk': `npm:@cxyfer/platform-game-sdk@${version}`,
          '@platform/ui-kit': `npm:@cxyfer/platform-ui-kit@${version}`,
          '@platform/card-game-kit': `npm:@cxyfer/platform-card-game-kit@${version}`,
          '@platform/game-build': `npm:@cxyfer/platform-game-build@${version}`,
        },
      }),
    );
    const nm = join(ext, 'node_modules');
    mkdirSync(join(nm, '@platform'), { recursive: true });
    for (const d of ['game-sdk', 'ui-kit', 'card-game-kit', 'game-build']) {
      cpSync(join(staging, d), join(nm, `@platform/${d}`), { recursive: true });
    }
    const resolvePkgRoot = (req: NodeJS.Require, name: string): string => {
      try {
        return dirname(realpathSync(req.resolve(`${name}/package.json`)));
      } catch {
        let dir = dirname(realpathSync(req.resolve(name)));
        while (true) {
          const pkgPath = join(dir, 'package.json');
          if (existsSync(pkgPath) && (JSON.parse(readFileSync(pkgPath, 'utf8')) as { name?: string }).name === name) {
            return dir;
          }
          const parent = dirname(dir);
          if (parent === dir) throw new Error(`Could not resolve package root for ${name}`);
          dir = parent;
        }
      }
    };
    const linkDep = (req: NodeJS.Require, name: string) => {
      const target = resolvePkgRoot(req, name);
      const dest = join(nm, name);
      mkdirSync(dirname(dest), { recursive: true });
      if (!existsSync(dest)) symlinkSync(target, dest, 'dir');
    };
    linkDep(reqSdk, 'zod');
    linkDep(reqUi, 'react');
    linkDep(reqBuild, 'vite');
    linkDep(reqBuild, 'esbuild');
    linkDep(reqBuild, '@vitejs/plugin-react');
    linkDep(reqRoot, '@types/node');
    linkDep(reqRoot, '@types/react');

    mkdirSync(join(ext, 'src'), { recursive: true });
    writeFileSync(
      join(ext, 'src/typecheck-cardkit.ts'),
      `import { createStandardDeck, shuffleDeck } from '@platform/card-game-kit';
import { PlayingCard, CardHand } from '@platform/card-game-kit/ui';
import { verifyCardGameModule } from '@platform/card-game-kit/testing';
export type Check = [typeof createStandardDeck, typeof shuffleDeck, typeof PlayingCard, typeof CardHand, typeof verifyCardGameModule];
`,
    );
    const { options, errors } = ts.convertCompilerOptionsFromJson(
      {
        target: 'ES2023',
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        lib: ['ES2023', 'DOM', 'DOM.Iterable'],
        types: ['node'],
        jsx: 'react-jsx',
        strict: true,
        skipLibCheck: true,
        noEmit: true,
      },
      ext,
    );
    expect(errors).toEqual([]);
    const program = ts.createProgram([join(ext, 'src/typecheck-cardkit.ts')], options);
    const diags = ts.getPreEmitDiagnostics(program).filter((d) => d.category === ts.DiagnosticCategory.Error);
    expect(diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([]);

    writeFileSync(
      join(ext, 'src/server.ts'),
      `import { z } from 'zod';
import type { GameModule } from '@platform/game-sdk';
import { createStandardDeck } from '@platform/card-game-kit';
const schema = z.object({});
const module: GameModule<{ deck: string[] }, {}, { count: number }, {}> = {
  id: 'extcard',
  rulesVersion: '1',
  commandSchema: schema,
  rulesets: [{ id: 'extcard/basic@1', family: 'extcard/basic', nameKey: 'extcard.basic', seats: { min: 2, max: 2 }, options: schema, rankedEligible: false }],
  setup: () => ({ deck: createStandardDeck() }),
  pending: () => [],
  apply: (s) => ({ ok: true, state: s, events: [] }),
  view: (s) => ({ count: s.deck.length }),
  redact: (e) => e,
  legal: () => [],
  onTimeout: () => ({}),
  outcome: () => null,
  hiddenFacts: () => [],
};
export default { modules: [{ module, bots: { gameId: 'extcard', policies: {} } }] };
`,
    );
    writeFileSync(
      join(ext, 'src/client.tsx'),
      `import type { GameClientModule } from '@platform/ui-kit';
import { PlayingCard } from '@platform/card-game-kit/ui';
import '@platform/card-game-kit/ui.css';
const client: GameClientModule = {
  id: 'extcard',
  nameKey: 'extcard.name',
  Table: () => <PlayingCard card="SA" />,
  RulesHelp: () => null,
  messages: { 'zh-TW': { 'extcard.name': '紙牌測試' }, en: { 'extcard.name': 'Card Test' } },
  preload: async () => undefined,
};
export default { client, rules: [] };
`,
    );

    const { buildGamePackage } = (await import(pathToFileURL(join(nm, '@platform/game-build/dist/index.js')).href)) as {
      buildGamePackage: (opts: { id: string; version: string; server: string; client: string; outDir: string }) => Promise<{
        format: number;
        id: string;
        server: string;
        client: { script: string; styles: string[] };
      }>;
    };

    const outGames = join(ext, 'dist-games');
    const manifest = await buildGamePackage({
      id: 'extcard',
      version: '1.0.0',
      server: join(ext, 'src/server.ts'),
      client: join(ext, 'src/client.tsx'),
      outDir: outGames,
    });
    expect(manifest.format).toBe(SDK_VERSION);
    expect(manifest.id).toBe('extcard');
    expect(manifest.client.styles.length).toBeGreaterThan(0);
    expect(existsSync(join(outGames, 'extcard/manifest.json'))).toBe(true);
    expect(existsSync(join(outGames, 'extcard/server', manifest.server))).toBe(true);
    const clientJs = readFileSync(join(outGames, 'extcard/client', manifest.client.script), 'utf8');
    expect(clientJs).toContain(SHARED_GLOBAL);
    expect(clientJs).toContain('@platform/ui-kit');
    expect(clientJs).toContain('react/jsx-runtime');
    // SHARED_MODULES 維持既有平台共用模組表，不納入 @platform/card-game-kit
    expect(SHARED_MODULES).not.toContain('@platform/card-game-kit');
    expect(SHARED_MODULES).toEqual(['react', 'react-dom', 'react/jsx-runtime', '@platform/ui-kit']);

    // 確認 publish-sdk workflow 與 build-sdk-packages.mjs 暫存產物及相依順序一致，避免漏發套件（含 card-game-kit）
    const workflow = readFileSync(join(REPO_ROOT, '.github/workflows/publish-sdk.yml'), 'utf8');
    const pkgsMatch = workflow.match(/^\s*pkgs="([^"]+)"/m);
    expect(pkgsMatch).not.toBeNull();
    const workflowPkgs = pkgsMatch![1]!.trim().split(/\s+/);

    const buildScriptSrc = readFileSync(BUILD_SCRIPT, 'utf8');
    const specsMatch = buildScriptSrc.match(/const SPECS = \[([\s\S]*?)\n\];/);
    expect(specsMatch).not.toBeNull();
    const specDirs = Array.from(specsMatch![1]!.matchAll(/dir:\s*'([^']+)'/g), (m) => m[1]!);

    const stagedDirs = readdirSync(staging, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();

    expect(workflowPkgs).toContain('card-game-kit');
    expect(workflowPkgs).toEqual(specDirs);
    expect(workflowPkgs).toEqual(['game-sdk', 'ui-kit', 'card-game-kit', 'game-build']);
    expect([...workflowPkgs].sort()).toEqual(stagedDirs);
    expect(workflow.match(/for pkg in \$pkgs; do/g)?.length).toBeGreaterThanOrEqual(2);
  });
});
