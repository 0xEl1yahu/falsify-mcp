import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import { createServer, get, request as httpRequest } from 'node:http'
import { createConnection } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import type { TestContext } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {
  createDedupeReader,
  handleRest,
  isIdentityEncoding,
  isSupportedJsonContentType,
  sendJson,
  serveJson,
} from '../../src/rest/rest.ts'
import { createLimiter } from '../../src/rest/rate-limit.ts'
import { REST_NEXT_STEP, dimensionIds } from '../../src/rest/contract.ts'
import type { DimensionId } from '../../src/rest/contract.ts'
import type { SpanRecord } from '../../src/domain/telemetry.ts'
import { PREBUILD_DIMENSIONS } from '../../src/domain/types.ts'

// Use the real entry point so the shared access checks run before your route.
async function startListener(t: TestContext, extraEnv: Record<string, string | undefined> = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env, PORT: '0' }
  delete env.FALSIFY_TRACE_FILE
  for (const [k, v] of Object.entries(extraEnv)) {
    if (v === undefined) delete env[k]
    else env[k] = v
  }
  const child = spawn(process.execPath, ['server.mjs', '--http'], {
    env,
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  const lines = createInterface({ input: child.stderr })
  t.after(() => {
    lines.close()
    child.kill()
  })
  const timeout = AbortSignal.timeout(10_000)
  timeout.addEventListener('abort', () => child.kill(), { once: true })
  const diagnostics = []
  for await (const line of lines) {
    if (line.startsWith('http://127.0.0.1:')) return new URL(line).origin
    diagnostics.push(line)
  }
  assert.fail(
    timeout.aborted ? 'Startup timed out' : 'Server exited early. ' + diagnostics.join('\n'),
  )
}

test('framework uses local guards and returns five dimensions', async (t) => {
  const origin = await startListener(t)
  const url = origin + '/v1/framework'
  const response = await fetch(url)
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const body = (await response.json()) as Record<string, unknown>
  assert.deepEqual(Object.keys(body), [
    'market_crowding',
    'buyer_pain',
    'unit_economics',
    'feasibility',
    'regulatory',
  ])

  const wrongMethod = await fetch(url, { method: 'POST' })
  assert.equal(wrongMethod.status, 405)
  assert.equal(wrongMethod.headers.get('allow'), 'GET')
  assert.equal((await fetch(url, { headers: { Origin: 'https://example.invalid' } })).status, 403)
  const foreign = get(url, { headers: { Host: 'example.invalid' } })
  const [blocked] = await once(foreign, 'response')
  blocked.resume()
  assert.equal(blocked.statusCode, 403)
  assert.equal((await fetch(origin + '/v1/unknown')).status, 404)
  assert.equal((await fetch(origin + '/v1/framework/')).status, 404)
  assert.equal((await fetch(origin + '/v1/framework?x=1')).status, 404)
  assert.equal((await fetch(origin + '/v2/framework')).status, 404)
})

test('JSON boundary counts bytes', async (t) => {
  const server = createServer((req, res) => {
    void serveJson(req, res, async (body) => ({ ok: true, size: JSON.stringify(body).length }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const addr = server.address()
  assert(addr && typeof addr === 'object')
  const url = `http://127.0.0.1:${addr.port}/echo`

  const prefix = '{"s":"'
  const suffix = '"}'
  const exact = prefix + 'a'.repeat(1_000_000 - prefix.length - suffix.length) + suffix
  assert.equal(Buffer.byteLength(exact, 'utf8'), 1_000_000)
  const okRes = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: exact,
  })
  assert.equal(okRes.status, 200)

  // Multibyte UTF-8 text: fewer than 1,000,000 JS characters but 1,000,001 UTF-8 bytes.
  const emoji = 'é' // 2 UTF-8 bytes, 1 UTF-16 code unit
  const padLen = 1_000_001 - prefix.length - suffix.length - 2
  const overBytes = Buffer.from(prefix + emoji + 'a'.repeat(padLen) + suffix, 'utf8')
  assert.equal(overBytes.length, 1_000_001)
  const overRes = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = httpRequest(
      url,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'transfer-encoding': 'chunked',
        },
      },
      (res) => {
        const parts: Buffer[] = []
        res.on('data', (c) => parts.push(Buffer.from(c)))
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts).toString('utf8') }),
        )
      },
    )
    req.on('error', reject)
    const half = Math.floor(overBytes.length / 2)
    req.write(overBytes.subarray(0, half))
    req.end(overBytes.subarray(half))
  })
  assert.equal(overRes.status, 413)
  assert.equal(JSON.parse(overRes.body).error.code, 'body_too_large')
})

test('JSON failures stay local to a request', async (t) => {
  const sentinel = 'SECRET_SENTINEL_EXCEPTION_999'
  let shouldThrow = false
  const server = createServer((req, res) => {
    void serveJson(req, res, async (body) => {
      if (shouldThrow) throw new Error(sentinel)
      return body
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const addr = server.address()
  assert(addr && typeof addr === 'object')
  const url = `http://127.0.0.1:${addr.port}/echo`

  // 415 for wrong media type / jsonp / gzip
  const badHeaders: Record<string, string>[] = [
    { 'content-type': 'text/plain' },
    { 'content-type': 'application/jsonp' },
    { 'content-type': 'application/json', 'content-encoding': 'gzip' },
  ]
  for (const headers of badHeaders) {
    const res = await fetch(url, { method: 'POST', headers, body: '{}' })
    assert.equal(res.status, 415)
    assert.equal((await res.json()).error.code, 'unsupported_media_type')
  }

  // 400 for empty, malformed, and invalid UTF-8 JSON
  for (const body of ['', '{broken', Buffer.from([0xff, 0xfe])]) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    })
    assert.equal(res.status, 400)
    assert.equal((await res.json()).error.code, 'invalid_json')
  }

  // 200 for JSON with charset=utf-8
  const charsetRes = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: '{"ok":true}',
  })
  assert.equal(charsetRes.status, 200)
  assert.deepEqual(await charsetRes.json(), { ok: true })

  // 500 without leaking raw exception message
  shouldThrow = true
  const errRes = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"ok":true}',
  })
  assert.equal(errRes.status, 500)
  const errText = await errRes.text()
  assert.equal(errText.includes(sentinel), false)
  assert.equal(JSON.parse(errText).error.code, 'internal_error')
  shouldThrow = false

  // Aborted partial upload leaves server healthy for subsequent requests
  await new Promise<void>((resolve) => {
    const req = httpRequest(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    })
    req.on('error', () => resolve())
    req.write('{"partial":')
    setTimeout(() => {
      req.destroy()
      resolve()
    }, 20)
  })
  const afterAbort = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"recovered":true}',
  })
  assert.equal(afterAbort.status, 200)
  assert.deepEqual(await afterAbort.json(), { recovered: true })
})

