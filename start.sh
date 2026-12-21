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

http_code() {
  # 取 URL 的 HTTP 状态码，失败时输出 000
  local code=""
  if command -v curl >/dev/null 2>&1; then
    code="$(curl -s -o /dev/null -m 2 -w '%{http_code}' "$1" 2>/dev/null || true)"
  else
    code="$(node -e "fetch(process.argv[1]).then(r=>console.log(r.status)).catch(()=>console.log('000'))" "$1" 2>/dev/null || true)"
  fi
  echo "${code:-000}"
}

open_browser() {
  if [ -n "${BROWSER:-}" ]; then
    "$BROWSER" "$1" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$1" >/dev/null 2>&1 || true
  elif command -v open >/dev/null 2>&1; then
    open "$1" >/dev/null 2>&1 || true
  fi
}

port_pids() {
  if command -v ss >/dev/null 2>&1; then
    ss -ltnpH 2>/dev/null | awk -v p=":${PORT}" '$4 ~ p"$" {print}' | sed -n 's/.*pid=\([0-9][0-9]*\).*/\1/p' | sort -u
  elif command -v lsof >/dev/null 2>&1; then
    lsof -tiTCP:"${PORT}" -sTCP:LISTEN 2>/dev/null || true
  elif command -v fuser >/dev/null 2>&1; then
    fuser "${PORT}/tcp" 2>/dev/null | tr ' ' '\n' | grep -E '^[0-9]+$' || true
  fi
}

# 端口若被本项目先前启动的旧服务占用，先结束它，确保新代码生效
for pid in $(port_pids); do
  [ -r "/proc/${pid}/cmdline" ] || continue
  CMD="$(tr '\0' ' ' < "/proc/${pid}/cmdline" 2>/dev/null || true)"
  CWD="$(readlink "/proc/${pid}/cwd" 2>/dev/null || true)"
  if [ "$CWD" = "$PWD" ] && [[ "$CMD" == *"server/index.js"* ]]; then
    echo "检测到旧服务进程（PID ${pid}），正在重启..."
    kill "$pid" 2>/dev/null || true
    for _ in $(seq 1 30); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.1
    done
  fi
done

# 端口仍被其它程序占用时，自动换一个空闲端口
if [ -n "$(port_pids)" ] || [ "$(http_code "$URL/")" != "000" ]; then
  echo "端口 ${PORT} 已被占用，正在寻找空闲端口..."
  NEW_PORT="$(node -e '
    const net = require("net");
    const start = Number(process.argv[1]);
    let port = start;
    const tryPort = () => {
      const s = net.createServer();
      s.once("error", () => {
        port += 1;
        if (port > start + 50) { console.error("没有找到空闲端口"); process.exit(1); }
        tryPort();
      });
      s.once("listening", () => s.close(() => console.log(port)));
      s.listen(port, "127.0.0.1");
    };
    tryPort();
  ' "$PORT")"
  PORT="$NEW_PORT"
  URL="http://127.0.0.1:${PORT}"
fi

PORT="$PORT" node server/index.js &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null || true' EXIT INT TERM

# 等首页真正可访问再打开浏览器
READY=0
for _ in $(seq 1 50); do
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    break
  fi
  if [ "$(http_code "$URL/")" = "200" ]; then
    READY=1
    break
  fi
  sleep 0.1
done

if [ "$READY" != "1" ]; then
  echo "启动失败：无法访问 $URL，请查看上方终端日志。"
  exit 1
fi

open_browser "$URL"

echo "MiMo TTS Studio 运行中：$URL （Ctrl+C 退出）"
wait "$SERVER_PID"
