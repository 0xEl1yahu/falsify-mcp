import assert from 'node:assert/strict'
import test from 'node:test'
import { prebuildFramework } from '../../src/domain/prebuild-scoring.ts'
import { assessmentSchema, researchSchema } from '../../src/domain/schemas.ts'
import { PREBUILD_DIMENSIONS } from '../../src/domain/types.ts'
import { assess, containsProposalName, plan, research } from '../../src/domain/research.ts'
import {
  InputError,
  REST_NEXT_STEP,
  assessment,
  dimensionIds,
  researchPlan,
  restAssessmentSchema,
  restFramework,
  sanitizeEnrichmentWarnings,
  sanitizeWarnings,
} from '../../src/rest/contract.ts'
import { opportunityPoints, requiredPrice } from '../../src/domain/scoring.ts'
import { createDedupeReader } from '../../src/rest/rest.ts'
import { clearCategoryCache, readCategory } from '../../src/loot-drop/site.ts'
import type { CategoryBundle } from '../../src/domain/types.ts'

test('framework maps each ID to one rubric', () => {
  assert.deepEqual(Object.keys(restFramework), [
    'market_crowding',
    'buyer_pain',
    'unit_economics',
    'feasibility',
    'regulatory',
  ])
  const labels = Object.values(restFramework).map((entry) => entry.label)
  assert.deepEqual(labels, PREBUILD_DIMENSIONS)
  for (const label of PREBUILD_DIMENSIONS) {
    const id = dimensionIds[label]
    assert.deepEqual(restFramework[id], { label, ...prebuildFramework[label] })
  }
})

test('MCP input survives extraction', () => {
  const parsed = researchSchema.parse({
    idea: '  Detect flaky tests  ',
    terms: ['  flaky  ', 'ci', 'retries', 'builds'],
  })
  assert.equal(parsed.idea, 'Detect flaky tests')
  assert.deepEqual(parsed.terms, ['flaky', 'ci', 'retries', 'builds'])
  assert.equal(
    researchSchema.safeParse({ idea: 'x', terms: ['1', '2', '3', '4', '5'] }).success,
    false,
  )
  assert.equal(researchSchema.safeParse({ idea: 'x', extra: true }).success, false)

  const mcpAssessment = assessmentSchema.safeParse({
    answers: {
      'Market Crowding & Differentiation': { level: 1, evidence: 'Two rivals.' },
    },
  })
  assert.equal(mcpAssessment.success, true)
  assert.equal(
    assessmentSchema.safeParse({
      answers: {
        market_crowding: { level: 1, evidence: 'Two rivals.' },
      },
    }).success,
    false,
  )
})

test('REST accepts only public IDs', () => {
  assert.equal(restAssessmentSchema.safeParse({ answers: {} }).success, true)
  assert.equal(
    restAssessmentSchema.safeParse({
      answers: {
        market_crowding: { level: 0, evidence: 'Underserved niche.' },
      },
      opportunity: {
        market: { value: null, evidence: 'No report yet.' },
        scalability: { value: null, evidence: 'Unknown.' },
        difficulty: { value: null, evidence: 'Unknown.' },
      },
    }).success,
    true,
  )
  assert.equal(
    restAssessmentSchema.safeParse({
      answers: {
        'Market Crowding & Differentiation': { level: 1, evidence: 'Two rivals.' },
      },
    }).success,
    false,
  )
  assert.equal(
    restAssessmentSchema.safeParse({
      answers: {
        buyer_pain: { level: 3, evidence: 'Out of range.' },
      },
    }).success,
    false,
  )
  assert.equal(
    restAssessmentSchema.safeParse({
      answers: {
        buyer_pain: { level: 1, evidence: '   ' },
      },
    }).success,
    false,
  )
  assert.equal(
    restAssessmentSchema.safeParse({
      answers: {
        'Ran Out of Cash': { level: 1, evidence: 'Internal cause.' },
      },
    }).success,
    false,
  )
  assert.equal(restAssessmentSchema.safeParse({ answers: {}, extra: 1 }).success, false)
})