test('GET /v1/research-plans returns 405 and blank idea returns 422', async (t) => {
  const origin = await startListener(t)
  const url = origin + '/v1/research-plans'
  const wrongMethod = await fetch(url, { method: 'GET' })
  assert.equal(wrongMethod.status, 405)
  assert.equal(wrongMethod.headers.get('allow'), 'POST')

  const badIdea = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ idea: '   ' }),
  })
  assert.equal(badIdea.status, 422)
  const errBody = await badIdea.json()
  assert.equal(errBody.error.code, 'invalid_input')
  assert.equal(errBody.error.issues[0].path, 'idea')

  const ok = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      idea: 'Detect flaky tests in CI before release',
      kind: 'feature',
      terms: ['flaky tests', 'CI retries'],
    }),
  })
  assert.equal(ok.status, 200)
  const planBody = await ok.json()
  assert.equal(planBody.status, 'ok')
  assert.deepEqual(planBody.queries, ['flaky tests', 'ci retries'])
})

test('GET /v1/assessments returns 405 and synthetic POST returns 75% coverage', async (t) => {
  const origin = await startListener(t)
  const url = origin + '/v1/assessments'
  const wrongMethod = await fetch(url, { method: 'GET' })
  assert.equal(wrongMethod.status, 405)
  assert.equal(wrongMethod.headers.get('allow'), 'POST')

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      category: 'Developer Tools',
      categoryEvidence: {
        url: 'https://www.loot-drop.io/deep-dive/developer-tools',
        excerpt:
          '100 failures\nCompetition 40%\nNo Market Need 20%\nUnit Economics 20%\nRan Out of Cash 20%',
      },
      answers: {
        market_crowding: { level: 1, evidence: 'Two paid rivals offer similar features.' },
        buyer_pain: { level: 0, evidence: 'Three teams paid to replace manual triage.' },
      },
      unitCost: 100,
    }),
  })
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.status, 'ok')
  assert.equal(body.statsSource, 'host-excerpt')
  assert.equal(body.risk.weighted.coveragePercent, 75)
  assert.deepEqual(body.risk.weighted.possibleRange, [25, 50])
  assert.equal(body.requiredPriceFor20PercentGrossMarginAfter25PercentCostReduction, 93.75)
})

test('exhaustion returns 429 and Retry-After before body parsing', async (t) => {
  let ms = 100
  const limiters = {
    '/v1/research-plans': createLimiter({ limit: 2, windowMs: 5000 }, () => ms),
    '/v1/assessments': createLimiter({ limit: 2, windowMs: 5000 }, () => ms),
  }
  const server = createServer(async (req, res) => {
    if (
      req.headers.origin ||
      !['127.0.0.1', 'localhost'].includes(req.headers.host?.split(':')[0] ?? '')
    ) {
      res.writeHead(403, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'Forbidden' }))
      return
    }
    if (await handleRest(req, res, { limiters })) return
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'Not found' }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const addr = server.address()
  assert(addr && typeof addr === 'object')
  const origin = `http://127.0.0.1:${addr.port}`
  const planUrl = origin + '/v1/research-plans'

  // Wrong method and Origin guard must not consume budget.
  assert.equal((await fetch(planUrl, { method: 'GET' })).status, 405)
  assert.equal(
    (await fetch(planUrl, { method: 'POST', headers: { Origin: 'https://example.invalid' } }))
      .status,
    403,
  )

  // Admit a valid plan, then malformed JSON (uses remaining slot).
  const first = await fetch(planUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ idea: 'Detect flaky tests' }),
  })
  assert.equal(first.status, 200)
  const second = await fetch(planUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{broken',
  })
  assert.equal(second.status, 400)

  // Advance 3750ms (time 3850, 1250ms left). Malformed body must be blocked with 429 before parsing.
  ms = 3850
  const blocked = await fetch(planUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
    body: '{broken',
  })
  assert.equal(blocked.status, 429)
  assert.equal(blocked.headers.get('retry-after'), '2')
  assert.equal(blocked.headers.get('cache-control'), 'no-store')
  const blockedBody = await blocked.json()
  assert.equal(blockedBody.error.code, 'rate_limited')
  assert.equal('issues' in blockedBody.error, false)

  // Framework and assessment remain available while planning is blocked.
  assert.equal((await fetch(origin + '/v1/framework')).status, 200)
  assert.equal(
    (
      await fetch(origin + '/v1/assessments', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ answers: {} }),
      })
    ).status,
    200,
  )

  // 1ms before reset: Retry-After is 1. At exact reset: 200 with no Retry-After.
  ms = 5099
  const almost = await fetch(planUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ idea: 'Detect flaky tests' }),
  })
  assert.equal(almost.status, 429)
  assert.equal(almost.headers.get('retry-after'), '1')

  ms = 5100
  const burst = await Promise.all(
    [1, 2, 3].map(() =>
      fetch(planUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ idea: 'Detect flaky tests' }),
      }),
    ),
  )
  const statuses = burst.map((r) => r.status).sort((a, b) => a - b)
  assert.deepEqual(statuses, [200, 200, 429])
  for (const r of burst) {
    if (r.status === 200) assert.equal(r.headers.get('retry-after'), null)
  }
})

