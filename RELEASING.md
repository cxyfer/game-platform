# 發布 game-platform

這份文件是 repo 的平台發布約定，打版本 tag 之前先讀完。自動化在 [`.github/workflows/release.yml`](.github/workflows/release.yml)。

> SDK 套件（`@cxyfer/platform-{game-sdk,ui-kit,game-build}`）的發佈走獨立的 [`.github/workflows/publish-sdk.yml`](.github/workflows/publish-sdk.yml)（`sdk-v*` tag 或手動觸發），與平台版本（`v*`）彼此獨立。

## 一次發布會做什麼

推送符合 `vMAJOR.MINOR.PATCH`（可加 `-rc.N` 等預發布後綴）的 git tag 後，workflow 依序執行：

1. 驗證 tag 格式，並確認與根 [`package.json`](package.json) 的 `version` 完全一致。
2. 建置 `platform` 與 `bundled` 兩個 target 的 `linux/amd64`、`linux/arm64` image，先以暫存 tag `staging-<tag>` 推送。
3. 直接以推上去的 digest 於 `amd64` 與 `arm64` 執行冒煙測試（[`scripts/docker-smoke.sh`](scripts/docker-smoke.sh)），確認 `/healthz` 回報的版本與 tag 一致，以及 `/api/config` 的遊戲清單正確。
4. 全部通過後才把正式版本 tag 指向測過的 digest，讓發布的 tag 永遠對應已驗證的建置。

workflow **不會**自動改版本號、執行測試套件或建立 GitHub Release；這些步驟刻意維持手動。PR 與合併到 `main` 不會觸發發布建置，避免消耗不必要的 Actions 時間與 GHCR 空間。

## 發布物

| 發布物 | Dockerfile target | 內容 | 支援架構 |
|---|---|---|---|
| `ghcr.io/cxyfer/game-platform` | `platform` | 純平台（伺服器＋前端外殼，不含遊戲，正式站掛載 `GAMES_DIR` 或疊層用） | `linux/amd64`、`linux/arm64` |
| `ghcr.io/cxyfer/game-platform-bundled` | `bundled` | 平台＋本 repo 內建的驗證遊戲（`games/sample`），可開箱試跑 | `linux/amd64`、`linux/arm64` |

## Image tag

| Git tag | 推送的 image tag | 說明 |
|---|---|---|
| `v0.1.0`（最高已發布正式版） | `v0.1.0`、`v0.1`、`latest` | 正式版；`latest` 與 `vX.Y` 一律指向已發布的最高正式版 |
| `v0.1.1`（較舊系列回溯補丁） | `v0.1.1`（若為 `v0.1` 系列最高則同步更新 `v0.1`） | 不會讓 `latest` 倒退回舊版 |
| `v0.2.0-rc.1`（預發布） | `v0.2.0-rc.1` | 預發布版絕不移動 `vX.Y` 與 `latest` |

精確版本 tag 與 git tag 完全同名（保留 `v` 前綴），`latest` 是唯一不帶 `v` 的正式 tag。`staging-<tag>` 為建置階段的暫存 tag，與正式版指向同一個 manifest digest。

## 規則

1. **tag 必須等於根 [`package.json`](package.json) 的 `version`。** `v0.1.0` 要求 `"version": "0.1.0"`。[`apps/server/build.mjs`](apps/server/build.mjs) 打包時只從根 `package.json` 讀取版本並注入 `__PLATFORM_VERSION__`，由 `/healthz` 回傳；workflow 的驗證與冒煙測試都會檢查一致性。
2. **版本升級是獨立的 commit。** 在專屬的 `🔖 release: vX.Y.Z` commit 中修改根 `package.json` 並對該 commit 打 tag，不要直接對功能 commit 打 tag。若透過 PR 合併，squash merge 時請將 subject 設為純 `🔖 release: vX.Y.Z`（不帶 `(#N)`），並先 `git fetch origin main` 確認遠端合併後的 commit 再打 tag。
3. **只對已推送且 CI 通過的 `main` commit 打 tag。** workflow 檔案必須已存在於該 commit 上，絕不對本地尚未推送的 commit 打 tag。
4. **不移動、不重用已發布的 tag。** tag 是 image 的不可變識別；已發布的產物有問題時請發新的 patch 版本。
5. **預發布版絕不移動 `vX.Y` 與 `latest`。** 使用 `-rc.N`、`-beta.N` 等後綴，並在 GitHub Release 加上 `--prerelease`。
6. **GitHub Release 手動公開並遵循固定格式。** 等 image 驗證完成後，用 [`scripts/release-notes.sh`](scripts/release-notes.sh) 產生骨架，依 [`.github/release-notes-template.md`](.github/release-notes-template.md) 以英文撰寫摘要與 Highlights（每段與每個項目皆為單行原始碼，避免 GitHub 轉成硬換行），通過 [`scripts/release-notes-lint.sh`](scripts/release-notes-lint.sh) 後再公開。Release 標題格式為 `game-platform X.Y.Z`。
7. **GHCR 可見度依 repo 設定決定。** 本 repo 目前為 private，推上 GHCR 的兩個 package 預設也是 private，拉取前需先執行 `docker login ghcr.io`（token 需具 `read:packages` 權限）。若需允許匿名拉取，請至兩個 package 的 *Package settings → Danger zone → Change visibility* 改為 Public。

