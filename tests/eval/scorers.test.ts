import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  buildManifest,
  checkTemporalLeakage,
  citationValidity,
  citationValidityBreakdown,
  computeCorpusSha256,
  computeEvidenceSnapshotSha256,
  countJsonlRecords,
  filterBacktestSources,
  isValidHttpUrl,
  macroF1,
  ndcgAtK,
  precisionAtK,
  recallAtK,
  scoreRetrievalCase,
  sha256Hex,
  unsupportedAttributionRate,
  verifyManifest,
} from '../../eval/scorers/index.ts'
import { CAUSE_LABELS, ManifestSchema } from '../../eval/schema/validate.ts'
import type { SupportingSource } from '../../eval/schema/validate.ts'

const EPS = 1e-12

function assertClose(actual: number | null, expected: number, message?: string): void {
  assert.notEqual(actual, null, message ?? `expected ${expected}, got null`)
  assert.ok(
    Math.abs((actual as number) - expected) <= EPS,
    message ?? `expected ${expected}, got ${actual}`,
  )
}

function makeSource(overrides: Partial<SupportingSource> = {}): SupportingSource {
  return {
    id: 'S01',
    url: 'https://example.com/article',
    published_at: '2018-06-01',
    retrieved_at: '2027-01-01',
    available_at_cutoff: true,
    reveals_outcome: false,
    ...overrides,
  }
}

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'falsify-eval-scorers-'))
  try {
    fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('retrieval precisionAtK and recallAtK follow exact metrics.md formulas', () => {
  // Under-filled list still uses fixed denominator k = 5
  assertClose(precisionAtK(['Acme Inc.', 'Beta'], ['Acme'], 5), 1 / 5)
  assertClose(recallAtK(['Acme Inc.', 'Beta'], ['Acme', 'Gamma'], 5), 1 / 2)

  // Empty relevant returns null
  assert.equal(precisionAtK(['Acme'], [], 5), null)
  assert.equal(recallAtK(['Acme'], [], 5), null)
  assert.equal(precisionAtK(['---', '   '], ['   '], 5), null)

  // Empty predictions with non-empty relevant returns 0.0
  assert.equal(precisionAtK([], ['Acme'], 5), 0)
  assert.equal(recallAtK([], ['Acme'], 5), 0)

  // Top-k truncation excludes items after rank k
  const six = ['A', 'B', 'C', 'D', 'E', 'F']
  assert.equal(precisionAtK(six, ['F'], 5), 0)
  assert.equal(recallAtK(six, ['F'], 5), 0)
  assertClose(precisionAtK(six, ['F'], 6), 1 / 6)
  assert.equal(recallAtK(six, ['F'], 6), 1)
})

test('retrieval deduplicates normalized entities preserving first rank', () => {
  // Unicode diacritics, apostrophes, dotted legal acronyms, trailing suffixes
  const predicted = [
    'Café L.L.C.',
    'Cafe LLC',
    'CAFÉ, Inc.',
    'Münchner G.m.b.H.',
    'Beta S.A.',
    "O'Reilly Ltd.",
    'Gamma Corp.',
    'Delta',
  ]
  const relevant = ['cafe', 'Munchner GmbH', 'oreilly', 'delta']

  // After dedupe: ['cafe', 'munchner', 'beta', 'oreilly', 'gamma', 'delta']
  // Top-5 hits: cafe, munchner, oreilly => 3 hits (delta is pushed to rank 6)
  assertClose(precisionAtK(predicted, relevant, 5), 3 / 5)
  assertClose(recallAtK(predicted, relevant, 5), 3 / 4)

  // First-rank preservation matters for nDCG: duplicate of 'cafe' must not occupy rank 2
  const relevance = {
    'Café Inc.': 3,
    'Beta SA': 2,
  }
  const actual = ndcgAtK(['Café L.L.C.', 'Cafe', 'Beta S.A.'], relevance, 5)
  // Effective ranking: ['cafe' (3), 'beta' (2)] === ideal
  assertClose(actual, 1)
})

test('retrieval ndcgAtK computes exact DCG/IDCG math and handles ties', () => {
  const rel = { A: 3, B: 2, C: 1, D: 0 }
  const idcg =
    (2 ** 3 - 1) / Math.log2(2) + (2 ** 2 - 1) / Math.log2(3) + (2 ** 1 - 1) / Math.log2(4)

  // Perfect ranking
  assertClose(ndcgAtK(['A', 'B', 'C'], rel, 5), 1)

  // Reversed ranking with irrelevant item at rank 1
  const dcg =
    0 + (2 ** 1 - 1) / Math.log2(3) + (2 ** 2 - 1) / Math.log2(4) + (2 ** 3 - 1) / Math.log2(5)
  assertClose(ndcgAtK(['D', 'C', 'B', 'A'], rel, 5), dcg / idcg)

  // Duplicate normalized keys take max grade rather than double-counting
  assertClose(ndcgAtK(['Acme'], { 'Acme Inc.': 1, 'ACME LLC': 3 }, 5), 1)

  // Ties at equal relevance produce identical IDCG and nDCG = 1 regardless of order
  assertClose(ndcgAtK(['B', 'A'], { A: 2, B: 2 }, 2), 1)
  assertClose(ndcgAtK(['A', 'B'], { A: 2, B: 2 }, 2), 1)

  // Zero IDCG returns null
  assert.equal(ndcgAtK(['A'], {}, 5), null)
  assert.equal(ndcgAtK(['A'], { A: 0, B: 0 }, 5), null)

  // Missing predictions with positive IDCG returns 0
  assert.equal(ndcgAtK([], rel, 5), 0)
})

test('retrieval validates k and relevance scores strictly', () => {
  for (const badK of [0, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => precisionAtK(['A'], ['A'], badK), RangeError)
    assert.throws(() => recallAtK(['A'], ['A'], badK), RangeError)
    assert.throws(() => ndcgAtK(['A'], { A: 1 }, badK), RangeError)
    assert.throws(() => scoreRetrievalCase(['A'], ['A'], undefined, badK), RangeError)
  }

  for (const badRel of [
    -1,
    -0.01,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ]) {
    assert.throws(() => ndcgAtK(['A'], { A: badRel }, 5), RangeError)
  }

  // Overflowing 2 ** rel throws RangeError rather than returning Infinity/NaN
  assert.throws(() => ndcgAtK(['A'], { A: 2000 }, 5), RangeError)

  // Summing multiple individually finite gains that overflow IDCG/DCG throws RangeError
  assert.throws(() => ndcgAtK(['A', 'B', 'C'], { A: 1023, B: 1023, C: 1023 }, 5), RangeError)
  assert.throws(() => ndcgAtK(['X'], { A: 1023, B: 1023, C: 1023 }, 5), RangeError)
})

test('scoreRetrievalCase computes binary, graded, and strict (rel >= 2) diagnostics', () => {
  const graded = scoreRetrievalCase(
    ['Alpha Inc.', 'Beta', 'Gamma'],
    ['alpha', 'beta', 'delta'],
    { Alpha: 3, Beta: 1, Delta: 2 },
    5,
  )
  assert.equal(graded.k, 5)
  assert.equal(graded.predictedCount, 3)
  assert.equal(graded.relevantCount, 3)
  assert.equal(graded.hits, 2)
  assertClose(graded.precisionAtK, 2 / 5)
  assertClose(graded.recallAtK, 2 / 3)

  const idcg =
    (2 ** 3 - 1) / Math.log2(2) + (2 ** 2 - 1) / Math.log2(3) + (2 ** 1 - 1) / Math.log2(4)
  const dcg = (2 ** 3 - 1) / Math.log2(2) + (2 ** 1 - 1) / Math.log2(3)
  assertClose(graded.ndcgAtK, dcg / idcg)

  // Strict (rel >= 2): only Alpha (3) and Delta (2) qualify; only Alpha hit
  assert.equal(graded.strictRelevantCount, 2)
  assert.equal(graded.strictHits, 1)
  assertClose(graded.strictPrecisionAtK, 1 / 5)
  assertClose(graded.strictRecallAtK, 1 / 2)

  // Without relevanceByEntity, strict diagnostics are null and nDCG uses binary grades
  const binaryOnly = scoreRetrievalCase(['Alpha', 'Omega'], ['Alpha', 'Beta'], undefined, 5)
  assertClose(binaryOnly.precisionAtK, 1 / 5)
  assertClose(binaryOnly.recallAtK, 1 / 2)
  assertClose(binaryOnly.ndcgAtK, 1 / (1 + 1 / Math.log2(3)))
  assert.equal(binaryOnly.strictRelevantCount, null)
  assert.equal(binaryOnly.strictHits, null)
  assert.equal(binaryOnly.strictPrecisionAtK, null)
  assert.equal(binaryOnly.strictRecallAtK, null)

  // Empty grade sheet has null strict diagnostics when no rel >= 2
  const lowGrades = scoreRetrievalCase(['Alpha'], ['Alpha'], { Alpha: 1 }, 5)
  assert.equal(lowGrades.strictRelevantCount, 0)
  assert.equal(lowGrades.strictPrecisionAtK, null)
  assert.equal(lowGrades.strictRecallAtK, null)
})

test('attribution macroF1 matches metrics.md taxonomy and zero-support rules', () => {
  // Empty cases: all 10 canonical labels inactive, macroF1 is null
  const empty = macroF1([])
  assert.equal(empty.macroF1, null)
  assert.deepEqual(empty.activeLabels, [])
  assert.equal(Object.keys(empty.perLabel).length, CAUSE_LABELS.length)
  for (const label of CAUSE_LABELS) {
    assert.deepEqual(empty.perLabel[label], {
      tp: 0,
      fp: 0,
      fn: 0,
      precision: null,
      recall: null,
      f1: null,
      support: 0,
    })
  }

  // Case 1: duplicates within a single case are deduplicated before TP/FP/FN
  //   competition: TP=1 (case1), FP=1 (case2), FN=0 => P=0.5, R=1.0, F1=2/3, support=1
  //   no_pmf:      TP=1 (case2), FP=0, FN=1 (case1) => P=1.0, R=0.5, F1=2/3, support=2
  //   exhausted_runway: TP=0, FP=1 (case2), FN=0 => P=0, R=null, F1=0, support=0 (active!)
  //   failed_fundraising: TP=0, FP=0, FN=1 (case2) => P=null, R=0, F1=0, support=1 (active!)
  //   Remaining 6 causes: inactive (null)
  const result = macroF1([
    {
      gold: ['competition', 'no_pmf'],
      predicted: ['competition', 'competition'],
    },
    {
      gold: ['no_pmf', 'failed_fundraising'],
      predicted: ['no_pmf', 'competition', 'exhausted_runway'],
    },
  ])

  assert.deepEqual(result.activeLabels, [
    'competition',
    'no_pmf',
    'exhausted_runway',
    'failed_fundraising',
  ])
  assertClose(result.perLabel.competition?.precision ?? null, 0.5)
  assertClose(result.perLabel.competition?.recall ?? null, 1)
  assertClose(result.perLabel.competition?.f1 ?? null, 2 / 3)
  assert.equal(result.perLabel.competition?.support, 1)

  assertClose(result.perLabel.no_pmf?.precision ?? null, 1)
  assertClose(result.perLabel.no_pmf?.recall ?? null, 0.5)
  assertClose(result.perLabel.no_pmf?.f1 ?? null, 2 / 3)
  assert.equal(result.perLabel.no_pmf?.support, 2)

  assert.deepEqual(result.perLabel.exhausted_runway, {
    tp: 0,
    fp: 1,
    fn: 0,
    precision: 0,
    recall: null,
    f1: 0,
    support: 0,
  })
  assert.deepEqual(result.perLabel.failed_fundraising, {
    tp: 0,
    fp: 0,
    fn: 1,
    precision: null,
    recall: 0,
    f1: 0,
    support: 1,
  })
  assert.equal(result.perLabel.founder_conflict?.f1, null)

  const expectedMacro = (2 / 3 + 2 / 3 + 0 + 0) / 4
  assertClose(result.macroF1, expectedMacro)

  // Subset labels option (with duplicate label deduplication)
  const subset = macroF1(
    [{ gold: ['competition', 'no_pmf'], predicted: ['competition', 'no_pmf'] }],
    { labels: ['competition', 'competition', 'governance_problems'] },
  )
  assert.deepEqual(subset.activeLabels, ['competition'])
  assert.equal(subset.macroF1, 1)
  assert.equal(subset.perLabel.no_pmf, undefined)
  assert.equal(subset.perLabel.governance_problems?.f1, null)

  // Null-prototype map prevents prototype pollution and rejects unknown labels
  assert.equal(Object.getPrototypeOf(result.perLabel), null)
  assert.throws(
    () =>
      macroF1([], {
        labels: ['__proto__' as unknown as (typeof CAUSE_LABELS)[number]],
      }),
    RangeError,
  )
  assert.throws(
    () =>
      macroF1([], {
        labels: ['not_a_real_cause' as unknown as (typeof CAUSE_LABELS)[number]],
      }),
    RangeError,
  )
})

test('attribution unsupportedAttributionRate handles arrays, sets, and empty input', () => {
  assert.equal(unsupportedAttributionRate([], ['S01']), null)
  assert.equal(unsupportedAttributionRate([], new Set()), null)

  const predicted = [
    { label: 'no_pmf' as const, source_ids: ['S01'] }, // supported
    { label: 'competition' as const, source_ids: ['BAD', 'S02'] }, // supported (>= 1 valid)
    { label: 'exhausted_runway' as const, source_ids: [] }, // unsupported
    { label: 'founder_conflict' as const, source_ids: ['DANGLING'] }, // unsupported
  ]

  assertClose(unsupportedAttributionRate(predicted, ['S01', 'S02']), 2 / 4)
  assertClose(unsupportedAttributionRate(predicted, new Set(['S01', 'S02'])), 2 / 4)
  assert.equal(unsupportedAttributionRate(predicted, []), 1)

  // Empty or whitespace-only source IDs never count as valid support
  assert.equal(
    unsupportedAttributionRate(
      [
        { label: 'no_pmf', source_ids: [''] },
        { label: 'competition', source_ids: ['   '] },
      ],
      ['', '   '],
    ),
    1,
  )
})

test('temporal helpers filter backtest sources and flag leakage', () => {
  const sources: SupportingSource[] = [
    makeSource({ id: 'PRE', available_at_cutoff: true, reveals_outcome: false }),
    makeSource({
      id: 'POST',
      published_at: '2020-01-01',
      available_at_cutoff: false,
      reveals_outcome: false,
    }),
    makeSource({ id: 'OUTCOME', available_at_cutoff: true, reveals_outcome: true }),
    makeSource({ id: 'BOTH', available_at_cutoff: false, reveals_outcome: true }),
  ]

  assert.deepEqual(
    filterBacktestSources(sources).map((s) => s.id),
    ['PRE'],
  )

  const clean = checkTemporalLeakage(['PRE'], sources)
  assert.deepEqual(clean, {
    leaked: false,
    postCutoffIds: [],
    outcomeRevealingIds: [],
    unknownIds: [],
  })

  const empty = checkTemporalLeakage([], sources)
  assert.equal(empty.leaked, false)

  const leaked = checkTemporalLeakage(
    ['PRE', 'POST', 'POST', 'OUTCOME', 'BOTH', 'MISSING', 'MISSING'],
    sources,
  )
  assert.deepEqual(leaked, {
    leaked: true,
    postCutoffIds: ['POST', 'BOTH'],
    outcomeRevealingIds: ['OUTCOME', 'BOTH'],
    unknownIds: ['MISSING'],
  })

  // Duplicate source IDs: a later clean entry must never mask an earlier leaky entry
  const duplicateLeakySources: SupportingSource[] = [
    makeSource({ id: 'DUP_POST', available_at_cutoff: false, reveals_outcome: false }),
    makeSource({ id: 'DUP_POST', available_at_cutoff: true, reveals_outcome: false }),
    makeSource({ id: 'DUP_OUT', available_at_cutoff: true, reveals_outcome: true }),
    makeSource({ id: 'DUP_OUT', available_at_cutoff: true, reveals_outcome: false }),
  ]
  assert.deepEqual(checkTemporalLeakage(['DUP_POST', 'DUP_OUT'], duplicateLeakySources), {
    leaked: true,
    postCutoffIds: ['DUP_POST'],
    outcomeRevealingIds: ['DUP_OUT'],
    unknownIds: [],
  })
})

test('temporal citationValidity validates existence and http(s) URLs', () => {
  assert.equal(citationValidity([], []), null)
  assert.equal(isValidHttpUrl('https://example.com/post?a=1#b'), true)
  assert.equal(isValidHttpUrl('http://example.org'), true)
  assert.equal(isValidHttpUrl('ftp://example.com/file'), false)
  assert.equal(isValidHttpUrl('https://example.com\\bad'), false)
  assert.equal(isValidHttpUrl('https://example.com/\nbad'), false)
  assert.equal(isValidHttpUrl('not-a-url'), false)

  const sources: SupportingSource[] = [
    makeSource({ id: 'OK_HTTPS', url: 'https://example.com/a' }),
    makeSource({ id: 'OK_HTTP', url: 'http://example.org/b' }),
    makeSource({ id: 'BAD_SCHEME', url: 'javascript:alert(1)' }),
    makeSource({ id: 'BAD_URL', url: 'not-a-url' }),
  ]

  assertClose(
    citationValidity(['OK_HTTPS', 'OK_HTTP', 'BAD_SCHEME', 'BAD_URL', 'MISSING'], sources),
    2 / 5,
  )
  assert.equal(citationValidity(['OK_HTTPS', 'OK_HTTP'], sources), 1)
  assert.equal(citationValidity(['MISSING'], sources), 0)

  // Duplicate source IDs: a later valid URL must never mask an earlier invalid URL
  const duplicateUrlSources: SupportingSource[] = [
    makeSource({ id: 'DUP', url: 'javascript:alert(1)' }),
    makeSource({ id: 'DUP', url: 'https://example.com/clean' }),
  ]
  assert.equal(citationValidity(['DUP'], duplicateUrlSources), 0)

  // Mode-aware cutoff/outcome enforcement and breakdown
  const mixedSources: SupportingSource[] = [
    makeSource({ id: 'CLEAN', available_at_cutoff: true, reveals_outcome: false }),
    makeSource({ id: 'POST', available_at_cutoff: false, reveals_outcome: false }),
    makeSource({ id: 'OUTCOME', available_at_cutoff: true, reveals_outcome: true }),
    makeSource({
      id: 'BAD',
      url: 'javascript:alert(1)',
      available_at_cutoff: true,
      reveals_outcome: false,
    }),
  ]
  const breakdown = citationValidityBreakdown(
    ['CLEAN', 'POST', 'OUTCOME', 'BAD', 'MISSING'],
    mixedSources,
    { enforceCutoff: true },
  )
  assert.deepEqual(breakdown, {
    validity: 1 / 5,
    total: 5,
    valid: 1,
    broken_url: 1,
    unmatched_source: 1,
    temporal_leak: 1,
    outcome_leak: 1,
  })
  assertClose(
    citationValidity(['CLEAN', 'POST', 'OUTCOME'], mixedSources, { enforceCutoff: true }),
    1 / 3,
  )
})

test('scoreRetrievalCase excludes target company self-matches and tracks selfMatchCount', () => {
  const res = scoreRetrievalCase(
    ['Acme, Inc.', 'Beta', 'ACME L.L.C.'],
    ['Acme Corp', 'Beta', 'Gamma'],
    undefined,
    5,
    'Acme',
  )
  assert.equal(res.selfMatchCount, 1)
  assert.equal(res.selfMatchLeak, true)
  assert.equal(res.hits, 1)
  assert.equal(res.relevantCount, 2)
  assertClose(res.precisionAtK, 1 / 5)
  assertClose(res.recallAtK, 1 / 2)

  // Self-match at rank 1 must consume its slot and NOT promote rank k+1 into top-k.
  const noPromote = scoreRetrievalCase(
    ['Acme', 'X1', 'X2', 'X3', 'X4', 'Datadog'],
    ['Datadog'],
    undefined,
    5,
    'Acme',
  )
  assert.equal(noPromote.selfMatchCount, 1)
  assert.equal(noPromote.hits, 0)
  assert.equal(noPromote.precisionAtK, 0)
  assert.equal(noPromote.recallAtK, 0)
  assert.equal(noPromote.ndcgAtK, 0)
})

test('manifest hashes frozen evidence/ directory and detects tampering', () => {
  withTempDir((dir) => {
    writeFileSync(join(dir, 'dev.jsonl'), '{"id":"D1"}\n')
    writeFileSync(join(dir, 'held_out.jsonl'), '')
    writeFileSync(join(dir, 'controls.jsonl'), '')
    mkdirSync(join(dir, 'evidence'))
    writeFileSync(join(dir, 'evidence', 'D1.txt'), 'Pre-cutoff excerpt')

    const built = buildManifest(dir, { version: 'v3-baseline', createdAt: '2027-01-01' })
    assert.ok(built.evidence_snapshot_sha256)
    assert.equal(built.manifest.evidence_snapshot_sha256, built.evidence_snapshot_sha256)
    assert.equal(built.evidence_snapshot_sha256, computeEvidenceSnapshotSha256(dir))

    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(built.manifest, null, 2))
    assert.equal(verifyManifest(dir).ok, true)

    writeFileSync(join(dir, 'evidence', 'D1.txt'), 'Tampered excerpt')
    const failed = verifyManifest(dir)
    assert.equal(failed.ok, false)
    assert.ok(failed.errors.some((e) => e.includes('evidence_snapshot_sha256 mismatch')))
  })

  // Dangling symlink at evidence/ must throw instead of silently returning null.
  withTempDir((dir) => {
    symlinkSync('/nonexistent-target-xyz', join(dir, 'evidence'))
    assert.throws(() => computeEvidenceSnapshotSha256(dir), /Invalid evidence directory/)
  })
})

