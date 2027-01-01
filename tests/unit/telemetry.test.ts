import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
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
import { assess, plan } from '../../src/domain/research.ts'
import { clearSiteJsonCache, readCategoryBundle } from '../../src/loot-drop/site-json.ts'
import { clearCategoryCache, readCategory } from '../../src/loot-drop/site.ts'
import { createFalsifyServer } from '../../src/mcp/mcp.ts'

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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html' },
  })
}

const VALID_COD = [
  { cause: 'Competition', percentage: 40 },
  { cause: 'No Market Need', percentage: 20 },
  { cause: 'Unit Economics', percentage: 20 },
  { cause: 'Ran Out of Cash', percentage: 20 },
]

const VALID_HTML =
  '<html><body>100 failures<br>Competition 40%<br>No Market Need 20%<br>Unit Economics 20%<br>Ran Out of Cash 20%</body></html>'

test('domain.plan records exact drop counts, stays synchronous, and leaks no sentinel text', async () => {
  await withTempDir(async (dir) => {
    const traceFile = path.join(dir, 'plan.jsonl')
    const secretIdea =
      'StealthVaultXyz automates internal payroll compliance without manual spreadsheets'
    const secretTerm = 'stealthvaultxyz payroll'
    const specialTerm = 'site:example.com'

    await withEnv(traceFile, () => {
      const spec = plan({
        idea: secretIdea,
        category: 'Developer Tools',
        terms: [
          secretTerm,
          specialTerm,
          'payroll',
          'Payroll',
          'compliance',
          'automation',
          'workflows',
          'auditing',
        ],
      })
      assert.deepEqual(spec.queries, ['payroll', 'compliance', 'automation', 'workflows'])
      assert.equal(spec.name, 'StealthVaultXyz')

      assert.throws(
        () =>
          plan({
            idea: 'StealthVaultXyz helps teams',
            category: 'StealthVaultXyz Tools',
            terms: ['payroll'],
          }),
        /Supply a generic Loot Drop product category\./,
      )
    })

    const raw = fs.readFileSync(traceFile, 'utf8')
    assert.equal(raw.includes('StealthVaultXyz'), false)
    assert.equal(raw.includes('stealthvaultxyz'), false)
    assert.equal(raw.includes(secretIdea), false)
    assert.equal(raw.includes(specialTerm), false)
    assert.equal(raw.includes('payroll'), false)

    const spans = readSpans(traceFile)
    assert.equal(spans.length, 2)

    const ok = spans[0]
    assert.equal(ok.op, 'domain.plan')
    assert.equal(ok.status, 'ok')
    assert.deepEqual(ok.attrs, {
      rawTermCount: 8,
      finalQueryCount: 4,
      droppedTerms: 4,
      droppedNameLeak: 1,
      droppedSpecialChar: 1,
      droppedDuplicate: 1,
      droppedOverLimit: 1,
      implicitNameDetected: true,
    })

    const failed = spans[1]
    assert.equal(failed.op, 'domain.plan')
    assert.equal(failed.status, 'error')
    assert.equal(failed.error?.name, 'Error')
  })
})

