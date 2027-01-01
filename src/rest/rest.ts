import type { IncomingMessage, ServerResponse } from 'node:http'
import { performance } from 'node:perf_hooks'
import {
  createSpanId,
  createTraceId,
  emitSpan,
  getTraceContext,
  isTelemetryEnabled,
  runWithTraceContext,
} from '../domain/telemetry.ts'
import type { SpanAttrs, TelemetryStatus } from '../domain/telemetry.ts'
import type { CategoryBundle, CategoryStats } from '../domain/types.ts'
import { readCategoryBundle } from '../loot-drop/site-json.ts'
import { categoryUrl } from '../loot-drop/site.ts'
import { InputError, assessment, researchPlan, restFramework } from './contract.ts'
import type { Reader } from './contract.ts'
import type { Decision } from './rate-limit.ts'

export type RestLimiters = Partial<Record<'/v1/research-plans' | '/v1/assessments', () => Decision>>

const MAX_BODY_BYTES = 1_000_000
const utf8 = new TextDecoder('utf-8', { fatal: true })

interface InFlightEntry<T> {
  promise: Promise<T>
  controller: AbortController
  active: number
  settled: boolean
}

function dedupeKey(category: string): string {
  try {
    return categoryUrl(category)
  } catch {
    return category.trim().toLowerCase()
  }
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new Error('Request aborted')
}

