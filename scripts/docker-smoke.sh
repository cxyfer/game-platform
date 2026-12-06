#!/usr/bin/env bash
# 建置 Dockerfile 的指定 target 並做冒煙測試（變更 extract-platform-from-fogport 任務 4.4）：
#   - /healthz 回應正常
#   - bundled：/api/config 的遊戲清單包含內建四款遊戲（big-two,mahjong,mini-bridge,sample）；platform：遊戲清單為空
# 用法：scripts/docker-smoke.sh <platform|bundled>
set -euo pipefail

target="${1:?用法：$0 <platform|bundled>}"
case "$target" in platform | bundled) ;; *) echo "未知的 target：$target" >&2; exit 2 ;; esac

cd "$(dirname "$0")/.."
image="game-platform-smoke:$target"
name="game-platform-smoke-$target-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT

docker build --target "$target" -t "$image" .
docker run -d --name "$name" -p 127.0.0.1::3000 \
  -e PUBLIC_ORIGIN=http://localhost:3000 \
  -e SEED_ENCRYPTION_KEY="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')" \
  "$image" >/dev/null
port="$(docker port "$name" 3000/tcp | head -n1 | sed 's/.*://')"

for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$port/healthz" >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS "http://127.0.0.1:$port/healthz" || { docker logs "$name" >&2; echo "✗ $target：/healthz 沒有回應" >&2; exit 1; }
echo

games="$(curl -fsS "http://127.0.0.1:$port/api/config" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).games.map(g=>g.id).sort().join(',')))")"
if [ "$target" = bundled ]; then
  [ "$games" = "big-two,mahjong,mini-bridge,sample" ] || { echo "✗ bundled 的遊戲清單應該是 big-two,mahjong,mini-bridge,sample，實際：[$games]" >&2; exit 1; }
else
  [ -z "$games" ] || { echo "✗ platform 的遊戲清單應該是空的，實際：[$games]" >&2; exit 1; }
fi
echo "✓ $target：/healthz 正常，遊戲清單 [$games]"