test('lootdrop.bundle tracks cacheHit, deduped, droppedDirtyRows, freshnessGap, softFailureCount, and truncatedFieldCount', async () => {
  await withTempDir(async (dir) => {
    const traceFile = path.join(dir, 'bundle.jsonl')
    clearSiteJsonCache()
    clearCategoryCache()

    let releaseArticles!: () => void
    const articlesGate = new Promise<void>((resolve) => {
      releaseArticles = resolve
    })

    const articlesPayload = {
      generatedAt: '2026-12-01',
      articles: {
        saas: {
          meta: {
            name: 'SaaS',
            count: 35,
            totalBurnedFormatted: '$10M',
            avgLifespan: 'x'.repeat(80), // truncated #1
            codBreakdown: VALID_COD,
          },
          foundersPlaybook: {
            redFlags: ['a', 'b', 'c', 'd', 'e'], // truncated #2 (list cap 4)
            metricsToWatch: ['m'.repeat(300)], // truncated #3 (item cap 240)
            keyTakeaways: ['k1', 'k2'],
          },
          relatedTypes: [
            { slug: 'fintech', reason: 'similar churn' },
            { slug: 's'.repeat(100), reason: 'r'.repeat(300) }, // truncated #4 (slug) + #5 (reason)
            { slug: 'devtools', reason: 'same buyer' },
            { slug: 'extra', reason: 'over cap' }, // truncated #6 (list cap 3)
          ],
        },
        'developer-tools': {
          meta: {
            name: 'Developer Tools',
            count: 100,
            codBreakdown: VALID_COD,
          },
        },
      },
    }

    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('product-type-articles.json')) {
        await articlesGate
        return jsonResponse(articlesPayload)
      }
      if (url.includes('database-stats')) {
        return jsonResponse({
          topCauses: [
            { cause: 'Competition', count: 50 },
            { cause: 'Not A Real Cause', count: 5 },
            { cause: 'No Market Need', count: -1 },
          ],
        })
      }
      if (url.includes('database-explore')) {
        return jsonResponse({ total: 120 })
      }
      throw new Error('Unexpected URL: ' + url)
    }) as typeof fetch

    await withEnv(traceFile, async () => {
      const p1 = readCategoryBundle('SaaS', { fetcher, useCache: true })
      const p2 = readCategoryBundle('Developer Tools', { fetcher, useCache: true })
      releaseArticles()
      const [b1, b2] = await Promise.all([p1, p2])
      assert.equal(b1.statsSource, 'json')
      assert.equal(b2.statsSource, 'json')
      assert.equal(b1.freshnessGap, 85)
      assert.equal(b1.smallSampleWarning, true)
      assert.equal(b2.smallSampleWarning, false)

      // Warm cache hit
      const b3 = await readCategoryBundle('SaaS', { fetcher, useCache: true })
      assert.equal(b3.statsSource, 'json')
    })

    clearSiteJsonCache()
    clearCategoryCache()

    const spans = readSpans(traceFile)
    assert.equal(spans.length, 3)

    const bySlug = spans.map((s) => s.attrs)
    const cold = bySlug.find((a) => a.slug === 'saas' && a.cacheHit === false)!
    const dedup = bySlug.find((a) => a.slug === 'developer-tools')!
    const warm = bySlug.find((a) => a.slug === 'saas' && a.cacheHit === true)!

    const coldSpan = spans.find((s) => s.attrs === cold)!
    assert.equal(coldSpan.op, 'lootdrop.bundle')
    assert.equal(coldSpan.status, 'partial')
    assert.deepEqual(cold, {
      slug: 'saas',
      statsSource: 'json',
      cacheHit: false,
      deduped: false,
      droppedDirtyRows: 2,
      freshnessGap: 85,
      smallSampleWarning: true,
      softFailureCount: 0,
      truncatedFieldCount: 6,
    })

    assert.equal(dedup.deduped, true)
    assert.equal(dedup.cacheHit, false)
    assert.equal(dedup.smallSampleWarning, false)
    assert.equal(dedup.truncatedFieldCount, 0)

    assert.equal(warm.cacheHit, true)
    assert.equal(warm.deduped, false)

    // Clean bundle with zero warnings marks status 'ok'
    const cleanTraceFile = path.join(dir, 'bundle-ok.jsonl')
    const cleanFetcher = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('product-type-articles.json')) {
        return jsonResponse({
          generatedAt: '2026-12-01',
          articles: {
            saas: { meta: { name: 'SaaS', count: 50, codBreakdown: VALID_COD } },
          },
        })
      }
      if (url.includes('database-stats')) {
        return jsonResponse({ topCauses: [{ cause: 'Competition', count: 50 }] })
      }
      if (url.includes('database-explore')) {
        return jsonResponse({ total: 55 })
      }
      throw new Error('Unexpected URL: ' + url)
    }) as typeof fetch

    await withEnv(cleanTraceFile, async () => {
      const bundle = await readCategoryBundle('SaaS', { fetcher: cleanFetcher, useCache: false })
      assert.equal(bundle.statsSource, 'json')
      assert.deepEqual(bundle.enrichmentWarnings, [])
    })
    const [cleanSpan] = readSpans(cleanTraceFile)
    assert.equal(cleanSpan.op, 'lootdrop.bundle')
    assert.equal(cleanSpan.status, 'ok')
    assert.equal(cleanSpan.attrs.softFailureCount, 0)
    assert.equal(cleanSpan.attrs.droppedDirtyRows, 0)
    assert.equal(cleanSpan.attrs.truncatedFieldCount, 0)
  })
})

