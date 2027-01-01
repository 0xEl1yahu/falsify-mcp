import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { performance } from 'node:perf_hooks'

export type TelemetryInterface = 'mcp-stdio' | 'mcp-http' | 'rest'

export type TelemetryOp =
  | 'transport.request'
  | 'domain.plan'
  | 'lootdrop.bundle'
  | 'lootdrop.html_fallback'
  | 'domain.assess'

export type TelemetryStatus = 'ok' | 'partial' | 'error' | 'rate_limited'

export type SpanError = {
  name: string
  code?: string
  detail?: string
}

export type SpanAttrs = Record<string, string | number | boolean | null | string[]>

export type SpanRecord = {
  traceId: string
  spanId: string
  parentSpanId: string | null
  ts: string
  durationMs: number
  interface: TelemetryInterface
  op: TelemetryOp
  status: TelemetryStatus
  attrs: SpanAttrs
  error?: SpanError
}

export type TraceContext = {
  traceId: string
  parentSpanId: string | null
  interface: TelemetryInterface
}

export type SpanInput = Omit<SpanRecord, 'ts' | 'attrs' | 'parentSpanId' | 'traceId' | 'spanId'> &
  Partial<Pick<SpanRecord, 'traceId' | 'spanId' | 'parentSpanId' | 'ts' | 'attrs'>>

export type SpanHandle = {
  setAttrs(attrs: SpanAttrs): void
  setStatus(status: TelemetryStatus): void
}

const MAX_ATTR_STRING_LENGTH = 160
const MAX_ATTR_ARRAY_LENGTH = 16
const MAX_ATTR_ARRAY_ITEM_LENGTH = 80
const MAX_ERROR_NAME_LENGTH = 80
const MAX_ERROR_CODE_LENGTH = 64
const MAX_ERROR_DETAIL_LENGTH = 240

const ALLOWED_ATTR_KEYS = new Set<string>([
  // transport.request
  'route',
  'tool',
  'method',
  'bodyBytes',
  'statusCode',
  'rateLimitDecision',
  'retryAfterSeconds',
  'aborted',
  // domain.plan
  'rawTermCount',
  'finalQueryCount',
  'droppedTerms',
  'droppedNameLeak',
  'droppedSpecialChar',
  'droppedDuplicate',
  'droppedOverLimit',
  'implicitNameDetected',
  // lootdrop.bundle / lootdrop.html_fallback
  'slug',
  'statsSource',
  'cacheHit',
  'deduped',
  'droppedDirtyRows',
  'freshnessGap',
  'smallSampleWarning',
  'softFailures',
  'softFailureCount',
  'truncatedFields',
  'truncatedFieldCount',
  'reason',
  'reasonCode',
  // domain.assess
  'answeredDimensions',
  'nullDimensions',
  'coveragePercent',
  'weightedScorePresent',
  'omittedCount',
  'internalNullCompliant',
  'unitCostPresent',
])

const traceStorage = new AsyncLocalStorage<TraceContext>()

function getTraceFile(): string | null {
  const raw = process.env.FALSIFY_TRACE_FILE
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
}

function clamp(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value
}

function sanitizeAttrs(attrs?: SpanAttrs): SpanAttrs {
  const out: SpanAttrs = {}
  if (!attrs || typeof attrs !== 'object') return out

  for (const [key, value] of Object.entries(attrs)) {
    if (!ALLOWED_ATTR_KEYS.has(key)) continue
    if (value === null || typeof value === 'boolean') {
      out[key] = value
    } else if (typeof value === 'number') {
      if (Number.isFinite(value)) {
        out[key] = Object.is(value, -0) ? 0 : value
      }
    } else if (typeof value === 'string') {
      out[key] = clamp(value, MAX_ATTR_STRING_LENGTH)
    } else if (Array.isArray(value)) {
      const items: string[] = []
      for (const item of value) {
        if (items.length >= MAX_ATTR_ARRAY_LENGTH) break
        if (typeof item === 'string') {
          items.push(clamp(item, MAX_ATTR_ARRAY_ITEM_LENGTH))
        }
      }
      out[key] = items
    }
  }

  return out
}

function sanitizeError(error: SpanError): SpanError {
  const name =
    typeof error.name === 'string' && error.name.length > 0
      ? clamp(error.name, MAX_ERROR_NAME_LENGTH)
      : 'Error'
  const out: SpanError = { name }
  if (typeof error.code === 'string' && error.code.length > 0) {
    out.code = clamp(error.code, MAX_ERROR_CODE_LENGTH)
  }
  if (typeof error.detail === 'string' && error.detail.length > 0) {
    out.detail = clamp(error.detail, MAX_ERROR_DETAIL_LENGTH)
  }
  return out
}

