import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE_DIR = join(REPO_ROOT, 'templates/card-game');
const ROUTES_FILE = join(REPO_ROOT, 'packages/protocol/src/routes.ts');
const GAME_ID_RE = /^[a-z][a-z0-9-]{1,31}$/;

/** 從 packages/protocol/src/routes.ts 讀取 PLATFORM_PATHS，確保與平台保留路徑單一來源同步 */
function loadPlatformPaths() {
  const src = readFileSync(ROUTES_FILE, 'utf8');
  const match = src.match(/PLATFORM_PATHS\s*=\s*\[([\s\S]*?)\]\s*as\s*const/);
  if (!match) {
    throw new Error(`Could not parse PLATFORM_PATHS from ${ROUTES_FILE}`);
  }
  const paths = new Set();
  for (const m of match[1].matchAll(/'([^']+)'|"([^"]+)"/g)) {
    paths.add(m[1] ?? m[2]);
  }
  return paths;
}

function parseArgs(argv) {
  let id = '';
  let gamesDir = join(REPO_ROOT, 'games');
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--games-dir' && argv[i + 1]) {
      gamesDir = resolve(argv[++i]);
    } else if (arg.startsWith('--games-dir=')) {
      gamesDir = resolve(arg.slice('--games-dir='.length));
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!id) {
      id = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  return { id, gamesDir, help };
}

function copyTemplate(srcDir, dstDir, vars) {
  mkdirSync(dstDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = join(srcDir, entry.name);
    const dstPath = join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTemplate(srcPath, dstPath, vars);
    } else {
      let content = readFileSync(srcPath, 'utf8');
      for (const [token, value] of Object.entries(vars)) {
        content = content.replaceAll(token, value);
      }
      writeFileSync(dstPath, content, 'utf8');
    }
  }
}

function main() {
  const { id, gamesDir, help } = parseArgs(process.argv.slice(2));
  if (help) {
    console.log('Usage: pnpm new:card-game <game-id> [--games-dir <dir>]');
    return;
  }
  if (!id) {
    console.error('Error: missing <game-id>. Usage: pnpm new:card-game <game-id> [--games-dir <dir>]');
    process.exit(1);
  }
  if (!GAME_ID_RE.test(id)) {
    console.error(`Error: invalid game id "${id}". Must match format ${GAME_ID_RE}`);
    process.exit(1);
  }
  const platformPaths = loadPlatformPaths();
  if (platformPaths.has(id)) {
    console.error(`Error: game id "${id}" collides with reserved platform route`);
    process.exit(1);
  }
  const targetDir = join(gamesDir, id);
  if (existsSync(targetDir)) {
    console.error(`Error: target directory already exists: ${targetDir}`);
    process.exit(1);
  }

  copyTemplate(TEMPLATE_DIR, targetDir, {
    '{{GAME_ID}}': id,
    '{{GAME_PKG}}': `@${id}`,
    '{{CSS_PREFIX}}': `cg-${id}`,
  });

  console.log(`Created card game "${id}" at ${targetDir}`);
  console.log('Next steps:');
  console.log('  1. pnpm install');
  console.log(`  2. pnpm test games/${id}`);
  console.log(`  3. pnpm --filter @${id}/bundle build`);
}

try {
  main();
} catch (err) {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
