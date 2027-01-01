import { createServer } from 'node:http'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { readCategoryBundle } from './loot-drop/site-json.ts'
import { createFalsifyServer } from './mcp/mcp.ts'
import { createLimiter } from './rest/rate-limit.ts'
import {
  createDedupeReader,
  handleRest,
  hasDuplicateHeader,
  isIdentityEncoding,
  isSupportedJsonContentType,
  sendJson,
} from './rest/rest.ts'

const MAX_BODY_BYTES = 1_000_000
const utf8 = new TextDecoder('utf-8', { fatal: true })

function isLoopbackHost(host: string | undefined): boolean {
  if (!host) return false
  const match = /^(?:127\.0\.0\.1|localhost)(?::([1-9]\d{0,4}))?$/i.exec(host)
  if (!match) return false
  if (!match[1]) return true
  const port = Number(match[1])
  return port >= 1 && port <= 65535
}

if (process.argv.includes('--http')) {
  const port = Number(process.env.PORT || 8765)
  const limiters = {
    '/v1/research-plans': createLimiter({ limit: 20, windowMs: 60_000 }),
    '/v1/assessments': createLimiter({ limit: 40, windowMs: 60_000 }),
    '/mcp': createLimiter({ limit: 60, windowMs: 60_000 }),
  }
  const sharedCategoryRead = createDedupeReader((category: string, signal?: AbortSignal) =>
    readCategoryBundle(category, { signal }),
  )
  const listener = createServer(async (req, res) => {
    if (
      req.headers.origin !== undefined ||
      hasDuplicateHeader(req, 'host') ||
      !isLoopbackHost(req.headers.host)
    ) {
      req.resume()
      sendJson(res, 403, { error: { code: 'forbidden', message: 'Forbidden.' } })
      return
    }
    if (await handleRest(req, res, { read: sharedCategoryRead, limiters })) return
    if (req.url !== '/mcp') {
      req.resume()
      sendJson(res, 404, { error: { code: 'not_found', message: 'Not found.' } })
      return
    }
    if (req.method !== 'POST') {
      req.resume()
      sendJson(
        res,
        405,
        { error: { code: 'method_not_allowed', message: 'Use POST for this route.' } },
        { allow: 'POST' },
      )
      return
    }
    const decision = limiters['/mcp']()
    if (!decision.allowed) {
      req.resume()
      sendJson(
        res,
        429,
        {
          error: {
            code: 'rate_limited',
            message: 'Request limit reached. Wait before retrying.',
          },
        },
        {
          'retry-after': String(decision.retryAfterSeconds),
          connection: 'close',
        },
      )
      return
    }
    if (
      hasDuplicateHeader(req, 'content-type') ||
      !isSupportedJsonContentType(req.headers['content-type']) ||
      !isIdentityEncoding(req.headers['content-encoding'])
    ) {
      req.resume()
      sendJson(
        res,
        415,
        {
          error: {
            code: 'unsupported_media_type',
            message: 'Use UTF-8 application/json without content encoding.',
          },
        },
        { connection: 'close' },
      )
      return
    }

    let body: unknown
    try {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += buf.length
        if (size > MAX_BODY_BYTES) {
          req.resume()
          sendJson(
            res,
            413,
            {
              error: {
                code: 'body_too_large',
                message: `Request body must not exceed ${MAX_BODY_BYTES} bytes.`,
              },
            },
            { connection: 'close' },
          )
          return
        }
        chunks.push(buf)
      }
      if (res.destroyed || !res.writable) return
      if (size === 0) {
        sendJson(res, 400, {
          error: { code: 'invalid_json', message: 'Request body must be valid UTF-8 JSON.' },
        })
        return
      }
      const text = utf8.decode(Buffer.concat(chunks))
      body = JSON.parse(text)
    } catch {
      if (res.destroyed || !res.writable) return
      sendJson(res, 400, {
        error: { code: 'invalid_json', message: 'Request body must be valid UTF-8 JSON.' },
      })
      return
    }

    const controller = new AbortController()
    const server = createFalsifyServer({
      category: (category: string) => {
        controller.signal.throwIfAborted()
        return sharedCategoryRead(category, controller.signal)
      },
    })
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    })
    res.once('close', () => {
      if (!res.writableEnded) controller.abort(new Error('Client disconnected'))
      void server.close().catch(() => {})
    })
    try {
      await server.connect(transport)
      await transport.handleRequest(req, res, body)
    } catch {
      if (!controller.signal.aborted && !res.headersSent) {
        sendJson(res, 500, {
          error: { code: 'internal_error', message: 'An unexpected error occurred.' },
        })
      }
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