test('an upstream throttle still allows partial guidance', async (t) => {
  const server = createServer(async (req, res) => {
    await handleRest(req, res, {
      read: async () => {
        throw new Error('HTTP 429 Too Many Requests from upstream')
      },
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const addr = server.address()
  assert(addr && typeof addr === 'object')
  const res = await fetch(`http://127.0.0.1:${addr.port}/v1/research-plans`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ idea: 'Detect flaky tests', category: 'Developer Tools' }),
  })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('retry-after'), null)
  const body = await res.json()
  assert.equal(body.status, 'partial')
  assert.equal(body.stats, null)
  assert.ok(body.warnings.length > 0)
})

test('concurrent double-fires deduplicate upstream lookups and sendJson writes once', async (t) => {
  let upstreamCalls = 0
  const read = createDedupeReader(async () => {
    upstreamCalls += 1
    await new Promise((resolve) => setTimeout(resolve, 25))
    return {
      url: 'https://www.loot-drop.io/deep-dive/developer-tools',
      failures: 100,
      sharesPercent: {
        Competition: 40,
        'No Market Need': 20,
        'Unit Economics': 20,
        'Ran Out of Cash': 20,
      },
      capital: null,
      averageYears: null,
    }
  })

  const server = createServer(async (req, res) => {
    if (req.url === '/double-send') {
      sendJson(res, 200, { first: true })
      sendJson(res, 500, { second: true })
      return
    }
    await handleRest(req, res, { read })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const addr = server.address()
  assert(addr && typeof addr === 'object')
  const origin = `http://127.0.0.1:${addr.port}`

  const singleShot = await fetch(origin + '/double-send')
  assert.equal(singleShot.status, 200)
  assert.deepEqual(await singleShot.json(), { first: true })

  const [r1, r2] = await Promise.all([
    fetch(origin + '/v1/research-plans', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idea: 'Detect flaky tests', category: 'Developer Tools' }),
    }),
    fetch(origin + '/v1/research-plans', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idea: 'Detect flaky tests', category: 'Developer Tools' }),
    }),
  ])
  assert.equal(r1.status, 200)
  assert.equal(r2.status, 200)
  assert.equal(upstreamCalls, 1)
  assert.equal((await r1.json()).status, 'ok')
  assert.equal((await r2.json()).status, 'ok')
})

test('HTTP MCP and REST coexist', async (t) => {
  const origin = await startListener(t)
  const mcpUrl = new URL(origin + '/mcp')
  const client = new Client({ name: 'rest-coexist-test', version: '0.1.0' })
  const transport = new StreamableHTTPClientTransport(mcpUrl)
  t.after(async () => {
    await client.close().catch(() => {})
  })
  await client.connect(transport)

  const listed = await client.listTools()
  assert.deepEqual(listed.tools.map((tool) => tool.name).sort(), [
    'research_idea',
    'score_assessment',
  ])

  const rubricRes = await fetch(origin + '/v1/framework')
  assert.equal(rubricRes.status, 200)
  assert.equal(Object.keys(await rubricRes.json()).length, 5)

  const planRes = await fetch(origin + '/v1/research-plans', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      idea: 'Detect flaky tests in CI before release',
      kind: 'feature',
      terms: ['flaky tests', 'CI retries'],
    }),
  })
  assert.equal(planRes.status, 200)
  const planBody = await planRes.json()
  assert.equal(planBody.nextStep, REST_NEXT_STEP)
  assert.equal('method' in planBody, false)

  const mcpPlan = await client.callTool({
    name: 'research_idea',
    arguments: {
      idea: 'Detect flaky tests in CI before release',
      kind: 'feature',
      terms: ['flaky tests', 'CI retries'],
    },
  })
  const mcpText = (mcpPlan.content as { type: string; text: string }[])[0].text
  const mcpPlanBody = JSON.parse(mcpText)
  assert.ok(typeof mcpPlanBody.method === 'string' && mcpPlanBody.method.length > 0)
  assert.notEqual(mcpPlanBody.nextStep, REST_NEXT_STEP)

  assert.equal((await fetch(origin + '/mcp', { method: 'GET' })).status, 405)
  assert.equal(
    (
      await fetch(origin + '/mcp', {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: '{}',
      })
    ).status,
    415,
  )
})

test('the same evidence yields the same diagnostic over both protocols', async (t) => {
  const origin = await startListener(t)
  const client = new Client({ name: 'rest-parity-test', version: '0.1.0' })
  const transport = new StreamableHTTPClientTransport(new URL(origin + '/mcp'))
  t.after(async () => {
    await client.close().catch(() => {})
  })
  await client.connect(transport)

  const categoryEvidence = {
    url: 'https://www.loot-drop.io/deep-dive/developer-tools',
    excerpt:
      '100 failures\nCompetition 40%\nNo Market Need 20%\nUnit Economics 20%\nRan Out of Cash 20%',
  }
  const idToLabel = Object.fromEntries(
    PREBUILD_DIMENSIONS.map((label) => [dimensionIds[label], label]),
  ) as Record<DimensionId, (typeof PREBUILD_DIMENSIONS)[number]>

  const cases: Record<string, { level: 0 | 1 | 2 | null; evidence: string }>[] = [
    {
      market_crowding: { level: 1, evidence: 'Two paid rivals offer similar features.' },
      buyer_pain: { level: 0, evidence: 'Three teams paid to replace manual triage.' },
    },
    {
      market_crowding: { level: 1, evidence: 'Two paid rivals offer similar features.' },
      buyer_pain: { level: 0, evidence: 'Three teams paid to replace manual triage.' },
      unit_economics: { level: 2, evidence: 'Negative gross margin on public pricing.' },
    },
  ]

  for (const [idx, restAnswers] of cases.entries()) {
    const restRes = await fetch(origin + '/v1/assessments', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        category: 'Developer Tools',
        categoryEvidence,
        answers: restAnswers,
      }),
    })
    assert.equal(restRes.status, 200)
    const restBody = await restRes.json()

    const mcpAnswers = Object.fromEntries(
      Object.entries(restAnswers).map(([id, value]) => [idToLabel[id as DimensionId], value]),
    )
    const mcpRes = await client.callTool({
      name: 'score_assessment',
      arguments: {
        category: 'Developer Tools',
        categoryEvidence,
        answers: mcpAnswers,
      },
    })
    const mcpBody = JSON.parse((mcpRes.content as { type: string; text: string }[])[0].text)

    assert.equal(restBody.statsSource, mcpBody.statsSource)
    assert.equal(restBody.risk.unweightedScore, mcpBody.risk.unweightedScore)
    assert.equal(restBody.risk.weighted.coveragePercent, mcpBody.risk.weighted.coveragePercent)
    assert.deepEqual(restBody.risk.weighted.possibleRange, mcpBody.risk.weighted.possibleRange)
    assert.equal(restBody.risk.weighted.score, mcpBody.risk.weighted.score)
    assert.deepEqual(
      restBody.risk.vector.map((v: { level: unknown; evidence: string }) => ({
        level: v.level,
        evidence: v.evidence,
      })),
      mcpBody.risk.vector.map((v: { level: unknown; evidence: string }) => ({
        level: v.level,
        evidence: v.evidence,
      })),
    )
    if (idx === 1) {
      assert.equal(restBody.risk.weighted.score, 50)
      assert.equal(mcpBody.risk.weighted.score, 50)
    }
  }
})

