#!/usr/bin/env bash
# 驗證 Dockerfile 指定 target 的容器是否正常運作：
#   - /healthz 回應正常（ok: true），並確認回傳的 version 與預期一致
#   - bundled：/api/config 的遊戲清單包含內建四款遊戲（big-two,mahjong,mini-bridge,sample）；platform：遊戲清單為空
#
# 用法：
#   scripts/docker-smoke.sh <platform|bundled>                                  # 本機建置並測試（CI docker job 用）
#   scripts/docker-smoke.sh <platform|bundled> <image-ref> [version] [platform] # 測試既有 image／digest（Release workflow 用）
set -euo pipefail

target="${1:?用法：$0 <platform|bundled> [image-ref] [version] [docker-platform]}"
image_ref="${2:-}"
expected_version="${3:-}"
docker_platform="${4:-}"

case "$target" in platform | bundled) ;; *) echo "未知的 target：$target" >&2; exit 2 ;; esac

cd "$(dirname "$0")/.."
name="game-platform-smoke-$target-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT

if [ -n "$image_ref" ]; then
  image="$image_ref"
else
  image="game-platform-smoke:$target"
  docker build --target "$target" -t "$image" .
  if [ -z "$expected_version" ]; then
    expected_version="$(node -p "require('./package.json').version")"
  fi
fi

run_args=(
  --detach
  --name "$name"
  --publish 127.0.0.1::3000
  --env PUBLIC_ORIGIN=http://localhost:3000
  --env "SEED_ENCRYPTION_KEY=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
)
if [ -n "$docker_platform" ]; then
  run_args+=(--platform "$docker_platform")
fi

docker run "${run_args[@]}" "$image" >/dev/null
port="$(docker port "$name" 3000/tcp | head -n1 | sed 's/.*://')"

ready=false
for _ in $(seq 1 90); do
  if curl -fsS "http://127.0.0.1:$port/healthz" >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 2
done

if [ "$ready" != true ]; then
  docker logs "$name" >&2 || true
  echo "✗ $target：/healthz 逾時無回應" >&2
  exit 1
fi

health="$(curl -fsS "http://127.0.0.1:$port/healthz")" || {
  docker logs "$name" >&2 || true
  echo "✗ $target：/healthz 沒有回應" >&2
  exit 1
}
echo "$health"

actual_version="$(printf '%s' "$health" | node -e "
  let s = '';
  process.stdin.on('data', (d) => (s += d)).on('end', () => {
    const j = JSON.parse(s);
    if (j.ok !== true) process.exit(2);
    process.stdout.write(String(j.version ?? ''));
  });
")" || {
  docker logs "$name" >&2 || true
  echo "✗ $target：/healthz 回應格式錯誤：$health" >&2
  exit 1
}

if [ -n "$expected_version" ] && [ "$actual_version" != "$expected_version" ]; then
  docker logs "$name" >&2 || true
  echo "✗ $target：/healthz 版本應該是 [$expected_version]，實際：[$actual_version]" >&2
  exit 1
fi

games="$(curl -fsS "http://127.0.0.1:$port/api/config" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).games.map(g=>g.id).sort().join(',')))")"
if [ "$target" = bundled ]; then
  [ "$games" = "big-two,mahjong,mini-bridge,sample" ] || {
    docker logs "$name" >&2 || true
    echo "✗ bundled 的遊戲清單應該是 big-two,mahjong,mini-bridge,sample，實際：[$games]" >&2
    exit 1
  }
else
  [ -z "$games" ] || {
    docker logs "$name" >&2 || true
    echo "✗ platform 的遊戲清單應該是空的，實際：[$games]" >&2
    exit 1
  }
fi
echo "✓ $target：/healthz 正常（version=${actual_version:-n/a}），遊戲清單 [$games]"