## 步驟

### 1. 發布前檢查

```bash
git switch main
git pull --ff-only
git status --short                                        # 必須為空

pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
pnpm contracts:check
pnpm trace --base origin/main
pnpm e2e

gh run list --workflow=ci.yml --branch main --event push --limit 1 --json headSha,conclusion
                                                          # conclusion 必須為 success
```

### 2. 升級版本號

唯一需要修改的版本檔是根 [`package.json`](package.json) 的 `"version"`：

```bash
VERSION=0.1.0
node -e "
  const fs = require('node:fs');
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  pkg.version = process.argv[1];
  fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
" "$VERSION"

node -p "require('./package.json').version"               # 應輸出 0.1.0
pnpm build

git add package.json
git commit -m "🔖 release: v$VERSION"
git push origin main
```

等待 `main` 上這個 commit 的 [`ci.yml`](.github/workflows/ci.yml) 通過後再打 tag。

### 3. 打 tag 並推送

```bash
git tag -a "v$VERSION" -m "v$VERSION"
git push origin "v$VERSION"
```

推送 tag 即會觸發 `Release container images` workflow。

### 4. 驗證發布物

```bash
gh run list --workflow=release.yml --limit 5
gh run watch <run-id>

docker login ghcr.io                                      # package 為 private 時需要
for name in game-platform game-platform-bundled; do
  docker buildx imagetools inspect "ghcr.io/cxyfer/$name:v$VERSION"
done
```

`imagetools inspect` 必須同時列出 `linux/amd64` 與 `linux/arm64`。也可對照本地快速抽驗 `/healthz`：

```bash
scripts/docker-smoke.sh platform "ghcr.io/cxyfer/game-platform:v$VERSION" "$VERSION"
scripts/docker-smoke.sh bundled "ghcr.io/cxyfer/game-platform-bundled:v$VERSION" "$VERSION"
```

### 5. 公開 GitHub Release

```bash
git fetch --tags origin
./scripts/release-notes.sh "v$VERSION"
$EDITOR ".tmp/release-notes-v$VERSION.md"
./scripts/release-notes-lint.sh ".tmp/release-notes-v$VERSION.md"

gh release create "v$VERSION" --title "game-platform $VERSION" \
  --notes-file ".tmp/release-notes-v$VERSION.md" --verify-tag
```

若是 `-rc.N` 預發布版本，請加上 `--prerelease`。

## 失敗處理

| 狀況 | 做法 |
|---|---|
| 暫時性錯誤（網路、runner） | 執行 `gh run rerun <run-id> --failed`；`publish` 具冪等性且以同一次測過的 digest 重標 |
| `validate` 失敗（tag 格式或 `package.json` 版本不符） | 刪掉 tag（`git tag -d vX.Y.Z`、`git push origin :refs/tags/vX.Y.Z`），修正 `package.json` 並推送後重打 |
| `build` 或 `smoke` 失敗，尚未套用任何正式 tag | 在 `main` 修好後刪掉 tag 並重打 |
| 任一 image 已套用正式版本 tag 但產物有問題 | 不可重用 tag；發新 patch 版本，部署端先固定在前一版 |
| 兩個 image 只有一個 `publish` 成功 | 重跑失敗的 job；它會對同一次建置並通過冒煙測試的 digest 套用 tag |
| 需要回滾至前一版 | 固定 `ghcr.io/cxyfer/game-platform:v<舊版本>`（或 `-bundled`）後重建容器 |

`staging-<tag>` 是建置階段的暫存 tag，與正式版本 tag 指向同一個 manifest；GHCR 刪除版本會連同該版本上所有 tag 一併移除，不要單獨刪除它。

## 重建

workflow 不提供手動觸發。基底 image CVE 修補或工具鏈更新請發新的 patch 版本與 tag（規則 4：不重用已發布的 tag）。
