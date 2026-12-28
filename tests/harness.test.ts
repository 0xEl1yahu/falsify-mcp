import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

interface HarnessMatch {
  harness: 'codex' | 'claude' | 'antigravity'
  configPath: string
  registered: boolean
}

function detectHarnesses(
  home: string,
  serverPath: string,
  env: Record<string, string | undefined> = {},
): HarnessMatch[] {
  const codexFile = path.join(env.CODEX_HOME || path.join(home, '.codex'), 'config.toml')
  const claudeFile = env.CLAUDE_CONFIG_DIR
    ? path.join(env.CLAUDE_CONFIG_DIR, '.claude.json')
    : path.join(home, '.claude.json')
  const antigravityFile = path.join(home, '.gemini/config/mcp_config.json')

  const checkJson = (file: string) => {
    if (!fs.existsSync(file)) return false
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8').trim() || '{}')
    const entry = parsed.mcpServers?.falsify
    return Boolean(entry?.args?.includes(serverPath))
  }

  const checkToml = (file: string) => {
    if (!fs.existsSync(file)) return false
    const raw = fs.readFileSync(file, 'utf8')
    return /^\s*\[mcp_servers\.["']?falsify["']?\]/m.test(raw) && raw.includes(serverPath)
  }

  return [
    { harness: 'codex', configPath: codexFile, registered: checkToml(codexFile) },
    { harness: 'claude', configPath: claudeFile, registered: checkJson(claudeFile) },
    { harness: 'antigravity', configPath: antigravityFile, registered: checkJson(antigravityFile) },
  ]
}

test('harness detection: Codex, Claude, and Antigravity configs', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'falsify-harness-'))
  const serverPath = '/opt/falsify-mcp/server.mjs'
  try {
    const empty = detectHarnesses(tmp, serverPath)
    assert.deepEqual(
      empty.map((h) => h.registered),
      [false, false, false],
    )

    const codexDir = path.join(tmp, 'custom-codex')
    const claudeDir = path.join(tmp, 'custom-claude')
    const agyDir = path.join(tmp, '.gemini/config')
    fs.mkdirSync(codexDir, { recursive: true })
    fs.mkdirSync(claudeDir, { recursive: true })
    fs.mkdirSync(agyDir, { recursive: true })

    fs.writeFileSync(
      path.join(codexDir, 'config.toml'),
      `[mcp_servers.falsify]\ncommand = "node"\nargs = ["${serverPath}"]\n`,
    )
    fs.writeFileSync(
      path.join(claudeDir, '.claude.json'),
      JSON.stringify({ mcpServers: { falsify: { command: 'node', args: [serverPath] } } }),
    )
    fs.writeFileSync(
      path.join(agyDir, 'mcp_config.json'),
      JSON.stringify({ mcpServers: { falsify: { command: 'node', args: ['/other/server.mjs'] } } }),
    )

    const detected = detectHarnesses(tmp, serverPath, {
      CODEX_HOME: codexDir,
      CLAUDE_CONFIG_DIR: claudeDir,
    })
    assert.deepEqual(
      detected.map((h) => [h.harness, h.registered]),
      [
        ['codex', true],
        ['claude', true],
        ['antigravity', false],
      ],
    )
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
