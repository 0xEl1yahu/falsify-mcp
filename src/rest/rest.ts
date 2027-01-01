import type { IncomingMessage, ServerResponse } from 'node:http'
import { InputError, assessment, researchPlan, restFramework } from './contract.ts'
import type { Reader } from './contract.ts'
import type { Decision } from './rate-limit.ts'

export type RestLimiters = Partial<Record<'/v1/research-plans' | '/v1/assessments', () => Decision>>

const MAX_BODY_BYTES = 1_000_000
const utf8 = new TextDecoder('utf-8', { fatal: true })

export function createDedupeReader(read: Reader): Reader {
  const inFlight = new Map<string, Promise<unknown>>()
  const call = read as (category: string) => Promise<unknown>
  return ((category: string) => {
    const key = category.trim().toLowerCase()
    const pending = inFlight.get(key)
    if (pending) return pending
    const promise = Promise.resolve()
      .then(() => call(category))
      .finally(() => {
        inFlight.delete(key)
      })
    inFlight.set(key, promise)
    return promise
  }) as Reader
}

export function sendJson(
  res: ServerResponse,
  status: number,
  value: unknown,
  headers: Record<string, string> = {},
): void {
  if (res.headersSent || res.writableEnded || res.destroyed || !res.writable) return
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    ...headers,
  })
  res.end(JSON.stringify(value))
}

function sendMethodNotAllowed(res: ServerResponse, allow: string): void {
  sendJson(
    res,
    405,
    { error: { code: 'method_not_allowed', message: `Use ${allow} for this route.` } },
    { allow },
  )
}

function isSupportedJsonContentType(header: string | undefined): boolean {
  if (!header) return false
  const [rawType, ...params] = header.split(';')
  if (rawType.trim().toLowerCase() !== 'application/json') return false
  for (const param of params) {
    const [key, rawValue] = param.split('=')
    if (!key) continue
    if (key.trim().toLowerCase() === 'charset') {
      const value = (rawValue ?? '').trim().replace(/^"|"$/g, '').toLowerCase()
      if (value !== 'utf-8') return false
    }
  }
  return true
}

function isIdentityEncoding(header: string | undefined): boolean {
  if (!header) return true
  return header.trim().toLowerCase() === 'identity'
}

export async function serveJson(
  req: IncomingMessage,
  res: ServerResponse,
  run: (body: unknown) => Promise<unknown>,
): Promise<void> {
  if (
    !isSupportedJsonContentType(req.headers['content-type']) ||
    !isIdentityEncoding(req.headers['content-encoding'])
  ) {
    req.resume()
    sendJson(res, 415, {
      error: {
        code: 'unsupported_media_type',
        message: 'Use UTF-8 application/json without content encoding.',
      },
    })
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
        error: { code: 'invalid_json', message: 'Request body must be valid JSON.' },
      })
      return
    }
    const text = utf8.decode(Buffer.concat(chunks))
    body = JSON.parse(text)
  } catch {
    sendJson(res, 400, {
      error: { code: 'invalid_json', message: 'Request body must be valid UTF-8 JSON.' },
    })
    return
  }

  try {
    const result = await run(body)
    sendJson(res, 200, result)
  } catch (err) {
    if (err instanceof InputError) {
      sendJson(res, 422, {
        error: {
          code: 'invalid_input',
          message: err.message,
          issues: err.issues,
        },
      })
      return
    }
    sendJson(res, 500, {
      error: {
        code: 'internal_error',
        message: 'An unexpected error occurred.',
      },
    })
  }
}

function checkRateLimit(req: IncomingMessage, res: ServerResponse, take?: () => Decision): boolean {
  if (!take) return true
  const decision = take()
  if (decision.allowed) return true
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
  return false
}

export async function handleRest(
  req: IncomingMessage,
  res: ServerResponse,
  options: { read?: Reader; limiters?: RestLimiters } = {},
): Promise<boolean> {
  if (req.url === '/v1/framework') {
    if (req.method !== 'GET') {
      sendMethodNotAllowed(res, 'GET')
      return true
    }
    sendJson(res, 200, restFramework)
    return true
  }
  if (req.url === '/v1/research-plans') {
    if (req.method !== 'POST') {
      sendMethodNotAllowed(res, 'POST')
      return true
    }
    if (!checkRateLimit(req, res, options.limiters?.['/v1/research-plans'])) return true
    await serveJson(req, res, (body) => researchPlan(body, options.read))
    return true
  }
  if (req.url === '/v1/assessments') {
    if (req.method !== 'POST') {
      sendMethodNotAllowed(res, 'POST')
      return true
    }
    if (!checkRateLimit(req, res, options.limiters?.['/v1/assessments'])) return true
    await serveJson(req, res, (body) => assessment(body, options.read))
    return true
  }
  return false
}
