import { createServer } from 'node:http'
import { performance } from 'node:perf_hooks'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import {
  createSpanId,
  createTraceId,
  emitSpan,
  isTelemetryEnabled,
  runWithTraceContext,
} from './domain/telemetry.ts'
import type { SpanAttrs, TelemetryInterface, TelemetryStatus } from './domain/telemetry.ts'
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

function safeRoute(url: string | undefined): string {
  if (
    url === '/mcp' ||
    url === '/v1/framework' ||
    url === '/v1/research-plans' ||
    url === '/v1/assessments'
  ) {
    return url
  }
  return 'other'
}

function statusFromHttp(statusCode: number, aborted: boolean): TelemetryStatus {
  if (statusCode === 429) return 'rate_limited'
  if (statusCode >= 400 || (aborted && statusCode === 0)) return 'error'
  return 'ok'
}

function emitQuickHttpSpan(
  iface: TelemetryInterface,
  route: string,
  method: string | undefined,
  statusCode: number,
  start: number,
): void {
  if (!isTelemetryEnabled()) return
  emitSpan({
    parentSpanId: null,
    durationMs: performance.now() - start,
    interface: iface,
    op: 'transport.request',
    status: statusFromHttp(statusCode, false),
    attrs: {
      route,
      method: method ?? 'UNKNOWN',
      statusCode,
      aborted: false,
    },
  })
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
    const start = isTelemetryEnabled() ? performance.now() : 0
    const route = safeRoute(req.url)
    if (
      req.headers.origin !== undefined ||
      hasDuplicateHeader(req, 'host') ||
      !isLoopbackHost(req.headers.host)
    ) {
      req.resume()
      emitQuickHttpSpan(route === '/mcp' ? 'mcp-http' : 'rest', route, req.method, 403, start)
      sendJson(res, 403, { error: { code: 'forbidden', message: 'Forbidden.' } })
      return
    }
    if (await handleRest(req, res, { read: sharedCategoryRead, limiters })) return
    if (req.url !== '/mcp') {
      req.resume()
      emitQuickHttpSpan('rest', 'other', req.method, 404, start)
      sendJson(res, 404, { error: { code: 'not_found', message: 'Not found.' } })
      return
    }

    const telemetry = isTelemetryEnabled()
    const traceId = telemetry ? createTraceId() : ''
    const spanId = telemetry ? createSpanId() : ''
    const attrs: SpanAttrs = {
      route: '/mcp',
      method: req.method ?? 'UNKNOWN',
      aborted: false,
    }
    let statusCode = 0
    let aborted = false
    let emitted = false

    const flush = (nextStatus?: number) => {
      if (!telemetry || emitted) return
      emitted = true
      const finalCode = nextStatus ?? (statusCode || (res.headersSent ? res.statusCode : 0))
      if (finalCode > 0) attrs.statusCode = finalCode
      attrs.aborted = aborted
      emitSpan({
        traceId,
        spanId,
        parentSpanId: null,
        durationMs: performance.now() - start,
        interface: 'mcp-http',
        op: 'transport.request',
        status: statusFromHttp(finalCode, aborted),
        attrs,
      })
    }

    const send = (status: number, value: unknown, headers: Record<string, string> = {}) => {
      statusCode = status
      flush(status)
      sendJson(res, status, value, headers)
    }

    try {
      if (req.method !== 'POST') {
        req.resume()
        send(
          405,
          { error: { code: 'method_not_allowed', message: 'Use POST for this route.' } },
          { allow: 'POST' },
        )
        return
      }
      const decision = limiters['/mcp']()
      if (!decision.allowed) {
        attrs.rateLimitDecision = 'rate_limited'
        attrs.retryAfterSeconds = decision.retryAfterSeconds
        req.resume()
        send(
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
      attrs.rateLimitDecision = 'allowed'
      if (
        hasDuplicateHeader(req, 'content-type') ||
        !isSupportedJsonContentType(req.headers['content-type']) ||
        !isIdentityEncoding(req.headers['content-encoding'])
      ) {
        req.resume()
        send(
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

      const controller = new AbortController()
      let mcpServer: ReturnType<typeof createFalsifyServer> | undefined
      const onClose = () => {
        if (!res.writableEnded) {
          aborted = true
          controller.abort(new Error('Client disconnected'))
        }
        void mcpServer?.close().catch(() => {})
      }
      res.once('close', onClose)

      let body: unknown
      let size = 0
      try {
        try {
          const chunks: Buffer[] = []
          for await (const chunk of req) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
            size += buf.length
            if (size > MAX_BODY_BYTES) {
              attrs.bodyBytes = size
              req.resume()
              send(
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
          attrs.bodyBytes = size
          if (controller.signal.aborted || res.destroyed || !res.writable) {
            if (!res.writableEnded) aborted = true
            return
          }
          if (size === 0) {
            send(400, {
              error: { code: 'invalid_json', message: 'Request body must be valid UTF-8 JSON.' },
            })
            return
          }
          const text = utf8.decode(Buffer.concat(chunks))
          body = JSON.parse(text)
        } catch {
          attrs.bodyBytes = size
          if (controller.signal.aborted || res.destroyed || !res.writable) {
            if (!res.writableEnded) aborted = true
            return
          }
          send(400, {
            error: { code: 'invalid_json', message: 'Request body must be valid UTF-8 JSON.' },
          })
          return
        }

        mcpServer = createFalsifyServer({
          category: (category: string) => {
            controller.signal.throwIfAborted()
            return sharedCategoryRead(category, controller.signal)
          },
        })
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        })
        try {
          await mcpServer.connect(transport)
          if (telemetry) {
            await runWithTraceContext(
              { traceId, parentSpanId: spanId, interface: 'mcp-http' },
              () => transport.handleRequest(req, res, body),
            )
          } else {
            await transport.handleRequest(req, res, body)
          }
        } catch {
          if (!controller.signal.aborted && !res.headersSent) {
            send(500, {
              error: { code: 'internal_error', message: 'An unexpected error occurred.' },
            })
          }
        }
      } finally {
        res.off('close', onClose)
      }
    } finally {
      flush()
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