test('lootdrop.html_fallback records safe reasonCode, cacheHit, deduped, and nests under lootdrop.bundle', async () => {
  await withTempDir(async (dir) => {
    const traceFile = path.join(dir, 'fallback.jsonl')
    clearSiteJsonCache()
    clearCategoryCache()

    // Verify public readCategory() still returns plain CategoryStats with no metadata leakage.
    const directStats = await readCategory('SaaS', async () => VALID_HTML, false)
    assert.equal('cacheHit' in directStats, false)
    assert.equal('deduped' in directStats, false)

    // 1. Test concurrent dedup + warm cacheHit on HTML fallback when JSON fails with HTTP 500
    let releaseHtml!: () => void
    const htmlGate = new Promise<void>((resolve) => {
      releaseHtml = resolve
    })
    let htmlCalls = 0
    const secretErrMsg = 'RAW_UPSTREAM_SECRET_TOKEN_777'

    const failingFetcher = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('product-type-articles.json')) {
        throw new Error('Loot Drop HTTP 500 ' + secretErrMsg)
      }
      if (url.includes('/deep-dive/')) {
        htmlCalls += 1
        await htmlGate
        return htmlResponse(VALID_HTML)
      }
      return jsonResponse({}, 500)
    }) as typeof fetch

    await withEnv(traceFile, async () => {
      const p1 = readCategoryBundle('SaaS', { fetcher: failingFetcher, useCache: true })
      const p2 = readCategoryBundle('SaaS', { fetcher: failingFetcher, useCache: true })
      // Give microtasks a turn so p1/p2 reach the HTML fetch
      await new Promise((resolve) => setTimeout(resolve, 15))
      releaseHtml()
      const [b1, b2] = await Promise.all([p1, p2])
      assert.equal(b1.statsSource, 'html')
      assert.equal(b2.statsSource, 'html')

      // Third call hits warm HTML cache
      const b3 = await readCategoryBundle('SaaS', { fetcher: failingFetcher, useCache: true })
      assert.equal(b3.statsSource, 'html')
    })

    assert.equal(htmlCalls, 1)
    const fallbackSpans = readSpans(traceFile)
    const htmlSpans = fallbackSpans.filter((s) => s.op === 'lootdrop.html_fallback')
    const bundleSpans = fallbackSpans.filter((s) => s.op === 'lootdrop.bundle')
    assert.equal(htmlSpans.length, 3)
    assert.equal(bundleSpans.length, 3)

    // Verify zero raw error message leakage in attrs of html_fallback
    for (const hs of htmlSpans) {
      assert.equal(hs.attrs.reasonCode, 'http_error')
      assert.equal(JSON.stringify(hs.attrs).includes(secretErrMsg), false)
      const parent = bundleSpans.find((b) => b.spanId === hs.parentSpanId)
      assert.ok(parent, 'html_fallback must nest under lootdrop.bundle')
      assert.equal(parent.traceId, hs.traceId)
      assert.equal(parent.status, 'partial')
      assert.equal(parent.attrs.statsSource, 'html')
    }

    assert.equal(
      htmlSpans.some((s) => s.attrs.cacheHit === false && s.attrs.deduped === false),
      true,
    )
    assert.equal(
      htmlSpans.some((s) => s.attrs.cacheHit === false && s.attrs.deduped === true),
      true,
    )
    assert.equal(
      htmlSpans.some((s) => s.attrs.cacheHit === true && s.attrs.deduped === false),
      true,
    )

    // 2. Test distinct reasonCode classifications: missing_slug, invalid_article, invalid_stats, timeout, aborted, json_error
    const cases: { name: string; expected: string; fetcher: typeof fetch }[] = [
      {
        name: 'missing_slug',
        expected: 'missing_slug',
        fetcher: (async (input: string | URL | Request) =>
          String(input).includes('articles.json')
            ? jsonResponse({ articles: {} })
            : htmlResponse(VALID_HTML)) as typeof fetch,
      },
      {
        name: 'invalid_article',
        expected: 'invalid_article',
        fetcher: (async (input: string | URL | Request) =>
          String(input).includes('articles.json')
            ? jsonResponse({ articles: { saas: 'not-an-object' } })
            : htmlResponse(VALID_HTML)) as typeof fetch,
      },
      {
        name: 'invalid_stats',
        expected: 'invalid_stats',
        fetcher: (async (input: string | URL | Request) =>
          String(input).includes('articles.json')
            ? jsonResponse({ articles: { saas: { meta: { count: 0, codBreakdown: [] } } } })
            : htmlResponse(VALID_HTML)) as typeof fetch,
      },
      {
        name: 'timeout',
        expected: 'timeout',
        fetcher: (async (input: string | URL | Request) => {
          if (String(input).includes('articles.json')) {
            const err = new Error('timed out')
            err.name = 'TimeoutError'
            throw err
          }
          return htmlResponse(VALID_HTML)
        }) as typeof fetch,
      },
      {
        name: 'aborted',
        expected: 'aborted',
        fetcher: (async (input: string | URL | Request) => {
          if (String(input).includes('articles.json')) {
            const err = new Error('aborted')
            err.name = 'AbortError'
            throw err
          }
          return htmlResponse(VALID_HTML)
        }) as typeof fetch,
      },
      {
        name: 'json_error',
        expected: 'json_error',
        fetcher: (async (input: string | URL | Request) =>
          String(input).includes('articles.json')
            ? new Response('{invalid-json', { status: 200 })
            : htmlResponse(VALID_HTML)) as typeof fetch,
      },
    ]

    for (const c of cases) {
      clearSiteJsonCache()
      clearCategoryCache()
      const file = path.join(dir, `reason-${c.name}.jsonl`)
      await withEnv(file, async () => {
        const bundle = await readCategoryBundle('SaaS', { fetcher: c.fetcher, useCache: false })
        assert.equal(bundle.statsSource, 'html')
      })
      const spans = readSpans(file)
      const fb = spans.find((s) => s.op === 'lootdrop.html_fallback')!
      assert.equal(fb.attrs.reasonCode, c.expected, `expected ${c.expected} for ${c.name}`)
    }

    clearSiteJsonCache()
    clearCategoryCache()
  })
})

