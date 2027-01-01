import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createSpanId,
  createTraceId,
  emitSpan,
  getTraceContext,
  isTelemetryEnabled,
  runWithTraceContext,
  withSpan,
} from '../../src/domain/telemetry.ts'
import type { SpanRecord } from '../../src/domain/telemetry.ts'

async function withEnv(value: string | undefined, fn: () => Promise<void> | void): Promise<void> {
  const prev = process.env.FALSIFY_TRACE_FILE
  if (value === undefined) {
    delete process.env.FALSIFY_TRACE_FILE
  } else {
    process.env.FALSIFY_TRACE_FILE = value
  }
  try {
    await fn()
  } finally {
    if (prev === undefined) {
      delete process.env.FALSIFY_TRACE_FILE
    } else {
      process.env.FALSIFY_TRACE_FILE = prev
    }
  }
}

function readSpans(file: string): SpanRecord[] {
  const content = fs.readFileSync(file, 'utf8').trim()
  if (!content) return []
  return content.split('\n').map((line) => JSON.parse(line) as SpanRecord)
}

function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'falsify-telemetry-'))
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      fs.rmSync(dir, { recursive: true, force: true })
    })
}

test('ID generators emit prefixed unique IDs', () => {
  const t1 = createTraceId()
  const t2 = createTraceId()
  const s1 = createSpanId()
  const s2 = createSpanId()

  assert.match(t1, /^tr_[0-9a-f]+$/)
  assert.match(s1, /^sp_[0-9a-f]+$/)
  assert.notEqual(t1, t2)
  assert.notEqual(s1, s2)
})

test('telemetry is off by default and performs zero file I/O when unset or whitespace', async () => {
  await withTempDir(async (dir) => {
    const missingDir = path.join(dir, 'should-not-exist')
    const missingFile = path.join(missingDir, 'trace.jsonl')

    for (const envVal of [undefined, '', '   \t\n  ']) {
      await withEnv(envVal, async () => {
        assert.equal(isTelemetryEnabled(), false)
        emitSpan({
          durationMs: 12,
          interface: 'rest',
          op: 'domain.plan',
          status: 'ok',
          attrs: { rawTermCount: 3 },
        })
        const value = await withSpan({ op: 'domain.plan', interface: 'rest' }, () => 'ok-value')
        assert.equal(value, 'ok-value')

        const boom = new Error('boom')
        await assert.rejects(
          () =>
            withSpan({ op: 'domain.assess', interface: 'mcp-stdio' }, () => {
              throw boom
            }),
          (err) => err === boom,
        )
      })
    }

    assert.equal(fs.existsSync(missingDir), false)
    assert.equal(fs.existsSync(missingFile), false)
  })
})

