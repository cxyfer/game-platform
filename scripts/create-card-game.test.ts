import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { verifyCardGameModule } from '../packages/card-game-kit/src/testing/index';
import { buildGamePackage } from '../packages/game-build/src/index';
import { SDK_VERSION, seatViewer, type BotProvider, type GameModule } from '../packages/game-sdk/src/index';
import type { GameClientModule } from '../packages/ui-kit/src/index';
import { afterEach, describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLI_SCRIPT = join(REPO_ROOT, 'scripts/create-card-game.mjs');
const reqRoot = createRequire(join(REPO_ROOT, 'package.json'));
const reqUi = createRequire(join(REPO_ROOT, 'packages/ui-kit/package.json'));
const ts = reqRoot('typescript') as typeof import('typescript');
const { createElement } = reqUi('react') as typeof import('react');
const { renderToStaticMarkup } = reqUi('react-dom/server') as typeof import('react-dom/server');

const tempDirs: string[] = [];
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeTemp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full));
    else out.push(full);
  }
  return out;
}

function linkNodeModules(rootDir: string, gameId: string, gameDir: string): void {
  const nm = join(rootDir, 'node_modules');
  mkdirSync(join(nm, '@platform'), { recursive: true });
  mkdirSync(join(nm, `@${gameId}`), { recursive: true });

  for (const pkg of ['game-sdk', 'ui-kit', 'card-game-kit', 'game-build']) {
    symlinkSync(join(REPO_ROOT, 'packages', pkg), join(nm, `@platform/${pkg}`), 'dir');
  }
  for (const sub of ['rules', 'bots', 'client', 'bundle']) {
    symlinkSync(join(gameDir, sub), join(nm, `@${gameId}/${sub}`), 'dir');
  }
  for (const [req, dep] of [
    [reqRoot, 'zod'],
    [reqUi, 'react'],
    [reqRoot, '@types/node'],
    [reqRoot, '@types/react'],
    [reqRoot, 'vitest'],
  ] as const) {
    const entry = realpathSync(req.resolve(`${dep}/package.json`));
    const dest = join(nm, dep);
    mkdirSync(dirname(dest), { recursive: true });
    symlinkSync(dirname(entry), dest, 'dir');
  }
}