test('domain.assess records metrics, nests child spans, and leaks zero evidence/proposal text', async () => {
  await withTempDir(async (dir) => {
    const traceFile = path.join(dir, 'assess.jsonl')
    clearSiteJsonCache()
    clearCategoryCache()

    const secretProposal = 'AcmeStealthProject999'
    const secretEvidence = 'PRIVATE_EVIDENCE_SENTINEL_888'
    const secretExcerpt =
      '100 failures\nCompetition 40%\nNo Market Need 20%\nUnit Economics 20%\nRan Out of Cash 20%'

    await withEnv(traceFile, async () => {
      const ok = await assess({
        category: 'Developer Tools',
        categoryEvidence: {
          url: 'https://www.loot-drop.io/deep-dive/developer-tools',
          excerpt: secretExcerpt,
        },
        answers: {
          'Market Crowding & Differentiation': { level: 1, evidence: secretEvidence },
          'Buyer Pain & Switching Urgency': { level: 0, evidence: secretEvidence },
        },
        unitCost: 100,
      })
      assert.equal(ok.status, 'ok')

      // Partial status when category reader fails
      const partial = await assess(
        {
          category: 'Developer Tools',
          answers: {
            'Market Crowding & Differentiation': { level: 2, evidence: secretEvidence },
          },
        },
        async () => {
          throw new Error('upstream down')
        },
      )
      assert.equal(partial.status, 'partial')

      // Error status when proposalName leaks into category
      await assert.rejects(
        () =>
          assess({
            proposalName: secretProposal,
            category: `${secretProposal} Suite`,
            answers: {},
          }),
        /Supply a generic Loot Drop product category\./,
      )
    })

    const raw = fs.readFileSync(traceFile, 'utf8')
    assert.equal(raw.includes(secretProposal), false)
    assert.equal(raw.includes(secretEvidence), false)
    assert.equal(raw.includes('100 failures'), false)

    const spans = readSpans(traceFile)
    assert.equal(spans.length, 3)

    assert.equal(spans[0].op, 'domain.assess')
    assert.equal(spans[0].status, 'ok')
    assert.deepEqual(spans[0].attrs, {
      answeredDimensions: 2,
      nullDimensions: 3,
      coveragePercent: 75,
      weightedScorePresent: false,
      omittedCount: 2,
      internalNullCompliant: true,
      unitCostPresent: true,
    })

    assert.equal(spans[1].op, 'domain.assess')
    assert.equal(spans[1].status, 'partial')
    assert.deepEqual(spans[1].attrs, {
      answeredDimensions: 1,
      nullDimensions: 4,
      coveragePercent: null,
      weightedScorePresent: false,
      omittedCount: 0,
      internalNullCompliant: true,
      unitCostPresent: false,
    })

    assert.equal(spans[2].op, 'domain.assess')
    assert.equal(spans[2].status, 'error')
  })
})