async function rawRequest(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {},
) {
  return new Promise<{
    status: number
    headers: Record<string, string | string[] | undefined>
    body: string
  }>((resolve, reject) => {
    const req = httpRequest(
      url,
      { method: options.method ?? 'GET', headers: options.headers },
      (res) => {
        const parts: Buffer[] = []
        res.on('data', (c) => parts.push(Buffer.from(c)))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(parts).toString('utf8'),
          }),
        )
      },
    )
    req.on('error', reject)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

test('strict Host and Origin guards plus unified no-store error envelopes', async (t) => {
  const origin = await startListener(t)
  const port = new URL(origin).port
  const url = origin + '/v1/framework'

  // Empty Origin header must be rejected with 403 and unified envelope
  const emptyOrigin = await rawRequest(url, { headers: { Origin: '' } })
  assert.equal(emptyOrigin.status, 403)
  assert.equal(emptyOrigin.headers['cache-control'], 'no-store')
  const emptyOriginBody = JSON.parse(emptyOrigin.body)
  assert.equal(emptyOriginBody.error.code, 'forbidden')
  assert.equal(typeof emptyOriginBody.error.message, 'string')

  // Malformed loopback Host headers must be rejected with 403
  for (const badHost of [
    'localhost:bad',
    '127.0.0.1:80:90',
    '127.0.0.1:0',
    '127.0.0.1:65536',
    'localhost:',
    '127.0.0.1:080',
    '127.0.0.1 :80',
    'localhost: 80',
    '127.0.0.1@evil.invalid',
    '127.0.0.1.evil.invalid',
  ]) {
    const res = await rawRequest(url, { headers: { Host: badHost } })
    assert.equal(res.status, 403, `Expected 403 for Host: ${JSON.stringify(badHost)}`)
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.equal(JSON.parse(res.body).error.code, 'forbidden')
  }

  // Case-insensitive valid loopback Host is allowed
  const upperHost = await rawRequest(url, { headers: { Host: `LOCALHOST:${port}` } })
  assert.equal(upperHost.status, 200)

  // Unknown path returns 404 with no-store and structured envelope
  const missing = await rawRequest(origin + '/does-not-exist')
  assert.equal(missing.status, 404)
  assert.equal(missing.headers['cache-control'], 'no-store')
  const missingBody = JSON.parse(missing.body)
  assert.equal(missingBody.error.code, 'not_found')
  assert.equal(typeof missingBody.error.message, 'string')
})

