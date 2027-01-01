import test from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createFalsifyServer } from '../../src/mcp/mcp.ts'
import { INTERNAL_ONLY_CAUSES, PREBUILD_DIMENSIONS } from '../../src/domain/types.ts'
import type { CategoryStats } from '../../src/domain/types.ts'

const stats: CategoryStats = {
  url: 'https://www.loot-drop.io/deep-dive/energy',
  failures: 20,
  sharesPercent: { Competition: 80, 'Ran Out of Cash': 20 },
  capital: null,
  averageYears: null,
}

test('SDK v0.8 workflow: research_idea -> score_assessment and strict 5-dim validation', async () => {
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
    assert.equal(client.getServerVersion()?.version, '0.8.0')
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
    assert.deepEqual(Object.keys(payload.prebuildFramework), [...PREBUILD_DIMENSIONS])
    assert.equal(payload.riskFramework, undefined)
    assert.equal(payload.priorities[0].dimension, 'Market Crowding & Differentiation')
    assert.equal(payload.priorities[0].mappedCause, 'Competition')
    assert.equal(payload.priorities[0].sharePercent, 80)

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
        answers: {
          'Market Crowding & Differentiation': { level: 2, evidence: 'Test fixture' },
        },
      },
    })
    assert.ok(!score.isError)
    const scorePayload = JSON.parse((score.content as Array<{ text: string }>)[0].text)
    assert.equal(scorePayload.risk.weighted.score, 100)
    assert.equal(scorePayload.risk.weighted.excludedInternalWeightPercent, 20)
    assert.deepEqual(
      scorePayload.internalReadiness.map((e: { cause: string; status: string; level: null }) => [
        e.cause,
        e.status,
        e.level,
      ]),
      INTERNAL_ONLY_CAUSES.map((cause) => [cause, 'unassessed_internal', null]),
    )

    const badLevel = await client.callTool({
      name: 'score_assessment',
      arguments: {
        answers: { 'Market Crowding & Differentiation': { level: 5, evidence: 'fixture' } },
      },
    })
    assert.ok(badLevel.isError)

    const badLegacyKey = await client.callTool({
      name: 'score_assessment',
      arguments: {
        answers: { 'Ran Out of Cash': { level: 1, evidence: 'fixture' } },
      },
    })
    assert.ok(badLegacyKey.isError)
  } finally {
    await client.close()
    await server.close()
  }
})

test('MCP tool handlers return structured invalid_input errors without stack traces', async () => {
  const server = createFalsifyServer({
    category: async () => stats,
  })
  const client = new Client({ name: 'error-envelope-test', version: '1.0.0' })
  const [ct, st] = InMemoryTransport.createLinkedPair()
  try {
    await server.connect(st)
    await client.connect(ct)

    const cases: Array<{
      name: 'research_idea' | 'score_assessment'
      args: Record<string, unknown>
    }> = [
      {
        name: 'research_idea',
        args: { idea: 'CI flake detector', category: '---' },
      },
      {
        name: 'score_assessment',
        args: { category: '---', answers: {} },
      },
      {
        name: 'research_idea',
        args: {
          idea: 'CI flake detector',
          category: 'Developer Tools',
          categoryEvidence: {
            url: 'https://www.loot-drop.io/deep-dive/other-category',
            excerpt: '100 failures\nCompetition 100%',
          },
        },
      },
      {
        name: 'score_assessment',
        args: {
          category: 'Developer Tools',
          categoryEvidence: {
            url: 'https://www.loot-drop.io/deep-dive/other-category',
            excerpt: '100 failures\nCompetition 100%',
          },
          answers: {},
        },
      },
      {
        name: 'research_idea',
        args: {
          idea: 'CI flake detector',
          proposalName: 'FlakeGuard',
          category: 'FlakeGuard Tools',
        },
      },
      {
        name: 'score_assessment',
        args: {
          proposalName: 'FlakeGuard',
          category: 'FlakeGuard Tools',
          answers: {},
        },
      },
      {
        name: 'research_idea',
        args: { idea: '---' },
      },
    ]

    for (const tc of cases) {
      const res = await client.callTool({ name: tc.name, arguments: tc.args })
      assert.equal(res.isError, true, `Expected isError for ${tc.name}: ${JSON.stringify(tc.args)}`)
      const text = (res.content as Array<{ text: string }>)[0].text
      assert.equal(text.includes('\n    at '), false, `Unexpected stack trace in ${text}`)
      const parsed = JSON.parse(text)
      assert.equal(parsed.error.code, 'invalid_input')
      assert.equal(typeof parsed.error.message, 'string')
      assert.ok(parsed.error.message.length > 0)
    }

    // Verify MCP parity fields remain intact (status, trimmed category, risk, internalReadiness)
    const trimmed = await client.callTool({
      name: 'score_assessment',
      arguments: { category: '  Energy  ', answers: {} },
    })
    assert.ok(!trimmed.isError)
    const payload = JSON.parse((trimmed.content as Array<{ text: string }>)[0].text)
    assert.equal(payload.status, 'ok')
    assert.equal(payload.category, 'Energy')
    assert.ok(payload.risk)
    assert.ok(payload.internalReadiness)
  } finally {
    await client.close()
    await server.close()
  }
})