test('MCP stdio tool calls correlate transport.request with domain.plan, domain.assess, and lootdrop.bundle', async () => {
  await withTempDir(async (dir) => {
    const traceFile = path.join(dir, 'mcp-stdio.jsonl')
    clearSiteJsonCache()
    clearCategoryCache()

    const secretProposal = 'StealthMcpApp444'
    const secretEvidence = 'MCP_EVIDENCE_SECRET_555'

    const server = createFalsifyServer({
      category: (category) =>
        readCategoryBundle(category, {
          useCache: false,
          fetcher: (async (input: string | URL | Request) => {
            const url = String(input)
            if (url.includes('product-type-articles.json')) {
              return jsonResponse({
                generatedAt: '2026-12-01',
                articles: {
                  'developer-tools': {
                    meta: { name: 'Developer Tools', count: 100, codBreakdown: VALID_COD },
                  },
                },
              })
            }
            if (url.includes('database-stats')) {
              return jsonResponse({ topCauses: [{ cause: 'Competition', count: 100 }] })
            }
            return jsonResponse({ total: 105 })
          }) as typeof fetch,
        }),
    })

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'telemetry-stdio-test', version: '0.1.0' })
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])

    try {
      await withEnv(traceFile, async () => {
        const res1 = await client.callTool({
          name: 'research_idea',
          arguments: {
            idea: `${secretProposal} helps engineers test flaky CI suites`,
            category: 'Developer Tools',
            terms: ['flaky tests', `${secretProposal} ci`],
          },
        })
        assert.equal(res1.isError, undefined)

        const res2 = await client.callTool({
          name: 'score_assessment',
          arguments: {
            category: 'Developer Tools',
            answers: {
              'Market Crowding & Differentiation': { level: 1, evidence: secretEvidence },
              'Buyer Pain & Switching Urgency': { level: 0, evidence: secretEvidence },
              'Structural Unit Economics': { level: 2, evidence: secretEvidence },
            },
          },
        })
        assert.equal(res2.isError, undefined)

        // Invalid input returns isError: true and marks span status 'error'
        const resErr = await client.callTool({
          name: 'research_idea',
          arguments: {
            idea: `${secretProposal} helps`,
            category: `${secretProposal} Tools`,
            terms: ['ci'],
          },
        })
        assert.equal(resErr.isError, true)
      })
    } finally {
      await client.close().catch(() => {})
      await server.close().catch(() => {})
    }

    const raw = fs.readFileSync(traceFile, 'utf8')
    assert.equal(raw.includes(secretProposal), false)
    assert.equal(raw.includes(secretEvidence), false)

    const spans = readSpans(traceFile)
    const rootResearch = spans.find(
      (s) => s.op === 'transport.request' && s.attrs.tool === 'research_idea' && s.status === 'ok',
    )!
    assert.equal(rootResearch.interface, 'mcp-stdio')
    assert.equal(rootResearch.parentSpanId, null)

    const planChild = spans.find(
      (s) => s.op === 'domain.plan' && s.traceId === rootResearch.traceId,
    )!
    assert.equal(planChild.parentSpanId, rootResearch.spanId)
    assert.equal(planChild.attrs.droppedNameLeak, 1)

    const bundleChild1 = spans.find(
      (s) => s.op === 'lootdrop.bundle' && s.traceId === rootResearch.traceId,
    )!
    assert.equal(bundleChild1.parentSpanId, rootResearch.spanId)
    assert.equal(bundleChild1.attrs.slug, 'developer-tools')

    const rootAssess = spans.find(
      (s) => s.op === 'transport.request' && s.attrs.tool === 'score_assessment',
    )!
    assert.equal(rootAssess.interface, 'mcp-stdio')
    assert.equal(rootAssess.parentSpanId, null)

    const assessChild = spans.find(
      (s) => s.op === 'domain.assess' && s.traceId === rootAssess.traceId,
    )!
    assert.equal(assessChild.parentSpanId, rootAssess.spanId)
    assert.equal(assessChild.attrs.weightedScorePresent, true)
    assert.equal(assessChild.attrs.coveragePercent, 100)

    const bundleChild2 = spans.find(
      (s) => s.op === 'lootdrop.bundle' && s.traceId === rootAssess.traceId,
    )!
    assert.equal(bundleChild2.parentSpanId, assessChild.spanId)

    const errRoot = spans.find(
      (s) =>
        s.op === 'transport.request' && s.attrs.tool === 'research_idea' && s.status === 'error',
    )!
    assert.ok(errRoot)
  })
})