test('strict content-type charset parsing and identity encoding helpers', async (t) => {
  // Valid content-types
  for (const valid of [
    'application/json',
    'APPLICATION/JSON',
    'application/json; charset=utf-8',
    'application/json ; charset = "UTF-8"',
    'application/json;charset=utf-8',
  ]) {
    assert.equal(isSupportedJsonContentType(valid), true, `Expected valid: ${valid}`)
  }

  // Invalid content-types
  for (const invalid of [
    undefined,
    '',
    'text/plain',
    'application/jsonp',
    'application/json; charset="utf-8',
    'application/json; charset=utf-8"',
    'application/json; charset="',
    'application/json; charset=utf-8=foo',
    'application/json; charset=iso-8859-1',
    'application/json; charset=utf-8; charset=utf-8',
    'application/json; charset=',
    'application/json; ',
  ]) {
    assert.equal(isSupportedJsonContentType(invalid), false, `Expected invalid: ${String(invalid)}`)
  }

  assert.equal(isIdentityEncoding(undefined), true)
  assert.equal(isIdentityEncoding('identity'), true)
  assert.equal(isIdentityEncoding(' IDENTITY '), true)
  assert.equal(isIdentityEncoding('gzip'), false)
  assert.equal(isIdentityEncoding('identity, gzip'), false)

  // Verify serveJson returns 415 with connection: close for malformed charsets
  const server = createServer((req, res) => {
    void serveJson(req, res, async () => ({ ok: true }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const addr = server.address()
  assert(addr && typeof addr === 'object')
  const url = `http://127.0.0.1:${addr.port}/echo`

  for (const contentType of [
    'application/json; charset="utf-8',
    'application/json; charset=utf-8"',
    'application/json; charset=utf-8=foo',
    'application/json; charset=iso-8859-1',
    'application/json; charset=utf-8; charset=utf-8',
  ]) {
    const res = await rawRequest(url, {
      method: 'POST',
      headers: { 'content-type': contentType },
      body: '{}',
    })
    assert.equal(res.status, 415, `Expected 415 for ${contentType}`)
    assert.equal(res.headers.connection, 'close')
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.equal(JSON.parse(res.body).error.code, 'unsupported_media_type')
  }
})

test('/mcp enforces REST-grade media, UTF-8, size, envelope, and rate-limit guards', async (t) => {
  const origin = await startListener(t)
  const mcpUrl = origin + '/mcp'

  // 405 with allow: POST and unified envelope
  const wrongMethod = await rawRequest(mcpUrl, { method: 'GET' })
  assert.equal(wrongMethod.status, 405)
  assert.equal(wrongMethod.headers.allow, 'POST')
  assert.equal(wrongMethod.headers['cache-control'], 'no-store')
  assert.equal(JSON.parse(wrongMethod.body).error.code, 'method_not_allowed')

  // 415 + connection: close for jsonp and gzip
  const badMcpHeaders: Record<string, string>[] = [
    { 'content-type': 'application/jsonp' },
    { 'content-type': 'application/json', 'content-encoding': 'gzip' },
  ]
  for (const headers of badMcpHeaders) {
    const res = await rawRequest(mcpUrl, { method: 'POST', headers, body: '{}' })
    assert.equal(res.status, 415)
    assert.equal(res.headers.connection, 'close')
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.equal(JSON.parse(res.body).error.code, 'unsupported_media_type')
  }

  // 400 safe error on empty body, invalid UTF-8, and malformed JSON (no raw exception echo)
  for (const body of ['', Buffer.from([0xff, 0xfe]), '{broken']) {
    const res = await rawRequest(mcpUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    })
    assert.equal(res.status, 400)
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.equal(res.body.includes('SyntaxError'), false)
    assert.equal(res.body.includes('Expected property name'), false)
    assert.equal(res.body.includes('Unexpected token'), false)
    assert.equal(res.body.includes('invalid byte'), false)
    const parsed = JSON.parse(res.body)
    assert.equal(parsed.error.code, 'invalid_json')
    assert.equal(parsed.error.message, 'Request body must be valid UTF-8 JSON.')
  }

  // 413 byte cap drains and sets connection: close
  const overPayload = '{"s":"' + 'a'.repeat(1_000_001) + '"}'
  const tooLarge = await rawRequest(mcpUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: overPayload,
  })
  assert.equal(tooLarge.status, 413)
  assert.equal(tooLarge.headers.connection, 'close')
  assert.equal(tooLarge.headers['cache-control'], 'no-store')
  assert.equal(JSON.parse(tooLarge.body).error.code, 'body_too_large')

  // Exhaust remaining /mcp rate-limit budget (limit is 60/min; 4 valid-route requests used above)
  let rateLimited: Awaited<ReturnType<typeof rawRequest>> | undefined
  for (let i = 0; i < 65; i += 1) {
    const res = await rawRequest(mcpUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{',
    })
    if (res.status === 429) {
      rateLimited = res
      break
    }
  }
  assert.ok(rateLimited, 'Expected /mcp to hit 429 rate limit')
  assert.equal(rateLimited.headers.connection, 'close')
  assert.equal(rateLimited.headers['cache-control'], 'no-store')
  assert.ok(Number(rateLimited.headers['retry-after']) >= 1)
  assert.equal(JSON.parse(rateLimited.body).error.code, 'rate_limited')
})

test('createDedupeReader keys by slug and isolates per-caller AbortSignals', async () => {
  const sampleStats = {
    url: 'https://www.loot-drop.io/deep-dive/developer-tools',
    failures: 100,
    sharesPercent: {
      Competition: 40,
      'No Market Need': 20,
      'Unit Economics': 20,
      'Ran Out of Cash': 20,
    },
    capital: null,
    averageYears: null,
  }

  let calls = 0
  let release!: () => void
  let upstreamAborted = false
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })

  const deduped = createDedupeReader(async (_category: string, signal?: AbortSignal) => {
    calls += 1
    const onAbort = () => {
      upstreamAborted = true
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    await gate
    signal?.removeEventListener('abort', onAbort)
    signal?.throwIfAborted()
    return sampleStats
  })

  // Already-aborted signal rejects immediately without starting a lookup
  const preAborted = new AbortController()
  preAborted.abort(new Error('pre-aborted'))
  await assert.rejects(() => deduped('Developer Tools', preAborted.signal), /pre-aborted/)
  assert.equal(calls, 0)

  // "Developer Tools" and "developer-tools" share one lookup; caller 1 aborting does NOT abort caller 2
  const c1 = new AbortController()
  const c2 = new AbortController()
  const p1 = deduped('Developer Tools', c1.signal)
  const p2 = deduped('developer-tools', c2.signal)
  c1.abort(new Error('caller-1-cancelled'))
  await assert.rejects(() => p1, /caller-1-cancelled/)
  assert.equal(upstreamAborted, false)
  release()
  const r2 = await p2
  assert.deepEqual(r2, sampleStats)
  assert.equal(calls, 1)

  // Sole caller disconnecting aborts the upstream signal
  let soleSignalAborted = false
  const soleGate = new Promise<void>(() => {})
  const soloReader = createDedupeReader(async (_category: string, signal?: AbortSignal) => {
    signal?.addEventListener(
      'abort',
      () => {
        soleSignalAborted = true
      },
      { once: true },
    )
    await soleGate
    return sampleStats
  })
  const soloController = new AbortController()
  const soloPromise = soloReader('Developer Tools', soloController.signal)
  await Promise.resolve()
  soloController.abort(new Error('sole-disconnect'))
  await assert.rejects(() => soloPromise, /sole-disconnect/)
  assert.equal(soleSignalAborted, true)

  // Synchronous pre-microtask abort never invokes upstream reader
  let syncAbortCalls = 0
  const syncAbortReader = createDedupeReader(async () => {
    syncAbortCalls += 1
    return sampleStats
  })
  const syncController = new AbortController()
  const syncPromise = syncAbortReader('Developer Tools', syncController.signal)
  syncController.abort(new Error('sync-abort'))
  await assert.rejects(() => syncPromise, /sync-abort/)
  assert.equal(syncAbortCalls, 0)
})

async function rawTcpHttp(port: number, payload: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port }, () => {
      socket.write(payload)
    })
    let data = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      data += chunk
    })
    socket.on('end', () => resolve(data))
    socket.on('error', reject)
  })
}

