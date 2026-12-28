import test from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createFalsifyServer } from '../src/mcp.ts'
import type { CategoryStats } from '../src/types.ts'

const stats: CategoryStats = {
  url: 'https://www.loot-drop.io/deep-dive/energy',
  failures: 20,
  sharesPercent: { Competition: 100 },
  capital: null,
  averageYears: null,
}

test('SDK single-workflow: research_idea -> score_assessment and validation', async () => {
  const server = createFalsifyServer({
    category: async (category) => {
      if (category === 'Energy') return stats
      throw Error('Unavailable')
    },
  })
  const client = new Client({ name: 'integration-test', version: '1.0.0' })
  const [ct, st] = InMemoryTransport.createLinkedPair()
  try {
    await server.connect(st)
    await client.connect(ct)
    assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), [
      'research_idea',
      'score_assessment',
    ])
    assert.equal((await client.listPrompts()).prompts[0].name, 'falsify_assessment')

    const result = await client.callTool({
      name: 'research_idea',
      arguments: { idea: 'Solar marketplace', category: 'Energy', terms: ['solar'] },
    })
    assert.ok(!result.isError)
    const payload = JSON.parse((result.content as Array<{ text: string }>)[0].text)
    assert.match(payload.method, /host.s web search/i)
    assert.match(payload.method, /Always call score_assessment/i)
    assert.match(payload.nextStep, /call score_assessment/i)
    assert.equal(payload.priorities[0].sharePercent, 100)

    const partial = await client.callTool({
      name: 'research_idea',
      arguments: { idea: 'Solar marketplace', category: 'Solar' },
    })
    const guide = JSON.parse((partial.content as Array<{ text: string }>)[0].text)
    assert.equal(guide.status, 'partial')

    const retry = await client.callTool({
      name: 'research_idea',
      arguments: {
        idea: 'Solar marketplace',
        category: 'Solar',
        categoryEvidence: { url: guide.categoryUrl, excerpt: '20 FAILURES\nCompetition 100%' },
      },
    })
    assert.equal(
      JSON.parse((retry.content as Array<{ text: string }>)[0].text).statsSource,
      'host-excerpt',
    )

    const score = await client.callTool({
      name: 'score_assessment',
      arguments: {
        category: 'Energy',
        answers: { Competition: { level: 2, evidence: 'Test fixture' } },
      },
    })
    assert.ok(!score.isError)
    assert.equal(
      JSON.parse((score.content as Array<{ text: string }>)[0].text).risk.weighted.score,
      100,
    )

    const bad = await client.callTool({
      name: 'score_assessment',
      arguments: { answers: { Competition: { level: 5, evidence: 'fixture' } } },
    })
    assert.ok(bad.isError)
  } finally {
    await client.close()
    await server.close()
  }
})