test('error paths never leak raw error.detail in lootdrop.bundle, lootdrop.html_fallback, or domain.assess', async () => {
  await withTempDir(async (dir) => {
    clearSiteJsonCache()
    clearCategoryCache()

    // 1. Primary JSON failure + htmlReader throwing secret sentinel
    const htmlErrFile = path.join(dir, 'html-err.jsonl')
    const htmlSentinel = 'SECRET_HTML_SENTINEL_123'
    await withEnv(htmlErrFile, async () => {
      await assert.rejects(
        () =>
          readCategoryBundle('SaaS', {
            useCache: false,
            fetcher: (async () => {
              throw new Error('HTTP 500 SECRET_JSON_SENTINEL_456')
            }) as typeof fetch,
            htmlReader: async () => {
              throw new Error(`HTML failed ${htmlSentinel}`)
            },
          }),
        new RegExp(htmlSentinel),
      )
    })
    const htmlErrRaw = fs.readFileSync(htmlErrFile, 'utf8')
    assert.equal(htmlErrRaw.includes(htmlSentinel), false)
    assert.equal(htmlErrRaw.includes('SECRET_JSON_SENTINEL_456'), false)
    const htmlErrSpans = readSpans(htmlErrFile)
    const fbSpan = htmlErrSpans.find((s) => s.op === 'lootdrop.html_fallback')!
    const bundleErrSpan = htmlErrSpans.find((s) => s.op === 'lootdrop.bundle')!
    assert.equal(fbSpan.status, 'error')
    assert.equal(fbSpan.error?.detail, undefined)
    assert.equal(fbSpan.error?.code, 'html_fallback_error')
    assert.equal(bundleErrSpan.status, 'error')
    assert.equal(bundleErrSpan.error?.detail, undefined)

    // 2. Mid-flight abort with secret abort reason sentinel
    const abortFile = path.join(dir, 'abort-err.jsonl')
    const abortSentinel = 'SECRET_ABORT_SENTINEL_789'
    const controller = new AbortController()
    await withEnv(abortFile, async () => {
      const promise = readCategoryBundle('SaaS', {
        useCache: false,
        signal: controller.signal,
        fetcher: (async (_input: string | URL | Request, init?: RequestInit) => {
          controller.abort(new Error(`cancelled ${abortSentinel}`))
          init?.signal?.throwIfAborted()
          return jsonResponse({ articles: {} })
        }) as typeof fetch,
      })
      await assert.rejects(() => promise, new RegExp(abortSentinel))
    })
    const abortRaw = fs.readFileSync(abortFile, 'utf8')
    assert.equal(abortRaw.includes(abortSentinel), false)
    const abortBundle = readSpans(abortFile).find((s) => s.op === 'lootdrop.bundle')!
    assert.equal(abortBundle.status, 'error')
    assert.equal(abortBundle.error?.detail, undefined)
    assert.equal(abortBundle.error?.code, 'aborted')

    // 2b. Abort with plain non-"abort" message classifies as 'aborted' via signal.aborted
    for (const [idx, reasonMsg] of ['Client disconnected', 'PLAIN_SENTINEL'].entries()) {
      const plainAbortFile = path.join(dir, `plain-abort-${idx}.jsonl`)
      const plainController = new AbortController()
      await withEnv(plainAbortFile, async () => {
        const promise = readCategoryBundle('SaaS', {
          useCache: false,
          signal: plainController.signal,
          fetcher: (async (_input: string | URL | Request, init?: RequestInit) => {
            plainController.abort(new Error(reasonMsg))
            init?.signal?.throwIfAborted()
            return jsonResponse({ articles: {} })
          }) as typeof fetch,
        })
        await assert.rejects(() => promise, new RegExp(reasonMsg))
      })
      const plainRaw = fs.readFileSync(plainAbortFile, 'utf8')
      assert.equal(plainRaw.includes(reasonMsg), false)
      const plainBundle = readSpans(plainAbortFile).find((s) => s.op === 'lootdrop.bundle')!
      assert.equal(plainBundle.status, 'error')
      assert.equal(plainBundle.error?.detail, undefined)
      assert.equal(plainBundle.error?.code, 'aborted')
    }

    // 3. MCP score_assessment with mismatched categoryEvidence.url and sentinel category
    const mismatchFile = path.join(dir, 'mismatch.jsonl')
    const catSentinel = 'sentcatmismatchedxyz'
    const server = createFalsifyServer()
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'mismatch-test', version: '0.1.0' })
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    try {
      await withEnv(mismatchFile, async () => {
        const res = await client.callTool({
          name: 'score_assessment',
          arguments: {
            category: catSentinel,
            categoryEvidence: {
              url: 'https://www.loot-drop.io/deep-dive/other-category',
              excerpt: '100 failures\nCompetition 100%',
            },
            answers: {},
          },
        })
        assert.equal(res.isError, true)
      })
    } finally {
      await client.close().catch(() => {})
      await server.close().catch(() => {})
    }
    const mismatchRaw = fs.readFileSync(mismatchFile, 'utf8')
    assert.equal(mismatchRaw.includes(catSentinel), false)
    assert.equal(mismatchRaw.includes('loot-drop.io'), false)
    const assessErr = readSpans(mismatchFile).find((s) => s.op === 'domain.assess')!
    assert.equal(assessErr.status, 'error')
    assert.equal(assessErr.error?.code, 'excerpt_url_mismatch')
    assert.equal(assessErr.error?.detail, undefined)
  })
})