function parseRawHttpResponse(raw: string): {
  status: number
  headers: Record<string, string>
  body: string
} {
  const split = raw.indexOf('\r\n\r\n')
  assert.ok(split > 0, `Malformed raw HTTP response: ${JSON.stringify(raw)}`)
  const headLines = raw.slice(0, split).split('\r\n')
  const statusMatch = /^HTTP\/1\.\d (\d{3})\b/.exec(headLines[0])
  assert.ok(statusMatch, `Missing status line: ${JSON.stringify(headLines[0])}`)
  const headers: Record<string, string> = {}
  for (const line of headLines.slice(1)) {
    const colon = line.indexOf(':')
    if (colon === -1) continue
    headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim()
  }
  let body = raw.slice(split + 4)
  if (headers['transfer-encoding']?.toLowerCase() === 'chunked') {
    let decoded = ''
    let offset = 0
    while (offset < body.length) {
      const lineEnd = body.indexOf('\r\n', offset)
      if (lineEnd === -1) break
      const size = parseInt(body.slice(offset, lineEnd).trim(), 16)
      if (size === 0) break
      const start = lineEnd + 2
      decoded += body.slice(start, start + size)
      offset = start + size + 2
    }
    body = decoded
  }
  return { status: Number(statusMatch[1]), headers, body }
}

test('duplicate Host and Content-Type headers are rejected via raw TCP', async (t) => {
  const origin = await startListener(t)
  const port = Number(new URL(origin).port)

  // Duplicate Host headers must be rejected with 403
  const dupHostRaw = await rawTcpHttp(
    port,
    `GET /v1/framework HTTP/1.1\r\n` +
      `Host: 127.0.0.1:${port}\r\n` +
      `Host: evil.example\r\n` +
      `Connection: close\r\n\r\n`,
  )
  const dupHost = parseRawHttpResponse(dupHostRaw)
  assert.equal(dupHost.status, 403)
  assert.equal(dupHost.headers['cache-control'], 'no-store')
  assert.equal(JSON.parse(dupHost.body).error.code, 'forbidden')

  // Duplicate Content-Type headers must be rejected with 415 + connection: close on REST and MCP
  for (const path of ['/v1/research-plans', '/mcp']) {
    const raw = await rawTcpHttp(
      port,
      `POST ${path} HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${port}\r\n` +
        `Content-Type: application/json\r\n` +
        `Content-Type: text/plain\r\n` +
        `Content-Length: 2\r\n` +
        `Connection: keep-alive\r\n\r\n` +
        `{}`,
    )
    const res = parseRawHttpResponse(raw)
    assert.equal(res.status, 415, `Expected 415 for duplicate Content-Type on ${path}`)
    assert.equal(res.headers.connection, 'close')
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.equal(JSON.parse(res.body).error.code, 'unsupported_media_type')
  }
})

