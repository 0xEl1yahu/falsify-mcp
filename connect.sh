#!/bin/sh
set -eu
cd "$(dirname "$0")"
nodebin=$(command -v node)
server="$PWD/server.mjs"
case "${1:-}" in
 claude) claude mcp add -s user --transport stdio falsify -- "$nodebin" "$server" ;;
 codex) codex mcp add falsify -- "$nodebin" "$server" ;;
 antigravity) agy mcp add --type stdio falsify "$nodebin" "$server" ;;
 *) echo 'Usage: sh connect.sh claude|codex|antigravity'; exit 2;;
esac