function raceWithSignal<T>(
  entry: InFlightEntry<T>,
  key: string,
  inFlight: Map<string, InFlightEntry<T>>,
  signal?: AbortSignal,
): Promise<T> {
  entry.active += 1
  if (!signal) {
    return entry.promise.then(
      (value) => {
        entry.active -= 1
        return value
      },
      (err: unknown) => {
        entry.active -= 1
        throw err
      },
    )
  }
  return new Promise<T>((resolve, reject) => {
    let done = false
    const onAbort = () => {
      if (done) return
      done = true
      entry.active -= 1
      const reason = abortReason(signal)
      if (!entry.settled && entry.active === 0) {
        if (inFlight.get(key) === entry) inFlight.delete(key)
        entry.controller.abort(reason)
      }
      reject(reason)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    entry.promise.then(
      (value) => {
        if (done) return
        done = true
        signal.removeEventListener('abort', onAbort)
        entry.active -= 1
        resolve(value)
      },
      (err: unknown) => {
        if (done) return
        done = true
        signal.removeEventListener('abort', onAbort)
        entry.active -= 1
        reject(err)
      },
    )
  })
}

export function createDedupeReader<T extends CategoryBundle | CategoryStats>(
  read: (category: string, signal?: AbortSignal) => Promise<T>,
): (category: string, signal?: AbortSignal) => Promise<T>
export function createDedupeReader(read: Reader): Reader
export function createDedupeReader(
  read: (category: string, signal?: AbortSignal) => Promise<unknown>,
): (category: string, signal?: AbortSignal) => Promise<unknown> {
  const inFlight = new Map<string, InFlightEntry<unknown>>()
  return (category: string, signal?: AbortSignal) => {
    if (signal?.aborted) {
      return Promise.reject(abortReason(signal))
    }
    const key = dedupeKey(category)
    const pending = inFlight.get(key)
    if (pending) return raceWithSignal(pending, key, inFlight, signal)
    const controller = new AbortController()
    const promise = Promise.resolve().then(() => {
      controller.signal.throwIfAborted()
      return read(category, controller.signal)
    })
    const entry: InFlightEntry<unknown> = {
      promise,
      controller,
      active: 0,
      settled: false,
    }
    inFlight.set(key, entry)
    const cleanup = () => {
      entry.settled = true
      if (inFlight.get(key) === entry) inFlight.delete(key)
    }
    promise.then(cleanup, cleanup)
    return raceWithSignal(entry, key, inFlight, signal)
  }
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

export function hasDuplicateHeader(req: IncomingMessage, name: string): boolean {
  const target = name.toLowerCase()
  let count = 0
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (req.rawHeaders[i].toLowerCase() === target) {
      count += 1
      if (count > 1) return true
    }
  }
  return false
}

export function isSupportedJsonContentType(header: string | undefined): boolean {
  if (!header) return false
  const [rawType, ...params] = header.split(';')
  if (rawType.trim().toLowerCase() !== 'application/json') return false
  let seenCharset = false
  for (const param of params) {
    const trimmed = param.trim()
    if (!trimmed) return false
    const parts = trimmed.split('=')
    if (parts.length !== 2) return false
    const key = parts[0].trim().toLowerCase()
    const rawValue = parts[1].trim()
    if (!key || !rawValue) return false
    let value = rawValue
    if (rawValue.startsWith('"') || rawValue.endsWith('"')) {
      if (rawValue.length < 2 || !rawValue.startsWith('"') || !rawValue.endsWith('"')) {
        return false
      }
      value = rawValue.slice(1, -1)
      if (value.includes('"')) return false
    }
    if (key === 'charset') {
      if (seenCharset) return false
      seenCharset = true
      if (value.toLowerCase() !== 'utf-8') return false
    }
  }
  return true
}

export function isIdentityEncoding(header: string | undefined): boolean {
  if (!header) return true
  return header.trim().toLowerCase() === 'identity'
}

interface RequestSpanHooks {
  onBodyBytes?: (bytes: number) => void
  onAborted?: () => void
  onBeforeSend?: (status: number) => void
}

async function serveJsonInternal(
  req: IncomingMessage,
  res: ServerResponse,
  run: (body: unknown, signal: AbortSignal) => Promise<unknown>,
  hooks?: RequestSpanHooks,
): Promise<void> {
  const send = (status: number, value: unknown, headers: Record<string, string> = {}): void => {
    hooks?.onBeforeSend?.(status)
    sendJson(res, status, value, headers)
  }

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
  const onClose = () => {
    if (!res.writableEnded) {
      hooks?.onAborted?.()
      controller.abort(new Error('Client disconnected'))
    }
  }
  res.on('close', onClose)

  try {
    let body: unknown
    let size = 0
    try {
      const chunks: Buffer[] = []
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += buf.length
        if (size > MAX_BODY_BYTES) {
          hooks?.onBodyBytes?.(size)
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
      hooks?.onBodyBytes?.(size)
      if (controller.signal.aborted || res.destroyed || !res.writable) return
      if (size === 0) {
        send(400, {
          error: { code: 'invalid_json', message: 'Request body must be valid JSON.' },
        })
        return
      }
      const text = utf8.decode(Buffer.concat(chunks))
      body = JSON.parse(text)
    } catch {
      hooks?.onBodyBytes?.(size)
      if (controller.signal.aborted || res.destroyed || !res.writable) return
      send(400, {
        error: { code: 'invalid_json', message: 'Request body must be valid UTF-8 JSON.' },
      })
      return
    }

    try {
      const result = await run(body, controller.signal)
      if (controller.signal.aborted || res.destroyed || !res.writable) return
      send(200, result)
    } catch (err) {
      if (controller.signal.aborted || res.destroyed || !res.writable) return
      if (err instanceof InputError) {
        send(422, {
          error: {
            code: 'invalid_input',
            message: err.message,
            issues: err.issues,
          },
        })
        return
      }
      send(500, {
        error: {
          code: 'internal_error',
          message: 'An unexpected error occurred.',
        },
      })
    }
  } finally {
    res.off('close', onClose)
  }
}

export async function serveJson(
  req: IncomingMessage,
  res: ServerResponse,
  run: (body: unknown, signal: AbortSignal) => Promise<unknown>,
): Promise<void> {
  return serveJsonInternal(req, res, run)
}

function wrapReader(read: Reader | undefined, signal: AbortSignal): Reader {
  return ((category: string) => {
    signal.throwIfAborted()
    if (read) {
      return (read as (cat: string, sig?: AbortSignal) => Promise<unknown>)(category, signal)
    }
    return readCategoryBundle(category, { signal })
  }) as Reader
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

function statusFromHttp(statusCode: number, aborted: boolean): TelemetryStatus {
  if (statusCode === 429) return 'rate_limited'
  if (statusCode >= 400 || (aborted && statusCode === 0)) return 'error'
  return 'ok'
}

export async function handleRest(
  req: IncomingMessage,
  res: ServerResponse,
  options: { read?: Reader; limiters?: RestLimiters } = {},
): Promise<boolean> {
  const route =
    req.url === '/v1/framework' || req.url === '/v1/research-plans' || req.url === '/v1/assessments'
      ? req.url
      : null
  if (!route) return false

  if (!isTelemetryEnabled()) {
    if (route === '/v1/framework') {
      if (req.method !== 'GET') {
        sendMethodNotAllowed(res, 'GET')
        return true
      }
      sendJson(res, 200, restFramework)
      return true
    }
    if (req.method !== 'POST') {
      sendMethodNotAllowed(res, 'POST')
      return true
    }
    if (!checkRateLimit(req, res, options.limiters?.[route])) return true
    await serveJsonInternal(req, res, (body, signal) =>
      route === '/v1/research-plans'
        ? researchPlan(body, wrapReader(options.read, signal))
        : assessment(body, wrapReader(options.read, signal)),
    )
    return true
  }

  const parentCtx = getTraceContext()
  const traceId = parentCtx?.traceId ?? createTraceId()
  const parentSpanId = parentCtx?.parentSpanId ?? null
  const iface = parentCtx?.interface ?? 'rest'
  const spanId = createSpanId()
  const start = performance.now()
  const attrs: SpanAttrs = {
    route,
    method: req.method ?? 'UNKNOWN',
    aborted: false,
  }
  let statusCode = 0
  let aborted = false
  let emitted = false

  const flush = (nextStatus?: number) => {
    if (emitted) return
    emitted = true
    const finalCode = nextStatus ?? (statusCode || (res.headersSent ? res.statusCode : 0))
    if (finalCode > 0) attrs.statusCode = finalCode
    attrs.aborted = aborted
    emitSpan({
      traceId,
      spanId,
      parentSpanId,
      durationMs: performance.now() - start,
      interface: iface,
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
    if (route === '/v1/framework') {
      if (req.method !== 'GET') {
        send(
          405,
          { error: { code: 'method_not_allowed', message: 'Use GET for this route.' } },
          { allow: 'GET' },
        )
        return true
      }
      send(200, restFramework)
      return true
    }

    if (req.method !== 'POST') {
      send(
        405,
        { error: { code: 'method_not_allowed', message: 'Use POST for this route.' } },
        { allow: 'POST' },
      )
      return true
    }

    const take = options.limiters?.[route]
    if (take) {
      const decision = take()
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
        return true
      }
      attrs.rateLimitDecision = 'allowed'
    }

    await runWithTraceContext({ traceId, parentSpanId: spanId, interface: iface }, () =>
      serveJsonInternal(
        req,
        res,
        (body, signal) =>
          route === '/v1/research-plans'
            ? researchPlan(body, wrapReader(options.read, signal))
            : assessment(body, wrapReader(options.read, signal)),
        {
          onBodyBytes(bytes) {
            attrs.bodyBytes = bytes
          },
          onAborted() {
            aborted = true
          },
          onBeforeSend(status) {
            statusCode = status
            flush(status)
          },
        },
      ),
    )
    return true
  } finally {
    flush()
  }
}