test('emits valid JSONL with ISO timestamp, non-negative durationMs, and nested AsyncLocalStorage context', async () => {
  await withTempDir(async (dir) => {
    const traceFile = path.join(dir, 'nested', 'spans', 'trace.jsonl')

    await withEnv(traceFile, async () => {
      assert.equal(isTelemetryEnabled(), true)

      await runWithTraceContext(
        { traceId: 'tr_custom001', parentSpanId: null, interface: 'rest' },
        async () => {
          const result = await withSpan(
            { op: 'transport.request', attrs: { route: '/v1/research', method: 'POST' } },
            async (parent) => {
              const innerCtx = getTraceContext()
              assert.equal(innerCtx?.traceId, 'tr_custom001')
              assert.match(innerCtx?.parentSpanId ?? '', /^sp_[0-9a-f]+$/)
              assert.equal(innerCtx?.interface, 'rest')

              const childVal = await withSpan({ op: 'lootdrop.bundle' }, async (child) => {
                await Promise.resolve()
                child.setStatus('partial')
                child.setAttrs({
                  slug: 'saas',
                  statsSource: 'json',
                  cacheHit: false,
                  deduped: true,
                  softFailures: ['articles_timeout'],
                })
                return 42
              })

              parent.setAttrs({ statusCode: 200, bodyBytes: 128 })
              return childVal
            },
          )
          assert.equal(result, 42)
        },
      )
    })

    assert.equal(fs.existsSync(traceFile), true)
    const spans = readSpans(traceFile)
    assert.equal(spans.length, 2)

    const [child, parent] = spans
    assert.equal(parent.op, 'transport.request')
    assert.equal(parent.interface, 'rest')
    assert.equal(parent.status, 'ok')
    assert.equal(parent.traceId, 'tr_custom001')
    assert.equal(parent.parentSpanId, null)
    assert.match(parent.spanId, /^sp_[0-9a-f]+$/)
    assert.equal(Number.isNaN(Date.parse(parent.ts)), false)
    assert.equal(new Date(parent.ts).toISOString(), parent.ts)
    assert.equal(Number.isFinite(parent.durationMs) && parent.durationMs >= 0, true)
    assert.deepEqual(parent.attrs, {
      route: '/v1/research',
      method: 'POST',
      statusCode: 200,
      bodyBytes: 128,
    })
    assert.equal(parent.error, undefined)

    assert.equal(child.op, 'lootdrop.bundle')
    assert.equal(child.interface, 'rest')
    assert.equal(child.status, 'partial')
    assert.equal(child.traceId, parent.traceId)
    assert.equal(child.parentSpanId, parent.spanId)
    assert.notEqual(child.spanId, parent.spanId)
    assert.equal(Number.isFinite(child.durationMs) && child.durationMs >= 0, true)
    assert.deepEqual(child.attrs, {
      slug: 'saas',
      statsSource: 'json',
      cacheHit: false,
      deduped: true,
      softFailures: ['articles_timeout'],
    })
  })
})

test('allowlist strips sensitive/unknown keys, drops non-finite numbers, and clamps strings/arrays/errors', async () => {
  await withTempDir(async (dir) => {
    const traceFile = path.join(dir, 'trace.jsonl')

    await withEnv(traceFile, () => {
      emitSpan({
        durationMs: -5,
        interface: 'mcp-http',
        op: 'domain.assess',
        status: 'error',
        attrs: {
          // Allowed keys
          answeredDimensions: 5,
          nullDimensions: 1,
          coveragePercent: -0,
          weightedScorePresent: true,
          omittedCount: 0,
          internalNullCompliant: true,
          unitCostPresent: false,
          route: 'r'.repeat(250),
          softFailures: Array.from({ length: 25 }, (_, i) => `${i}-${'x'.repeat(100)}`),
          // Non-finite numbers (must be dropped)
          bodyBytes: Number.NaN,
          statusCode: Number.POSITIVE_INFINITY,
          retryAfterSeconds: Number.NEGATIVE_INFINITY,
          // Forbidden / unknown keys (must be stripped)
          idea: 'secret startup idea',
          proposalName: 'AcmeStealth',
          evidence: 'raw evidence text',
          excerpt: 'quoted excerpt',
          body: '{"raw":true}',
          text: 'raw text',
          prompt: 'raw prompt',
          secretKey: 'sk-123456',
          tool: 'research_idea',
        },
        error: {
          name: 'E'.repeat(120),
          code: 'C'.repeat(100),
          detail: 'D'.repeat(300),
        },
      })
    })

    const [span] = readSpans(traceFile)
    assert.equal(span.durationMs, 0)
    assert.equal(span.attrs.answeredDimensions, 5)
    assert.equal(span.attrs.nullDimensions, 1)
    assert.equal(Object.is(span.attrs.coveragePercent, 0), true)
    assert.equal(span.attrs.weightedScorePresent, true)
    assert.equal(span.attrs.omittedCount, 0)
    assert.equal(span.attrs.internalNullCompliant, true)
    assert.equal(span.attrs.unitCostPresent, false)
    assert.equal(span.attrs.tool, 'research_idea')
    assert.equal(typeof span.attrs.route, 'string')
    assert.equal((span.attrs.route as string).length, 160)

    const softFailures = span.attrs.softFailures as string[]
    assert.equal(softFailures.length, 16)
    assert.equal(softFailures[0].length, 80)

    for (const forbidden of [
      'bodyBytes',
      'statusCode',
      'retryAfterSeconds',
      'idea',
      'proposalName',
      'evidence',
      'excerpt',
      'body',
      'text',
      'prompt',
      'secretKey',
    ]) {
      assert.equal(forbidden in span.attrs, false, `expected ${forbidden} to be stripped`)
    }

    assert.equal(span.error?.name.length, 80)
    assert.equal(span.error?.code?.length, 64)
    assert.equal(span.error?.detail?.length, 240)
  })
})