test('handleRest client disconnect aborts upstream read signal', async (t) => {
  let started!: () => void
  let aborted!: () => void
  const readStarted = new Promise<void>((resolve) => {
    started = resolve
  })
  const signalAborted = new Promise<void>((resolve) => {
    aborted = resolve
  })

  const server = createServer(async (req, res) => {
    await handleRest(req, res, {
      read: async (_category: string, signal?: AbortSignal) => {
        started()
        await new Promise<void>((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => {
              aborted()
              reject(signal.reason ?? new Error('aborted'))
            },
            { once: true },
          )
        })
        throw new Error('unreachable')
      },
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const addr = server.address()
  assert(addr && typeof addr === 'object')

  const req = httpRequest(`http://127.0.0.1:${addr.port}/v1/research-plans`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
  })
  req.on('error', () => {})
  req.write(JSON.stringify({ idea: 'Detect flaky tests', category: 'Developer Tools' }))
  req.end()

  await readStarted
  req.destroy()
  await Promise.race([
    signalAborted,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Timed out waiting for upstream abort')), 2000),
    ),
  ])
})

async function waitForSpans(
  traceFile: string,
  predicate: (spans: SpanRecord[]) => boolean,
  timeoutMs = 1000,
): Promise<SpanRecord[]> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    let spans: SpanRecord[] = []
    if (fs.existsSync(traceFile)) {
      const text = fs.readFileSync(traceFile, 'utf8').trim()
      if (text) {
        spans = text.split('\n').map((line) => JSON.parse(line) as SpanRecord)
        if (predicate(spans)) return spans
      }
    }
    if (Date.now() >= deadline) return spans
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function normalizeDynamicJson(raw: string): string {
  return JSON.stringify(JSON.parse(raw), (key, value: unknown) =>
    key === 'checked' ? '<ts>' : value,
  )
}

test('telemetry emits correlated spans across REST and HTTP MCP with byte-identical responses', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'falsify-api-trace-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const traceFile = path.join(dir, 'trace.jsonl')

  const secretProposal = 'StealthHttpProduct777'
  const secretEvidence = 'HTTP_EVIDENCE_SECRET_666'
  const categoryEvidence = {
    url: 'https://www.loot-drop.io/deep-dive/developer-tools',
    excerpt:
      '100 failures\nCompetition 40%\nNo Market Need 20%\nUnit Economics 20%\nRan Out of Cash 20%',
  }
  const planPayload = {
    proposalName: secretProposal,
    idea: `${secretProposal} detects flaky tests in CI before release`,
    kind: 'feature' as const,
    terms: ['flaky tests', `${secretProposal} runner`, 'CI retries'],
  }
  const assessPayload = {
    category: 'Developer Tools',
    categoryEvidence,
    answers: {
      market_crowding: { level: 1, evidence: secretEvidence },
      buyer_pain: { level: 0, evidence: secretEvidence },
    },
    unitCost: 100,
  }
  const mcpAssessPayload = {
    category: 'Developer Tools',
    categoryEvidence,
    answers: {
      'Market Crowding & Differentiation': { level: 1, evidence: secretEvidence },
      'Buyer Pain & Switching Urgency': { level: 0, evidence: secretEvidence },
    },
    unitCost: 100,
  }

  const originOff = await startListener(t, { FALSIFY_TRACE_FILE: undefined })
  const originOn = await startListener(t, { FALSIFY_TRACE_FILE: traceFile })

  // 1. REST framework response is byte-identical
  const fwOff = await (await fetch(originOff + '/v1/framework')).text()
  const fwOn = await (await fetch(originOn + '/v1/framework')).text()
  assert.equal(fwOn, fwOff)

  // 2. REST research-plans response is byte-identical (excluding checked timestamp)
  const planOff = await (
    await fetch(originOff + '/v1/research-plans', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(planPayload),
    })
  ).text()
  const planOn = await (
    await fetch(originOn + '/v1/research-plans', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(planPayload),
    })
  ).text()
  assert.equal(normalizeDynamicJson(planOn), normalizeDynamicJson(planOff))

  // 3. REST assessments response is byte-identical (excluding checked timestamp)
  const assessOff = await (
    await fetch(originOff + '/v1/assessments', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(assessPayload),
    })
  ).text()
  const assessOn = await (
    await fetch(originOn + '/v1/assessments', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(assessPayload),
    })
  ).text()
  assert.equal(normalizeDynamicJson(assessOn), normalizeDynamicJson(assessOff))

  // 4. HTTP MCP tool responses are identical (excluding checked timestamp)
  const clientOff = new Client({ name: 'trace-off-client', version: '0.1.0' })
  const clientOn = new Client({ name: 'trace-on-client', version: '0.1.0' })
  t.after(async () => {
    await clientOff.close().catch(() => {})
    await clientOn.close().catch(() => {})
  })
  await clientOff.connect(new StreamableHTTPClientTransport(new URL(originOff + '/mcp')))
  await clientOn.connect(new StreamableHTTPClientTransport(new URL(originOn + '/mcp')))

  const mcpPlanOff = (
    (await clientOff.callTool({ name: 'research_idea', arguments: planPayload })).content as {
      type: string
      text: string
    }[]
  )[0].text
  const mcpPlanOn = (
    (await clientOn.callTool({ name: 'research_idea', arguments: planPayload })).content as {
      type: string
      text: string
    }[]
  )[0].text
  assert.equal(normalizeDynamicJson(mcpPlanOn), normalizeDynamicJson(mcpPlanOff))

  const mcpAssessOff = (
    (await clientOff.callTool({ name: 'score_assessment', arguments: mcpAssessPayload }))
      .content as { type: string; text: string }[]
  )[0].text
  const mcpAssessOn = (
    (await clientOn.callTool({ name: 'score_assessment', arguments: mcpAssessPayload }))
      .content as { type: string; text: string }[]
  )[0].text
  assert.equal(normalizeDynamicJson(mcpAssessOn), normalizeDynamicJson(mcpAssessOff))

  // 5. Verify 404 does not leak query string secrets
  assert.equal((await fetch(originOn + '/unknown?secret=' + secretProposal)).status, 404)

  // 6. Verify 403 emits error transport.request span
  assert.equal(
    (await fetch(originOn + '/v1/framework', { headers: { Origin: 'https://example.invalid' } }))
      .status,
    403,
  )

  const spans = await waitForSpans(
    traceFile,
    (list) =>
      list.some((s) => s.op === 'transport.request' && s.attrs.statusCode === 403) &&
      list.some((s) => s.op === 'domain.assess' && s.interface === 'mcp-http'),
  )

  // Verify zero sentinel leakage anywhere in the emitted JSONL
  const rawTrace = fs.readFileSync(traceFile, 'utf8')
  assert.equal(rawTrace.includes(secretProposal), false)
  assert.equal(rawTrace.includes(secretEvidence), false)
  assert.equal(rawTrace.includes('100 failures'), false)
  assert.equal(rawTrace.includes('flaky tests'), false)

  // REST /v1/framework
  const restFw = spans.find(
    (s) =>
      s.op === 'transport.request' &&
      s.interface === 'rest' &&
      s.attrs.route === '/v1/framework' &&
      s.attrs.statusCode === 200,
  )!
  assert.equal(restFw.status, 'ok')
  assert.equal(restFw.parentSpanId, null)

  // REST /v1/research-plans -> domain.plan
  const restPlan = spans.find(
    (s) =>
      s.op === 'transport.request' &&
      s.interface === 'rest' &&
      s.attrs.route === '/v1/research-plans',
  )!
  assert.equal(restPlan.status, 'ok')
  assert.equal(restPlan.attrs.rateLimitDecision, 'allowed')
  assert.equal(restPlan.attrs.bodyBytes, Buffer.byteLength(JSON.stringify(planPayload)))
  const restPlanChild = spans.find((s) => s.op === 'domain.plan' && s.traceId === restPlan.traceId)!
  assert.equal(restPlanChild.parentSpanId, restPlan.spanId)
  assert.equal(restPlanChild.attrs.droppedNameLeak, 1)

  // REST /v1/assessments -> domain.assess
  const restAssess = spans.find(
    (s) =>
      s.op === 'transport.request' && s.interface === 'rest' && s.attrs.route === '/v1/assessments',
  )!
  assert.equal(restAssess.status, 'ok')
  const restAssessChild = spans.find(
    (s) => s.op === 'domain.assess' && s.traceId === restAssess.traceId,
  )!
  assert.equal(restAssessChild.parentSpanId, restAssess.spanId)
  assert.equal(restAssessChild.attrs.coveragePercent, 75)
  assert.equal(restAssessChild.attrs.internalNullCompliant, true)
  assert.equal(restAssessChild.attrs.unitCostPresent, true)

  // HTTP MCP research_idea: /mcp -> tool transport.request -> domain.plan
  const mcpPlanChild = spans.find((s) => s.op === 'domain.plan' && s.interface === 'mcp-http')!
  const mcpPlanTool = spans.find((s) => s.spanId === mcpPlanChild.parentSpanId)!
  const mcpPlanHttp = spans.find((s) => s.spanId === mcpPlanTool.parentSpanId)!
  assert.equal(mcpPlanTool.op, 'transport.request')
  assert.equal(mcpPlanTool.attrs.tool, 'research_idea')
  assert.equal(mcpPlanHttp.op, 'transport.request')
  assert.equal(mcpPlanHttp.interface, 'mcp-http')
  assert.equal(mcpPlanHttp.attrs.route, '/mcp')
  assert.equal(mcpPlanHttp.parentSpanId, null)

  // HTTP MCP score_assessment: /mcp -> tool transport.request -> domain.assess
  const mcpAssessChild = spans.find((s) => s.op === 'domain.assess' && s.interface === 'mcp-http')!
  const mcpAssessTool = spans.find((s) => s.spanId === mcpAssessChild.parentSpanId)!
  const mcpAssessHttp = spans.find((s) => s.spanId === mcpAssessTool.parentSpanId)!
  assert.equal(mcpAssessTool.op, 'transport.request')
  assert.equal(mcpAssessTool.attrs.tool, 'score_assessment')
  assert.equal(mcpAssessHttp.op, 'transport.request')
  assert.equal(mcpAssessHttp.interface, 'mcp-http')
  assert.equal(mcpAssessHttp.attrs.route, '/mcp')
  assert.equal(mcpAssessHttp.parentSpanId, null)

  // 404 sanitized route
  const notFound = spans.find((s) => s.op === 'transport.request' && s.attrs.statusCode === 404)!
  assert.equal(notFound.status, 'error')
  assert.equal(notFound.attrs.route, 'other')

  // 403 guard
  const forbidden = spans.find((s) => s.op === 'transport.request' && s.attrs.statusCode === 403)!
  assert.equal(forbidden.status, 'error')
})

