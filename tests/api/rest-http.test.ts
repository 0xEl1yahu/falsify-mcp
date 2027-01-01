import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { get } from 'node:http'
import { createInterface } from 'node:readline'
import test from 'node:test'
import type { TestContext } from 'node:test'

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

test.todo('malformed JSON and invalid fields produce distinct errors')
test.todo('unexpected handler errors return a safe response once')
test.todo('exhaustion returns 429 and Retry-After before body parsing')
test.todo('an upstream throttle still allows partial guidance')