test('plan guides a REST caller offline', async () => {
  const result = await researchPlan({
    idea: 'Detect flaky tests in CI before release',
    kind: 'feature',
    terms: ['flaky tests', 'CI retries'],
  })
  assert.equal(result.status, 'ok')
  assert.deepEqual(result.queries, ['flaky tests', 'ci retries'])
  assert.equal(result.priorities.length, 5)
  assert.deepEqual(
    result.priorities.map((p) => p.sharePercent),
    [null, null, null, null, null],
  )
  assert.ok(result.priorities.every((p) => p.dimension in restFramework))
  assert.deepEqual(result.prebuildFramework, restFramework)
  assert.equal(result.nextStep, REST_NEXT_STEP)
  assert.equal('method' in result, false)
  assert.equal(result.stats, null)

  await assert.rejects(
    () => researchPlan({ idea: '   ' }),
    (err: unknown) => {
      assert(err instanceof InputError)
      assert.equal(err.issues[0]?.path, 'idea')
      return true
    },
  )
})

test('invalid category stops before retrieval', async () => {
  let calls = 0
  const countingReader = async () => {
    calls += 1
    throw new Error('should not be called')
  }

  for (const bad of [
    { idea: 'Acme helps teams ship', proposalName: 'Acme', category: 'Acme Tools' },
    { idea: 'Acme', proposalName: 'Acme' },
    { idea: 'Detect flaky tests', category: '!!!' },
    {
      idea: 'Detect flaky tests',
      categoryEvidence: {
        url: 'https://www.loot-drop.io/deep-dive/developer-tools',
        excerpt: '100 failures\nCompetition 40%',
      },
    },
    {
      idea: 'Detect flaky tests',
      category: 'Developer Tools',
      categoryEvidence: {
        url: 'https://www.loot-drop.io/deep-dive/wrong-slug',
        excerpt: '100 failures\nCompetition 40%',
      },
    },
  ]) {
    await assert.rejects(() => researchPlan(bad, countingReader), InputError)
  }
  assert.equal(calls, 0)

  const partial = await researchPlan(
    {
      idea: 'Detect flaky tests',
      category: 'Developer Tools',
      categoryEvidence: {
        url: 'https://www.loot-drop.io/deep-dive/developer-tools',
        excerpt: 'not valid percentage data',
      },
    },
    countingReader,
  )
  assert.equal(calls, 0)
  assert.equal(partial.status, 'partial')
  assert.equal(partial.stats, null)
  assert.ok(partial.warnings.length > 0)
})

test('partial guidance stays usable', async () => {
  const sentinel = 'RAW_UPSTREAM_SENTINEL_XYZ'
  const failed = await researchPlan(
    { idea: 'Detect flaky tests', category: 'Developer Tools' },
    async () => {
      throw new Error(sentinel)
    },
  )
  assert.equal(failed.status, 'partial')
  assert.equal(failed.priorities.length, 5)
  assert.equal(JSON.stringify(failed).includes(sentinel), false)
  assert.ok(failed.warnings.length > 0)

  const makeBundle = (failures: number): CategoryBundle => ({
    stats: {
      url: 'https://www.loot-drop.io/deep-dive/developer-tools',
      failures,
      sharesPercent: {
        Competition: 40,
        'No Market Need': 20,
        'Unit Economics': 20,
        'Ran Out of Cash': 20,
      },
      capital: null,
      averageYears: null,
    },
    statsSource: 'json',
    staticSnapshotDate: '2026-11-01',
    liveCount: failures + 5,
    freshnessGap: 5,
    smallSampleWarning: failures < 40,
    globalCanonicalTotal: 1000,
    globalBaseline: null,
    playbook: null,
    relatedTypes: [],
    enrichmentWarnings: ['Enrichment timeout on optional endpoint'],
  })

  const small = await researchPlan(
    { idea: 'Detect flaky tests', category: 'Developer Tools' },
    async () => makeBundle(39),
  )
  assert.equal(small.status, 'ok')
  assert.equal(small.smallSampleWarning, true)
  assert.equal(small.freshnessGap, 5)
  assert.equal(small.priorities[0]?.dimension, 'market_crowding')
  assert.equal(small.priorities[1]?.dimension, 'buyer_pain')
  assert.equal(small.priorities[4]?.sharePercent, null)
  assert.ok(small.enrichmentWarnings.length > 0)

  const large = await researchPlan(
    { idea: 'Detect flaky tests', category: 'Developer Tools' },
    async () => makeBundle(40),
  )
  assert.equal(large.smallSampleWarning, false)
})

