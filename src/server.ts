import { createServer } from 'node:http'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { createFalsifyServer } from './mcp/mcp.ts'
import { prebuildFramework } from './domain/prebuild-scoring.ts'

if (process.argv.includes('--http')) {
  const port = Number(process.env.PORT || 8765)
  const listener = createServer(async (req, res) => {
    const end = (code: number, message: string) => {
      res.writeHead(code, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: message }))
    }
    if (
      req.headers.origin ||
      !['127.0.0.1', 'localhost'].includes(req.headers.host?.split(':')[0] ?? '')
    )
      return end(403, 'Forbidden')
    if (req.url === '/v1/framework') {
      if (req.method !== 'GET') {
        res.writeHead(405, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
          allow: 'GET',
        })
        res.end(
          JSON.stringify({
            error: { code: 'method_not_allowed', message: 'Use GET for this route.' },
          }),
        )
        return
      }
      res.writeHead(200, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      })
      res.end(JSON.stringify(prebuildFramework))
      return
    }
    if (req.url !== '/mcp') return end(404, 'Not found')
    if (req.method !== 'POST') return end(405, 'POST only; stateless HTTP')
    if (!req.headers['content-type']?.startsWith('application/json'))
      return end(415, 'JSON required')
    const server = createFalsifyServer()
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    })
    res.on('close', () => {
      void server.close().catch(() => {})
    })
    try {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        const buf = Buffer.from(chunk)
        size += buf.length
        if (size > 1_000_000) return end(413, 'Request too large')
        chunks.push(buf)
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      await server.connect(transport)
      await transport.handleRequest(req, res, body)
    } catch (e) {
      if (!res.headersSent) end(400, e instanceof Error ? e.message : 'Bad request')
    }
  })
  listener.on('error', (e) => {
    console.error(e.message)
    process.exitCode = 1
  })
  listener.listen(port, '127.0.0.1', () => {
    const addr = listener.address()
    if (addr && typeof addr === 'object') console.error('http://127.0.0.1:' + addr.port + '/mcp')
  })
} else {
  const server = createFalsifyServer()
  await server.connect(new StdioServerTransport())
}