test('rejected JSON article with truncated avgLifespan resets truncatedFieldCount to 0 on HTML fallback', async () => {
  await withTempDir(async (dir) => {
    const traceFile = path.join(dir, 'fallback-reset.jsonl')
    clearSiteJsonCache()
    clearCategoryCache()

    await withEnv(traceFile, async () => {
      const bundle = await readCategoryBundle('SaaS', {
        useCache: false,
        fetcher: (async (input: string | URL | Request) => {
          if (String(input).includes('product-type-articles.json')) {
            return jsonResponse({
              articles: {
                saas: {
                  meta: {
                    count: 50,
                    avgLifespan: 'x'.repeat(100), // truncated before codBreakdown fails
                    codBreakdown: [{ cause: 'Competition', percentage: 10 }], // invalid sum -> fallback
                  },
                },
              },
            })
          }
          return htmlResponse(VALID_HTML)
        }) as typeof fetch,
      })
      assert.equal(bundle.statsSource, 'html')
    })

    const spans = readSpans(traceFile)
    const bundleSpan = spans.find((s) => s.op === 'lootdrop.bundle')!
    const fallbackSpan = spans.find((s) => s.op === 'lootdrop.html_fallback')!
    assert.equal(bundleSpan.status, 'partial')
    assert.equal(bundleSpan.attrs.statsSource, 'html')
    assert.equal(bundleSpan.attrs.truncatedFieldCount, 0)
    assert.equal(fallbackSpan.attrs.reasonCode, 'invalid_stats')
  })
})