describe('紙牌遊戲起步範本與腳手架（CARDKIT-08）', () => {
  it('[CARDKIT-08] 腳手架產出四套件新遊戲並通過 verifyCardGameModule 與 buildGamePackage（format = SDK_VERSION）', async () => {
    const tmpRoot = makeTemp('card-scaffold-');
    const gamesDir = join(tmpRoot, 'games');
    mkdirSync(gamesDir, { recursive: true });

    const gameId = 'demo-card';
    execFileSync(process.execPath, [CLI_SCRIPT, gameId, '--games-dir', gamesDir], {
      cwd: REPO_ROOT,
      stdio: 'pipe',
    });

    const gameDir = join(gamesDir, gameId);
    for (const pkg of ['rules', 'bots', 'client', 'bundle']) {
      expect(existsSync(join(gameDir, pkg, 'package.json')), `${pkg}/package.json`).toBe(true);
    }

    // 確認所有範本佔位符皆已替換
    for (const file of collectFiles(gameDir)) {
      const content = readFileSync(file, 'utf8');
      expect(content, file).not.toContain('{{GAME_ID}}');
      expect(content, file).not.toContain('{{GAME_PKG}}');
      expect(content, file).not.toContain('{{CSS_PREFIX}}');
    }

    // 在隔離目錄內建立 node_modules 符號連結後，執行嚴格型別檢查、verifyCardGameModule、元件渲染與 buildGamePackage
    linkNodeModules(tmpRoot, gameId, gameDir);

    const tsFiles = collectFiles(gameDir).filter((f) => /\.(ts|tsx)$/.test(f));
    const { options, errors } = ts.convertCompilerOptionsFromJson(
      {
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
        skipLibCheck: true,
        noEmit: true,
      },
      tmpRoot,
    );
    expect(errors).toEqual([]);
    const program = ts.createProgram(tsFiles, options);
    const diags = [...ts.getPreEmitDiagnostics(program)].filter(
      (d) => d.category === ts.DiagnosticCategory.Error,
    );
    expect(
      diags.map((d) => `${d.file?.fileName ?? ''}:${d.start ?? 0} ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`),
    ).toEqual([]);

    const rulesMod = (await import(
      pathToFileURL(join(gameDir, 'rules/src/module.ts')).href
    )) as { cardGameModule: GameModule<unknown, unknown, unknown, unknown> };
    const botsMod = (await import(
      pathToFileURL(join(gameDir, 'bots/src/index.ts')).href
    )) as { cardGameBots: BotProvider<unknown, unknown, unknown> };
    const clientMod = (await import(
      pathToFileURL(join(gameDir, 'client/src/index.ts')).href
    )) as { cardGameClient: GameClientModule<unknown, unknown, unknown> };

    const report = verifyCardGameModule(rulesMod.cardGameModule, {
      bots: botsMod.cardGameBots,
      fuzzGames: 6,
      botGamesPerLevel: 1,
      seed: 77,
      throwOnFailure: true,
    });
    expect(report.ok).toBe(true);

    // 實際渲染產出的 Table 與 RulesHelp 元件，驗證執行期無 TypeError
    const initState = rulesMod.cardGameModule.setup(`${gameId}/classic@1`, {}, 2, new Uint8Array([1, 2, 3, 4]));
    const viewer = seatViewer(0);
    const initView = rulesMod.cardGameModule.view(initState, viewer);
    const initLegal = rulesMod.cardGameModule.legal?.(initView, 0) ?? [];
    const initPending = rulesMod.cardGameModule.pending(initState);
    const t = (key: string) => clientMod.cardGameClient.messages['zh-TW'][key] ?? key;

    const tableHtml = renderToStaticMarkup(
      createElement(clientMod.cardGameClient.Table, {
        view: initView,
        viewer,
        legal: initLegal,
        pending: initPending,
        deadlines: {},
        banks: {},
        timeBankMs: 30_000,
        seats: [
          { seat: 0, userId: null, name: 'P1', bot: null, connected: true, autopilot: false, left: false },
          { seat: 1, userId: null, name: 'P2', bot: 'easy', connected: true, autopilot: false, left: false },
        ],
        t,
        locale: 'zh-TW',
        send: async () => ({ ok: true as const }),
        serverNow: () => Date.now(),
        mode: 'live',
        events: [],
        eventSeq: 0,
        queued: null,
      }),
    );
    expect(tableHtml).toContain('cgk-seats');
    expect(tableHtml).toContain('cgk-center');
    expect(tableHtml).toContain('cgk-hand');
    expect(tableHtml).toContain('cgk-log');

    const helpHtml = renderToStaticMarkup(
      createElement(clientMod.cardGameClient.RulesHelp, { locale: 'zh-TW', t }),
    );
    expect(helpHtml).toContain(`cg-${gameId}-help`);

    const outDir = join(tmpRoot, 'dist');
    const manifest = await buildGamePackage({
      id: gameId,
      version: '0.1.0',
      server: join(gameDir, 'bundle/src/server.ts'),
      client: join(gameDir, 'bundle/src/client.ts'),
      outDir,
      reservedNames: [gameId],
    });
    expect(manifest.format).toBe(SDK_VERSION);
    expect(manifest.id).toBe(gameId);
    expect(existsSync(join(outDir, gameId, 'manifest.json'))).toBe(true);
    expect(existsSync(join(outDir, gameId, 'server', manifest.server))).toBe(true);
    expect(existsSync(join(outDir, gameId, 'client', manifest.client.script))).toBe(true);
    expect(manifest.client.styles.length).toBeGreaterThan(0);
  });

  it('[CARDKIT-08a] 拒絕不合法識別字、平台保留路徑與既有目錄且不留殘留檔案', () => {
    const tmpRoot = makeTemp('card-scaffold-err-');
    const gamesDir = join(tmpRoot, 'games');
    mkdirSync(join(gamesDir, 'sample'), { recursive: true });
    writeFileSync(join(gamesDir, 'sample/keep.txt'), 'original');

    const runCli = (args: string[]) =>
      spawnSync(process.execPath, [CLI_SCRIPT, ...args], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      });

    // 1. 不合法識別字（含大寫、底線、過短）
    for (const badId of ['BadCard', 'bad_card', 'a', '1card']) {
      const res = runCli([badId, '--games-dir', gamesDir]);
      expect(res.status, badId).not.toBe(0);
      expect(res.stderr + res.stdout, badId).toMatch(/invalid|格式|format/i);
      expect(existsSync(join(gamesDir, badId)), badId).toBe(false);
    }

    // 2. 平台保留路徑（如 admin）
    const adminRes = runCli(['admin', '--games-dir', gamesDir]);
    expect(adminRes.status).not.toBe(0);
    expect(adminRes.stderr + adminRes.stdout).toMatch(/reserved|保留/i);
    expect(existsSync(join(gamesDir, 'admin'))).toBe(false);

    // 3. 既有目錄（如 sample）
    const existingRes = runCli(['sample', '--games-dir', gamesDir]);
    expect(existingRes.status).not.toBe(0);
    expect(existingRes.stderr + existingRes.stdout).toMatch(/exists|已存在/i);
    expect(readFileSync(join(gamesDir, 'sample/keep.txt'), 'utf8')).toBe('original');
    expect(existsSync(join(gamesDir, 'sample/rules'))).toBe(false);
  });
});