test('manifest helpers hash, count records, build, and verify manifests', () => {
  assert.equal(sha256Hex('hello'), createHash('sha256').update('hello').digest('hex'))
  assert.equal(sha256Hex(Buffer.from('hello')), sha256Hex('hello'))

  assert.equal(countJsonlRecords(''), 0)
  assert.equal(countJsonlRecords('   \n\n\t\r\n'), 0)
  assert.equal(countJsonlRecords('{"id":"1"}\n\n{"id":"2"}\r\n  \n{"id":"3"}'), 3)

  withTempDir((dir) => {
    const devText = '{"id":"D1"}\n\n{"id":"D2"}\n'
    const heldOutText = '{"id":"H1"}\n'
    const controlsText = ''

    writeFileSync(join(dir, 'dev.jsonl'), devText)
    writeFileSync(join(dir, 'held_out.jsonl'), heldOutText)
    writeFileSync(join(dir, 'controls.jsonl'), controlsText)

    const built = buildManifest(dir, {
      version: 'v2',
      createdAt: '2027-01-01',
      notes: 'Frozen test corpus',
    })

    // Strict ManifestSchema compatibility
    assert.equal(ManifestSchema.safeParse(built.manifest).success, true)
    assert.equal(built.manifest.files.dev.path, 'dev.jsonl')
    assert.equal(built.manifest.files.dev.count, 2)
    assert.equal(built.manifest.files.dev.sha256, sha256Hex(devText))
    assert.equal(built.manifest.files.held_out.count, 1)
    assert.equal(built.manifest.files.controls.count, 0)
    assert.equal(built.corpus_sha256, computeCorpusSha256(built.manifest.files))

    // Deterministic corpus_sha256
    const rebuilt = buildManifest(dir, { version: 'v2', createdAt: '2027-01-01' })
    assert.equal(rebuilt.corpus_sha256, built.corpus_sha256)

    // Verify succeeds on intact dataset
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(built.manifest, null, 2))
    const okResult = verifyManifest(dir, { expectedCorpusSha256: built.corpus_sha256 })
    assert.equal(okResult.ok, true)
    assert.deepEqual(okResult.errors, [])
    assert.equal(okResult.corpus_sha256, built.corpus_sha256)

    // Expected corpus_sha256 mismatch fails
    const badExpected = verifyManifest(dir, { expectedCorpusSha256: '0'.repeat(64) })
    assert.equal(badExpected.ok, false)
    assert.ok(badExpected.errors.some((e) => e.includes('expected digest')))

    // Tampered file fails hash + count + corpus_sha256 checks
    writeFileSync(join(dir, 'held_out.jsonl'), '{"id":"H1"}\n{"id":"H2"}\n')
    const tampered = verifyManifest(dir)
    assert.equal(tampered.ok, false)
    assert.ok(tampered.errors.some((e) => e.includes('files.held_out.sha256 mismatch')))
    assert.ok(tampered.errors.some((e) => e.includes('files.held_out.count mismatch')))
    assert.ok(tampered.errors.some((e) => e.includes('corpus_sha256 mismatch')))

    // Restore file and test path mismatch
    writeFileSync(join(dir, 'held_out.jsonl'), heldOutText)
    const wrongPath = {
      ...built.manifest,
      files: {
        ...built.manifest.files,
        dev: { ...built.manifest.files.dev, path: 'renamed.jsonl' },
      },
    }
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(wrongPath, null, 2))
    const pathFail = verifyManifest(dir)
    assert.equal(pathFail.ok, false)
    assert.ok(pathFail.errors.some((e) => e.includes('files.dev.path mismatch')))

    // Schema failure (extra unknown key)
    writeFileSync(
      join(dir, 'manifest.json'),
      JSON.stringify({ ...built.manifest, extra: true }, null, 2),
    )
    const schemaFail = verifyManifest(dir)
    assert.equal(schemaFail.ok, false)
    assert.ok(schemaFail.errors.length > 0)

    // Invalid JSON manifest
    writeFileSync(join(dir, 'manifest.json'), '{bad json')
    const jsonFail = verifyManifest(dir)
    assert.equal(jsonFail.ok, false)
    assert.ok(jsonFail.errors[0]?.includes('failed to read or parse JSON'))

    // Missing split file
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(built.manifest, null, 2))
    rmSync(join(dir, 'controls.jsonl'))
    const missingSplit = verifyManifest(dir)
    assert.equal(missingSplit.ok, false)
    assert.ok(
      missingSplit.errors.some((e) =>
        e.includes("Missing or unreadable split file 'controls.jsonl'"),
      ),
    )
  })
})
