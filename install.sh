#!/usr/bin/env sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
NODE_BIN=""

if command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
elif [ -x "$HOME/Library/Application Support/Antigravity/bin/agy-node" ]; then
  NODE_BIN="$HOME/Library/Application Support/Antigravity/bin/agy-node"
elif [ -x "$HOME/.local/share/antigravity/bin/agy-node" ]; then
  NODE_BIN="$HOME/.local/share/antigravity/bin/agy-node"
fi

if [ -z "$NODE_BIN" ]; then
  echo "未找到 Node.js 或 Antigravity 内置 agy-node，请先安装 Node.js >= 22" >&2
  exit 1
fi

if [ ! -f "$SCRIPT_DIR/dist/app.html" ]; then
  echo "正在构建 Commit Pilot 前端资源..."
  (cd "$SCRIPT_DIR" && npm run build)
fi

exec "$NODE_BIN" "$SCRIPT_DIR/scripts/install.mjs" "$@"