test('unwritable trace path never throws or rejects', async () => {
  await withEnv('/dev/null/impossible/trace.jsonl', async () => {
    assert.equal(isTelemetryEnabled(), true)

    assert.doesNotThrow(() => {
      emitSpan({
        durationMs: 3,
        interface: 'rest',
        op: 'lootdrop.html_fallback',
        status: 'partial',
        attrs: { reason: 'json_error', reasonCode: 'bad_json', cacheHit: false, deduped: false },
      })
    })

    const value = await withSpan({ op: 'domain.plan', interface: 'rest' }, () => 'still-works')
    assert.equal(value, 'still-works')
  })
})

test('sync and async withSpan preserve thrown errors identically and record error metadata', async () => {
  await withTempDir(async (dir) => {
    const traceFile = path.join(dir, 'errors.jsonl')

    await withEnv(traceFile, async () => {
      const syncErr = Object.assign(new TypeError('bad input'), { code: 'ERR_BAD_INPUT' })
      await assert.rejects(
        () =>
          withSpan({ op: 'domain.plan', interface: 'mcp-stdio' }, (span) => {
            span.setAttrs({ rawTermCount: 4, droppedTerms: 1, droppedNameLeak: 1 })
            throw syncErr
          }),
        (err) => err === syncErr,
      )

      const asyncErr = new Error('upstream 429')
      await assert.rejects(
        () =>
          withSpan({ op: 'lootdrop.bundle', interface: 'rest' }, async (span) => {
            await Promise.resolve()
            span.setStatus('rate_limited')
            throw asyncErr
          }),
        (err) => err === asyncErr,
      )
    })

    const spans = readSpans(traceFile)
    assert.equal(spans.length, 2)

    assert.equal(spans[0].op, 'domain.plan')
    assert.equal(spans[0].interface, 'mcp-stdio')
    assert.equal(spans[0].status, 'error')
    assert.deepEqual(spans[0].attrs, { rawTermCount: 4, droppedTerms: 1, droppedNameLeak: 1 })
    assert.deepEqual(spans[0].error, {
      name: 'TypeError',
      code: 'ERR_BAD_INPUT',
      detail: 'bad input',
    })

    assert.equal(spans[1].op, 'lootdrop.bundle')
    assert.equal(spans[1].interface, 'rest')
    assert.equal(spans[1].status, 'rate_limited')
    assert.deepEqual(spans[1].error, {
      name: 'Error',
      detail: 'upstream 429',
    })
  })
})