const syntheticExcerpt = {
  url: 'https://www.loot-drop.io/deep-dive/developer-tools',
  excerpt:
    '100 failures\nCompetition 40%\nNo Market Need 20%\nUnit Economics 20%\nRan Out of Cash 20%',
}

test('synthetic excerpt reproduces 75 percent coverage', async () => {
  const result = await assessment({
    category: 'Developer Tools',
    categoryEvidence: syntheticExcerpt,
    answers: {
      market_crowding: { level: 1, evidence: 'Two paid rivals offer similar features.' },
      buyer_pain: { level: 0, evidence: 'Three teams paid to replace manual triage.' },
    },
    unitCost: 100,
  })
  assert.equal(result.status, 'ok')
  assert.equal(result.statsSource, 'host-excerpt')
  assert.equal(result.risk.answeredDimensions, 2)
  assert.equal(result.risk.unweightedScore, 25)
  assert.ok(result.risk.weighted)
  assert.equal(result.risk.weighted.coveragePercent, 75)
  assert.equal(result.risk.weighted.excludedInternalWeightPercent, 20)
  assert.equal(result.risk.weighted.score, null)
  assert.deepEqual(result.risk.weighted.possibleRange, [25, 50])
  assert.deepEqual(result.risk.weighted.omittedDimensions, ['feasibility', 'regulatory'])
  assert.equal(result.requiredPriceFor20PercentGrossMarginAfter25PercentCostReduction, 93.75)
  assert.deepEqual(
    result.risk.vector.map((v) => v.dimension),
    Object.keys(restFramework),
  )
  assert.deepEqual(Object.keys(result.risk.weighted.weights), Object.keys(restFramework))

  const complete = await assessment({
    category: 'Developer Tools',
    categoryEvidence: syntheticExcerpt,
    answers: {
      market_crowding: { level: 1, evidence: 'Two paid rivals offer similar features.' },
      buyer_pain: { level: 0, evidence: 'Three teams paid to replace manual triage.' },
      unit_economics: { level: 2, evidence: 'Negative gross margin on public pricing.' },
    },
  })
  assert.ok(complete.risk.weighted)
  assert.equal(complete.risk.weighted.coveragePercent, 100)
  assert.equal(complete.risk.weighted.score, 50)
  assert.deepEqual(complete.risk.weighted.possibleRange, [50, 50])
})

test('zero is evidence and null is unknown', async () => {
  const result = await assessment({
    answers: {
      market_crowding: { level: 0, evidence: 'Underserved niche.' },
      buyer_pain: { level: null, evidence: 'No pricing data yet.' },
    },
    unitCost: 0,
    opportunity: {
      market: { value: 'high', evidence: 'Large market.' },
      scalability: { value: 4, evidence: 'Strong automation.' },
      difficulty: { value: 'medium', evidence: 'Moderate integration.' },
    },
  })
  assert.equal(result.risk.answeredDimensions, 1)
  assert.equal(result.risk.unweightedScore, 0)
  const painEntry = result.risk.vector.find((v) => v.dimension === 'buyer_pain')
  assert.equal(painEntry?.level, null)
  assert.equal(painEntry?.evidence, 'No pricing data yet.')
  assert.equal(result.requiredPriceFor20PercentGrossMarginAfter25PercentCostReduction, 0)
  assert.deepEqual(
    result.opportunity?.points,
    opportunityPoints({ market: 'high', scalability: 4, difficulty: 'medium' }),
  )

  const empty = await assessment({ answers: {} })
  assert.equal(empty.risk.answeredDimensions, 0)
  assert.equal(empty.risk.unweightedScore, null)
  assert.equal(empty.risk.weighted, null)
  assert.ok(empty.risk.reason)
  assert.equal('requiredPriceFor20PercentGrossMarginAfter25PercentCostReduction' in empty, false)
})

