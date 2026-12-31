import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { PREBUILD_DIMENSIONS } from '../../src/domain/types.ts'

const promptPath = new URL('../../prompt.md', import.meta.url)
const readmePath = new URL('../../README.md', import.meta.url)

const promptText = readFileSync(promptPath, 'utf8')
const readmeText = readFileSync(readmePath, 'utf8')

test('prompt.md stays within 65 lines', () => {
  const lineCount = promptText.trimEnd().split(/\r?\n/).length
  assert.ok(lineCount <= 65, `Expected prompt.md <= 65 lines, got ${lineCount}`)
})

test('prompt.md keeps required SDK phrases', () => {
  assert.match(promptText, /host's web search/i)
  assert.match(promptText, /Always call score_assessment/)
})

test('prompt.md lists all five exact pre-build dimensions without operating polymorphism', () => {
  for (const dimension of PREBUILD_DIMENSIONS) {
    assert.ok(promptText.includes(dimension), `Missing pre-build dimension: ${dimension}`)
  }
  assert.ok(
    !promptText.includes("stage: 'operating'"),
    "prompt.md must not include stage: 'operating'",
  )
  assert.ok(
    !promptText.includes('operatingFramework'),
    'prompt.md must not include operatingFramework',
  )
})

test('prompt.md includes incumbent shutdown search guardrail and listicle warning', () => {
  assert.match(promptText, /shut down/i)
  assert.match(promptText, /inactive/i)
  assert.match(promptText, /post-mortem/i)
  assert.match(promptText, /evergreen SEO competitor listicles/i)
})

test('prompt.md enforces strict internal-cause boundary', () => {
  assert.ok(promptText.includes('Ran Out of Cash'), 'Missing Ran Out of Cash boundary')
  assert.ok(promptText.includes('Team/Founder Conflict'), 'Missing Team/Founder Conflict boundary')
  assert.match(promptText, /unassessed internal risks/i)
})

test('prompt.md defines calibrated verdicts and indie/bootstrapped viability', () => {
  for (const verdict of ['stop', 'narrow', 'test', 'build']) {
    assert.match(
      promptText,
      new RegExp(`\`${verdict}\`:`),
      `Missing verdict definition: ${verdict}`,
    )
  }
  assert.match(promptText, /indie\/bootstrapped/i)
  assert.match(
    promptText,
    /do not default to `narrow` or score `Market Crowding & Differentiation` as `2` solely because a profitable incumbent exists/i,
  )
  assert.match(promptText, /weighted and unweighted/i)
})

test('README.md documents v0.8 and Roadmap with diagnose_operating', () => {
  assert.match(readmeText, /v0\.8/)
  assert.match(readmeText, /^## Roadmap$/m)
  assert.ok(readmeText.includes('diagnose_operating'), 'Roadmap must mention diagnose_operating')
})