test('throwing error getters and Symbol.toPrimitive never replace caller errors', async () => {
  await withTempDir(async (dir) => {
    const traceFile = path.join(dir, 'throwing-errors.jsonl')
    let getterHits = 0

    const hostileErr = new Error('original')
    Object.defineProperty(hostileErr, 'code', {
      get() {
        getterHits += 1
        throw new Error('code getter exploded')
      },
    })
    Object.defineProperty(hostileErr, 'message', {
      get() {
        getterHits += 1
        throw new Error('message getter exploded')
      },
    })

    const hostilePrimitive = Object.create(null) as Record<symbol, () => never>
    hostilePrimitive[Symbol.toPrimitive] = () => {
      getterHits += 1
      throw new Error('toPrimitive exploded')
    }

    // Disabled: toSpanError is skipped entirely.
    await withEnv(undefined, async () => {
      await assert.rejects(
        () =>
          withSpan({ op: 'domain.plan', interface: 'rest' }, () => {
            throw hostileErr
          }),
        (err) => err === hostileErr,
      )
      await assert.rejects(
        () =>
          withSpan({ op: 'domain.plan', interface: 'rest' }, () => {
            throw hostilePrimitive
          }),
        (err) => err === hostilePrimitive,
      )
    })
    assert.equal(getterHits, 0)

    // Enabled: toSpanError catches getter/conversion errors and falls back to { name: 'Error' }.
    await withEnv(traceFile, async () => {
      await assert.rejects(
        () =>
          withSpan({ op: 'domain.plan', interface: 'rest' }, () => {
            throw hostileErr
          }),
        (err) => err === hostileErr,
      )
      await assert.rejects(
        () =>
          withSpan({ op: 'domain.assess', interface: 'rest' }, () => {
            throw hostilePrimitive
          }),
        (err) => err === hostilePrimitive,
      )
    })
    assert.equal(getterHits > 0, true)

    const spans = readSpans(traceFile)
    assert.equal(spans.length, 2)
    assert.deepEqual(spans[0].error, { name: 'Error' })
    assert.deepEqual(spans[1].error, { name: 'Error' })
  })
})

test('throwing attr getters and __proto__ properties never throw into callers or invoke disallowed getters', async () => {
  await withTempDir(async (dir) => {
    const traceFile = path.join(dir, 'hostile-attrs.jsonl')
    let disallowedGetterHits = 0

    const hostileMetaAttrs = Object.create(null) as Record<string, unknown>
    Object.defineProperty(hostileMetaAttrs, 'route', {
      enumerable: true,
      get() {
        throw new Error('route getter exploded')
      },
    })
    Object.defineProperty(hostileMetaAttrs, 'idea', {
      enumerable: true,
      get() {
        disallowedGetterHits += 1
        throw new Error('disallowed getter exploded')
      },
    })
    Object.defineProperty(hostileMetaAttrs, '__proto__', {
      enumerable: true,
      value: { polluted: true },
    })

    const hostileSetAttrs = {} as Record<string, unknown>
    Object.defineProperty(hostileSetAttrs, 'slug', {
      enumerable: true,
      get() {
        throw new Error('slug getter exploded')
      },
    })
    Object.defineProperty(hostileSetAttrs, 'proposalName', {
      enumerable: true,
      get() {
        disallowedGetterHits += 1
        return 'SecretName'
      },
    })

    await withEnv(traceFile, async () => {
      const value = await withSpan(
        {
          op: 'lootdrop.bundle',
          interface: 'rest',
          attrs: hostileMetaAttrs as never,
        },
        (span) => {
          span.setAttrs(hostileSetAttrs as never)
          span.setAttrs({ cacheHit: true })
          return 'ok'
        },
      )
      assert.equal(value, 'ok')
    })

    assert.equal(disallowedGetterHits, 0)
    const [span] = readSpans(traceFile)
    assert.equal(span.attrs.cacheHit, true)
    assert.equal('polluted' in ({} as Record<string, unknown>), false)
    assert.equal('idea' in span.attrs, false)
    assert.equal('proposalName' in span.attrs, false)
  })
})

test('sanitizeAttrs bounds array scanning on huge sparse and non-string arrays', async () => {
  await withTempDir(async (dir) => {
    const traceFile = path.join(dir, 'sparse-array.jsonl')
    const sparse: unknown[] = []
    sparse[0] = 'first'
    sparse[100_000] = 'too-far'
    let tailAccessed = false
    Object.defineProperty(sparse, 64, {
      get() {
        tailAccessed = true
        return 'past-scan-limit'
      },
    })

    await withEnv(traceFile, () => {
      emitSpan({
        durationMs: 1,
        interface: 'rest',
        op: 'lootdrop.bundle',
        status: 'ok',
        attrs: {
          softFailures: sparse as string[],
        },
      })
    })

    assert.equal(tailAccessed, false)
    const [span] = readSpans(traceFile)
    assert.deepEqual(span.attrs.softFailures, ['first'])
  })
})
