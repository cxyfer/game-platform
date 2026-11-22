// 產生契約檔：pnpm contracts；檢查已提交的檔案是否與 zod 定義一致：pnpm contracts:check（CI 使用）
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTRACTS_DIR, renderContracts } from './lib';

const check = process.argv.includes('--check');
const files = renderContracts();
let stale = 0;
if (!check) mkdirSync(CONTRACTS_DIR, { recursive: true });
for (const [name, text] of Object.entries(files)) {
  const path = join(CONTRACTS_DIR, name);
  const current = existsSync(path) ? readFileSync(path, 'utf8') : null;
  if (current === text) continue;
  if (check) {
    console.error(`✗ contracts/${name} 與 zod 定義不一致：執行 pnpm contracts 重新產生並提交`);
    stale++;
  } else {
    writeFileSync(path, text);
    console.log(`寫入 contracts/${name}`);
  }
}
if (check) {
  if (stale) process.exit(1);
  console.log(`✓ ${Object.keys(files).length} 個契約檔都是最新的`);
}