function toSpanError(error: unknown): SpanError {
  if (error instanceof Error) {
    const withCode = error as Error & { code?: unknown }
    return sanitizeError({
      name: error.name || 'Error',
      code: typeof withCode.code === 'string' ? withCode.code : undefined,
      detail: error.message || undefined,
    })
  }
  if (error && typeof error === 'object') {
    const record = error as { name?: unknown; code?: unknown; message?: unknown }
    return sanitizeError({
      name: typeof record.name === 'string' && record.name.length > 0 ? record.name : 'Error',
      code: typeof record.code === 'string' ? record.code : undefined,
      detail: typeof record.message === 'string' ? record.message : undefined,
    })
  }
  return sanitizeError({
    name: 'Error',
    detail: String(error),
  })
}

function normalizeDurationMs(durationMs: number): number {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return 0
  return Math.round(durationMs * 1000) / 1000
}

function writeJsonlLine(traceFile: string, line: string): void {
  try {
    appendFileSync(traceFile, line, 'utf8')
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? (error as { code?: unknown }).code
        : undefined
    if (code === 'ENOENT') {
      try {
        mkdirSync(dirname(traceFile), { recursive: true })
        appendFileSync(traceFile, line, 'utf8')
      } catch {
        // Never throw telemetry errors into callers.
      }
    }
  }
}

export function createTraceId(): string {
  return `tr_${randomBytes(12).toString('hex')}`
}

export function createSpanId(): string {
  return `sp_${randomBytes(8).toString('hex')}`
}

export function isTelemetryEnabled(): boolean {
  return getTraceFile() !== null
}

export function getTraceContext(): TraceContext | undefined {
  return traceStorage.getStore()
}

export function runWithTraceContext<T>(ctx: TraceContext, fn: () => T): T {
  return traceStorage.run(ctx, fn)
}

export function emitSpan(record: SpanInput): void {
  const traceFile = getTraceFile()
  if (!traceFile) return

  try {
    const ctx = traceStorage.getStore()
    const span: SpanRecord = {
      traceId: record.traceId ?? ctx?.traceId ?? createTraceId(),
      spanId: record.spanId ?? createSpanId(),
      parentSpanId:
        record.parentSpanId !== undefined ? record.parentSpanId : (ctx?.parentSpanId ?? null),
      ts: record.ts ?? new Date().toISOString(),
      durationMs: normalizeDurationMs(record.durationMs),
      interface: record.interface,
      op: record.op,
      status: record.status,
      attrs: sanitizeAttrs(record.attrs),
    }
    if (record.error) {
      span.error = sanitizeError(record.error)
    }
    writeJsonlLine(traceFile, `${JSON.stringify(span)}\n`)
  } catch {
    // Never throw telemetry errors into callers.
  }
}

export async function withSpan<T>(
  meta: { op: TelemetryOp; interface?: TelemetryInterface; attrs?: SpanAttrs },
  fn: (span: SpanHandle) => Promise<T> | T,
): Promise<T> {
  const parentCtx = traceStorage.getStore()
  const traceId = parentCtx?.traceId ?? createTraceId()
  const spanId = createSpanId()
  const parentSpanId = parentCtx?.parentSpanId ?? null
  const iface = meta.interface ?? parentCtx?.interface ?? 'rest'
  const collectedAttrs: SpanAttrs = meta.attrs ? { ...meta.attrs } : {}
  const state: { status: TelemetryStatus } = { status: 'ok' }
  let spanError: SpanError | undefined

  const handle: SpanHandle = {
    setAttrs(next: SpanAttrs): void {
      if (!next || typeof next !== 'object') return
      Object.assign(collectedAttrs, next)
    },
    setStatus(next: TelemetryStatus): void {
      state.status = next
    },
  }

  const start = performance.now()
  try {
    return await traceStorage.run({ traceId, parentSpanId: spanId, interface: iface }, () =>
      fn(handle),
    )
  } catch (error) {
    if (state.status !== 'rate_limited') {
      state.status = 'error'
    }
    spanError = toSpanError(error)
    throw error
  } finally {
    const durationMs = performance.now() - start
    emitSpan({
      traceId,
      spanId,
      parentSpanId,
      durationMs,
      interface: iface,
      op: meta.op,
      status: state.status,
      attrs: collectedAttrs,
      error: spanError,
    })
  }
}
