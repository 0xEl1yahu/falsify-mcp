// Read a private proposal from stdin. Do not store it in the repository.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'

const input = JSON.parse(
  await new Promise<string>((resolve, reject) => {
    let body = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (x) => (body += x))
    process.stdin.on('end', () => resolve(body))
    process.stdin.on('error', reject)
  }),
)

const client = new Client({ name: 'falsify-live-check', version: '1.0.0' })

try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('../server.mjs', import.meta.url))],
    }),
  )
  const tools = await client.listTools()
  console.error('SDK connected; tools:', tools.tools.map((x) => x.name).join(', '))
  const response = await client.callTool({ name: 'research_idea', arguments: input }, undefined, {
    timeout: 180000,
  })
  console.log(JSON.stringify(response, null, 2))
  if (response.isError) process.exitCode = 1
} finally {
  await client.close()
}
