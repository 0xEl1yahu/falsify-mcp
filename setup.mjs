import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = fileURLToPath(new URL('.', import.meta.url))
const command = process.execPath
const args = [path.join(root, 'server.mjs')]
const json = JSON.stringify({ mcpServers: { falsify: { command, args } } }, null, 2) + '\n'

for (const file of ['.agents/mcp_config.json', '.mcp.json', '.codex/config.toml']) {
  const dest = path.join(root, file)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  const contents = file.endsWith('toml')
    ? '[mcp_servers.falsify]\ncommand = ' +
      JSON.stringify(command) +
      '\nargs = ' +
      JSON.stringify(args) +
      '\n'
    : json
  if (fs.existsSync(dest)) {
    if (fs.readFileSync(dest, 'utf8') !== contents) throw Error('Refusing to replace ' + dest)
    continue
  }
  fs.writeFileSync(dest, contents, { flag: 'wx' })
}

console.log(json)