test('assessment distinguishes unavailable data from invalid inputs', async () => {
  let calls = 0
  const countingReader = async () => {
    calls += 1
    throw new Error('Upstream 429 rate limited')
  }

  for (const [bad, expectedPath] of [
    [
      {
        category: 'Developer Tools',
        categoryEvidence: { url: 'https://www.loot-drop.io/deep-dive/wrong', excerpt: 'x' },
        answers: {},
      },
      'categoryEvidence.url',
    ],
    [{ answers: { buyer_pain: { level: 1, evidence: '   ' } } }, 'answers.buyer_pain.evidence'],
    [{ answers: { unknown_id: { level: 1, evidence: 'x' } } }, 'answers'],
    [{ answers: { buyer_pain: { level: 5, evidence: 'x' } } }, 'answers.buyer_pain.level'],
    [{ answers: {}, unitCost: -1 }, 'unitCost'],
    [
      {
        answers: {},
        opportunity: { market: { value: 'high', evidence: 'x' } },
      },
      'opportunity.scalability',
    ],
  ] as const) {
    await assert.rejects(
      () => assessment(bad, countingReader),
      (err: unknown) => {
        assert(err instanceof InputError)
        assert.equal(err.issues[0]?.path, expectedPath)
        return true
      },
    )
  }
  assert.equal(calls, 0)

  const failed = await assessment({ category: 'Developer Tools', answers: {} }, countingReader)
  assert.equal(failed.status, 'partial')
  assert.equal(failed.risk.weighted, null)
  assert.equal(failed.internalReadiness.length, 2)
  assert.ok(failed.internalReadiness.every((r) => r.status === 'unassessed_internal'))

  const internalOnly = await assessment({
    category: 'Developer Tools',
    categoryEvidence: {
      url: 'https://www.loot-drop.io/deep-dive/developer-tools',
      excerpt: '100 failures\nRan Out of Cash 60%\nTeam/Founder Conflict 40%',
    },
    answers: {},
  })
  assert.equal(internalOnly.status, 'ok')
  assert.equal(internalOnly.risk.weighted, null)
  assert.ok(internalOnly.risk.reason)
})

