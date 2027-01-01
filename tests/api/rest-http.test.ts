import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer, get, request as httpRequest } from 'node:http'
import { createInterface } from 'node:readline'
import test from 'node:test'
import type { TestContext } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { createDedupeReader, handleRest, sendJson, serveJson } from '../../src/rest/rest.ts'
import { createLimiter } from '../../src/rest/rate-limit.ts'
import { REST_NEXT_STEP, dimensionIds } from '../../src/rest/contract.ts'
import type { DimensionId } from '../../src/rest/contract.ts'
import { PREBUILD_DIMENSIONS } from '../../src/domain/types.ts'

// Use the real entry point so the shared access checks run before your route.
async function startListener(t: TestContext) {
  const child = spawn(process.execPath, ['server.mjs', '--http'], {
    env: { ...process.env, PORT: '0' },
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