test('REST 429 rate-limit emits rate_limited transport.request span with retryAfterSeconds', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'falsify-api-429-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const traceFile = path.join(dir, 'trace-429.jsonl')
  const prev = process.env.FALSIFY_TRACE_FILE
  process.env.FALSIFY_TRACE_FILE = traceFile
  t.after(() => {
    if (prev === undefined) delete process.env.FALSIFY_TRACE_FILE
    else process.env.FALSIFY_TRACE_FILE = prev
  })

  let now = 1000
  const limiters = {
    '/v1/research-plans': createLimiter({ limit: 1, windowMs: 5000 }, () => now),
  }
  const server = createServer(async (req, res) => {
    await handleRest(req, res, { limiters })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const addr = server.address()
  assert(addr && typeof addr === 'object')
  const url = `http://127.0.0.1:${addr.port}/v1/research-plans`

  const r1 = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ idea: 'Detect flaky tests' }),
  })
  assert.equal(r1.status, 200)

  now = 2500
  const r2 = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ idea: 'Detect flaky tests' }),
  })
  assert.equal(r2.status, 429)
  assert.equal(r2.headers.get('retry-after'), '4')

  const spans = await waitForSpans(traceFile, (list) =>
    list.some((s) => s.op === 'transport.request' && s.status === 'rate_limited'),
  )
  const limited = spans.find((s) => s.op === 'transport.request' && s.status === 'rate_limited')!
  assert.equal(limited.interface, 'rest')
  assert.equal(limited.attrs.route, '/v1/research-plans')
  assert.equal(limited.attrs.statusCode, 429)
  assert.equal(limited.attrs.rateLimitDecision, 'rate_limited')
  assert.equal(limited.attrs.retryAfterSeconds, 4)
})

test('HTTP MCP 429 rate-limit emits rate_limited transport.request span', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'falsify-mcp-429-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const traceFile = path.join(dir, 'mcp-429.jsonl')
  const origin = await startListener(t, { FALSIFY_TRACE_FILE: traceFile })
  const mcpUrl = origin + '/mcp'

  let hit429 = false
  for (let i = 0; i < 65; i += 1) {
    const res = await rawRequest(mcpUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{',
    })
    if (res.status === 429) {
      hit429 = true
      break
    }
  }
  assert.equal(hit429, true)

  const spans = await waitForSpans(traceFile, (list) =>
    list.some(
      (s) =>
        s.op === 'transport.request' && s.interface === 'mcp-http' && s.status === 'rate_limited',
    ),
  )
  const limited = spans.find(
    (s) =>
      s.op === 'transport.request' && s.interface === 'mcp-http' && s.status === 'rate_limited',
  )!
  assert.equal(limited.attrs.route, '/mcp')
  assert.equal(limited.attrs.statusCode, 429)
  assert.equal(limited.attrs.rateLimitDecision, 'rate_limited')
  assert.ok(Number(limited.attrs.retryAfterSeconds) >= 1)
})

test('raw TCP POST /mcp mid-body disconnect emits error transport.request span with aborted: true', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'falsify-mcp-abort-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const traceFile = path.join(dir, 'mcp-abort.jsonl')
  const origin = await startListener(t, { FALSIFY_TRACE_FILE: traceFile })
  const port = Number(new URL(origin).port)

  await new Promise<void>((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port }, () => {
      socket.write(
        `POST /mcp HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${port}\r\n` +
          `Content-Type: application/json\r\n` +
          `Content-Length: 500\r\n\r\n` +
          `{"jsonrpc":"2.0","method":"tools/call"`,
      )
      setTimeout(() => {
        socket.destroy()
        resolve()
      }, 25)
    })
    socket.on('error', reject)
  })

  const spans = await waitForSpans(traceFile, (list) =>
    list.some((s) => s.op === 'transport.request' && s.interface === 'mcp-http'),
  )
  const abortedSpan = spans.find((s) => s.op === 'transport.request' && s.interface === 'mcp-http')!
  assert.ok(abortedSpan)
  assert.equal(abortedSpan.attrs.route, '/mcp')
  assert.equal(abortedSpan.attrs.aborted, true)
  assert.equal(abortedSpan.status, 'error')
})
