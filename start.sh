#!/usr/bin/env bash
# 一键启动 MiMo TTS Studio，并尝试在浏览器里打开。
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "需要 Node.js 18 或更高版本：https://nodejs.org/"
  exit 1
fi

PORT="${PORT:-7788}"
URL="http://127.0.0.1:${PORT}"

node server/index.js &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null || true' EXIT INT TERM

# 等端口就绪再打开浏览器
for _ in $(seq 1 40); do
  if (command -v curl >/dev/null 2>&1 && curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1); then
    break
  fi
  sleep 0.1
done

if [ -n "${BROWSER:-}" ]; then
  "$BROWSER" "$URL" >/dev/null 2>&1 || true
elif command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$URL" >/dev/null 2>&1 || true
elif command -v open >/dev/null 2>&1; then
  open "$URL" >/dev/null 2>&1 || true
fi

echo "MiMo TTS Studio 运行中：$URL （Ctrl+C 退出）"
wait "$SERVER_PID"
