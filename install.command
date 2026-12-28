#!/bin/sh
set -eu
cd "$(dirname "$0")"
root="$PWD"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
npm test
cd "$HOME"
node - "$root" "$(command -v node)" <<'JS'
const fs = require('node:fs'),
  path = require('node:path'),
  cp = require('node:child_process')
const [root, command] = process.argv.slice(2),
  server = path.join(root, 'server.mjs')
const home = process.env.HOME
const clients = [
  [
    'claude',
    process.env.CLAUDE_CONFIG_DIR
      ? path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json')
      : path.join(home, '.claude.json'),
  ],
  ['codex', path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'config.toml')],
  ['antigravity', path.join(home, '.gemini/config/mcp_config.json')],
  [
    'Claude Desktop',
    path.join(home, 'Library/Application Support/Claude/claude_desktop_config.json'),
  ],
]
for (const [client, file] of clients) {
  try {
    const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    const config = client === 'codex' ? null : JSON.parse(raw.trim() || '{}')
    const exists = config
      ? config.mcpServers?.falsify
      : /^\s*\[mcp_servers\.["']?falsify["']?\]/m.test(raw)
    if (exists) {
      if (config ? exists.args?.includes(server) : raw.includes(server)) {
        console.log(client, 'already registered')
        continue
      }
      throw Error('Existing falsify entry differs; left untouched')
    }
    if (client === 'Claude Desktop') {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      config.mcpServers ??= {}
      config.mcpServers.falsify = { command, args: [server] }
      const tmp = file + '.tmp-' + process.pid
      fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
      if (fs.existsSync(file))
        fs.copyFileSync(file, file + '.before-falsify-' + Date.now(), fs.constants.COPYFILE_EXCL)
      fs.renameSync(tmp, file)
    } else cp.execFileSync('sh', [path.join(root, 'connect.sh'), client], { stdio: 'inherit' })
    if (!fs.readFileSync(file, 'utf8').includes(server))
      throw Error('Registration could not be confirmed')
    console.log(client, 'registered')
  } catch (e) {
    console.error(client, e.message)
    process.exitCode = 1
  }
}
JS
echo 'Restart your desktop clients. Compatible ChatGPT desktop builds share the Codex configuration. Web connections require a private tunnel.'