test('concurrent double-fires share one in-flight category lookup and clear on failure', async () => {
  let calls = 0
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const reader = createDedupeReader(async () => {
    calls += 1
    await gate
    if (calls === 1) throw new Error('HTTP 429 Too Many Requests')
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

  const firstPair = [
    researchPlan({ idea: 'Detect flaky tests', category: 'Developer Tools' }, reader),
    researchPlan({ idea: 'Detect flaky tests', category: '  developer tools  ' }, reader),
  ]
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(calls, 1)
  release()
  const [a, b] = await Promise.all(firstPair)
  assert.equal(a.status, 'partial')
  assert.equal(b.status, 'partial')

  // Failure must not stay stuck in the in-flight map; the retry runs fresh.
  const retry = await researchPlan(
    { idea: 'Detect flaky tests', category: 'Developer Tools' },
    reader,
  )
  assert.equal(calls, 2)
  assert.equal(retry.status, 'ok')
})

test('readCategory deduplicates concurrent cold-cache reads', async () => {
  clearCategoryCache()
  let calls = 0
  const html =
    '100 failures\nCompetition 40%\nNo Market Need 20%\nUnit Economics 20%\nRan Out of Cash 20%'
  const fakeGet = async () => {
    calls += 1
    await new Promise((resolve) => setTimeout(resolve, 15))
    return html
  }
  const [one, two] = await Promise.all([
    readCategory('Developer Tools', fakeGet, true),
    readCategory('Developer Tools', fakeGet, true),
  ])
  assert.equal(calls, 1)
  assert.deepEqual(one, two)
  clearCategoryCache()
})

test('plan avoids capturing common English openers and generic domain nouns as proposalName', () => {
  for (const idea of [
    'It is a productivity app for remote teams',
    'This helps teams catch flaky builds',
    'Software is automating compliance audits',
    'Analytics helps revenue teams forecast churn',
    'SaaS provides invoice reconciliation workflows',
    'Security automates cloud posture checks',
    'Apps helps teams coordinate releases',
    'Tools automates changelog generation',
    'Startups builds workflow software',
    'Founders manages customer feedback',
    'Customers runs automated checks',
    'Users schedules recurring reports',
    'Mobile provides offline syncing',
    'Web lets teams preview builds',
  ]) {
    const spec = plan({ idea })
    assert.equal(spec.name, '', `unexpected implicit name for: ${idea}`)
  }
})

test('plan and containsProposalName handle empty norm, short names, and punctuation-only ideas', () => {
  assert.equal(containsProposalName('Developer Tools', '---'), false)
  assert.equal(containsProposalName('google', 'Go'), false)
  assert.equal(containsProposalName('Algorithms', 'Go'), false)
  assert.equal(containsProposalName('Good tools', 'Go'), false)
  assert.equal(containsProposalName('go-lang', 'Go'), true)
  assert.equal(containsProposalName('Go Tools', 'Go'), true)
  assert.equal(containsProposalName('a-b-saas', 'A.B'), true)
  assert.equal(containsProposalName('a-b-saas', 'A B'), true)
  assert.equal(containsProposalName('a b', 'A-B'), true)
  assert.equal(containsProposalName('f-o-o-tools', 'F.O.O'), true)
  assert.equal(containsProposalName('a-b-c-tools', 'a.b(c)'), true)
  assert.equal(containsProposalName('a-i-tools', 'A.I.'), true)
  assert.equal(containsProposalName('x-y-platform', 'X/Y'), true)
  assert.equal(containsProposalName('Productivity', 'It'), false)
  assert.equal(containsProposalName('Acme Tools', 'Acme'), true)

  const emptyNormSpec = plan({
    idea: 'Detect flaky tests in CI pipelines',
    proposalName: '---',
    terms: ['flaky tests', 'ci retries'],
    category: 'Developer Tools',
  })
  assert.deepEqual(emptyNormSpec.queries, ['flaky tests', 'ci retries'])
  assert.equal(emptyNormSpec.category, 'Developer Tools')

  const shortNameIdea = plan({
    idea: 'Go helps teams build google-scale services',
    proposalName: 'Go',
  })
  assert.ok(shortNameIdea.queries.includes('google'))

  const shortNameTerms = plan({
    idea: 'Container tooling for backend engineers',
    proposalName: 'Go',
    terms: ['google', 'go', 'go-lang', 'containers'],
  })
  assert.deepEqual(shortNameTerms.queries, ['google', 'containers'])

  assert.throws(
    () => plan({ idea: '   ---   ' }),
    /Describe the proposal or supply functional terms\./,
  )
})

test('researchPlan rejects punctuation-only ideas and research reuses precomputedSpec', async () => {
  await assert.rejects(
    () => researchPlan({ idea: '   ---   ' }),
    (err: unknown) => {
      assert(err instanceof InputError)
      assert.equal(err.issues[0]?.path, 'idea')
      return true
    },
  )

  // Supplying a precomputedSpec with a matching category bypasses re-running plan() inside research().
  const out = await research(
    { idea: '   ---   ', category: '  Developer Tools  ' },
    async () => {
      throw new Error('offline')
    },
    { name: '', queries: ['flaky tests'], category: 'Developer Tools' },
  )
  assert.deepEqual(out.queries, ['flaky tests'])
  assert.equal(out.category, 'Developer Tools')
  assert.equal(out.status, 'partial')

  let calls = 0
  const spy = async () => {
    calls += 1
    throw new Error('should not be called')
  }
  await assert.rejects(
    () =>
      research({ idea: 'Detect flaky tests', category: 'Developer Tools' }, spy, {
        name: '',
        queries: ['flaky tests'],
        category: 'Other Category',
      }),
    /Precomputed search spec category does not match input category\./,
  )
  await assert.rejects(
    () =>
      research({ idea: 'Detect flaky tests', category: 'Acme Tools' }, spy, {
        name: 'Acme',
        queries: ['flaky tests'],
        category: 'Acme Tools',
      }),
    /Supply a generic Loot Drop product category\./,
  )
  await assert.rejects(
    () =>
      research({ idea: 'Detect flaky tests', proposalName: 'Acme', category: 'Acme Tools' }, spy, {
        name: '',
        queries: ['flaky tests'],
        category: 'Acme Tools',
      }),
    /Supply a generic Loot Drop product category\./,
  )
  assert.equal(calls, 0)
})

test('assess enforces proposalName category privacy, trims category, and emits status', async () => {
  await assert.rejects(
    () =>
      assess({
        proposalName: 'Acme',
        category: 'Acme Tools',
        answers: {},
      }),
    /Supply a generic Loot Drop product category\./,
  )

  await assert.rejects(
    () =>
      assessment({
        proposalName: 'Acme',
        category: 'Acme Tools',
        answers: {},
      }),
    (err: unknown) => {
      assert(err instanceof InputError)
      assert.equal(err.issues[0]?.path, 'category')
      return true
    },
  )

  const ok = await assess({
    category: '  Developer Tools  ',
    categoryEvidence: syntheticExcerpt,
    answers: {},
  })
  assert.equal(ok.category, 'Developer Tools')
  assert.equal(ok.status, 'ok')

  const partial = await assess({ category: '  Developer Tools  ', answers: {} }, async () => {
    throw new Error('offline')
  })
  assert.equal(partial.category, 'Developer Tools')
  assert.equal(partial.status, 'partial')

  const restPartial = await assessment(
    { category: '  Developer Tools  ', answers: {} },
    async () => {
      throw new Error('offline')
    },
  )
  assert.equal(restPartial.category, 'Developer Tools')
  assert.equal(restPartial.status, partial.status)
})

test('unitCost -0 is normalized to +0 in schemas and requiredPrice', async () => {
  assert.equal(Object.is(requiredPrice(-0), 0), true)
  const mcpParsed = assessmentSchema.parse({ unitCost: -0, answers: {} })
  assert.equal(Object.is(mcpParsed.unitCost, 0), true)
  const restParsed = restAssessmentSchema.parse({ unitCost: -0, answers: {} })
  assert.equal(Object.is(restParsed.unitCost, 0), true)

  const assessed = await assessment({ unitCost: -0, answers: {} })
  assert.equal(
    Object.is(assessed.requiredPriceFor20PercentGrossMarginAfter25PercentCostReduction, 0),
    true,
  )
})

test('sanitizeWarnings fixes size-limit ordering, rate-limit false positives, and distribution branch', () => {
  assert.deepEqual(
    sanitizeWarnings([
      'HTTP response exceeded size limit',
      'HTTP response exceeded size limit (100%)',
      'Failed to parse generated JSON',
      'Loot Drop HTTP 429',
      'ERR_429_TOO_MANY',
      'Upstream rate-limit reached',
      'Upstream rate_limited',
      'Reported failure shares are missing or do not approximately sum to 100%.',
      'Duplicate failure cause: Competition',
      'Missing category data',
      'Request timeout',
    ]),
    [
      'Category response exceeded size limit; continuing with partial guidance.',
      'Category response exceeded size limit; continuing with partial guidance.',
      'Category data unavailable; continuing with partial guidance.',
      'Category lookup was rate limited upstream; continuing with partial guidance.',
      'Category lookup was rate limited upstream; continuing with partial guidance.',
      'Category lookup was rate limited upstream; continuing with partial guidance.',
      'Category lookup was rate limited upstream; continuing with partial guidance.',
      'Category failure distribution could not be used.',
      'Category excerpt contains a duplicate failure cause.',
      'Category data did not contain usable failure counts.',
      'Category lookup timed out.',
    ],
  )
})

test('sanitizeEnrichmentWarnings accurately classifies fallback, baseline, explore, and freshness warnings', () => {
  const sentinel = 'RAW_ENRICHMENT_SENTINEL_123'
  const out = sanitizeEnrichmentWarnings([
    `JSON primary fetch failed; fell back to HTML: HTTP 503 ${sentinel}`,
    'JSON primary fetch failed; fell back to HTML: Loot Drop HTTP 429',
    'Dropped 2 non-canonical row(s) from database-stats topCauses.',
    'database-stats topCauses missing or empty.',
    `database-stats unavailable: HTTP 500 ${sentinel}`,
    'database-explore unavailable: generated payload malformed',
    'database-explore live count (10) is lower than snapshot count (20).',
    'freshness metadata missing',
    'Enrichment timeout on optional endpoint',
    'database-stats unavailable: HTTP 429',
  ])
  assert.equal(out.join(' ').includes(sentinel), false)
  assert.deepEqual(out, [
    'Primary JSON category data unavailable; fell back to HTML data.',
    'Primary JSON category lookup was rate limited upstream; fell back to HTML data.',
    'Non-canonical rows were excluded from global baseline statistics.',
    'Global baseline failure-cause statistics were unavailable.',
    'Global baseline statistics were unavailable; continuing with available guidance.',
    'Live category count was unavailable; continuing with available guidance.',
    'Live category count is lower than the static snapshot count.',
    'Live category freshness metadata was unavailable or inconsistent.',
    'Optional category enrichment timed out.',
    'Optional category enrichment was rate limited upstream; continuing with available guidance.',
  ])
})
