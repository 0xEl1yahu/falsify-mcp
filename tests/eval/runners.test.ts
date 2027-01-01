import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import {
  EXPERIMENT_MATRIX,
  assertPinnedModel,
  assertValidRunId,
  buildRunMetadata,
  lookupGitProvenance,
  runExperiment,
  writeRunDir,
} from '../../eval/runners/index.ts'
import type { ExperimentId, SearchResult } from '../../eval/runners/index.ts'
import type { RiskLevel } from '../../src/domain/types.ts'
import { RunMetadataSchema } from '../../eval/schema/validate.ts'
import type { EvalCase } from '../../eval/schema/validate.ts'
import { buildManifest, verifyManifest } from '../../eval/scorers/manifest.ts'
import type { CategoryStats } from '../../src/domain/types.ts'

const REPO_ROOT = resolve(import.meta.dirname, '..', '..')
const V2_DATASET_DIR = join(REPO_ROOT, 'eval/datasets/v2')
const COMPARISON_DIR = join(REPO_ROOT, 'eval/runs/2027-01-01-baseline-v0.8-vs-hardened-v0.8')

function createTempDataset(
  devCases: EvalCase[],
  heldOutCases: EvalCase[] = [],
  options: { withEvidence?: boolean } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'falsify-runners-test-'))
  writeFileSync(
    join(dir, 'dev.jsonl'),
    devCases.map((c) => JSON.stringify(c)).join('\n') + (devCases.length ? '\n' : ''),
  )
  writeFileSync(
    join(dir, 'held_out.jsonl'),
    heldOutCases.map((c) => JSON.stringify(c)).join('\n') + (heldOutCases.length ? '\n' : ''),
  )
  writeFileSync(join(dir, 'controls.jsonl'), '')
  if (options.withEvidence !== false) {
    mkdirSync(join(dir, 'evidence'))
    writeFileSync(
      join(dir, 'evidence', 'snapshot.json'),
      JSON.stringify(
        devCases.concat(heldOutCases).map((c) => ({
          id: c.id,
          allowed_sources: c.supporting_sources.filter(
            (s) => s.available_at_cutoff && !s.reveals_outcome,
          ),
        })),
      ),
    )
  }
  const built = buildManifest(dir, {
    version: 'v2-test',
    createdAt: '2027-01-01',
  })
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(built.manifest, null, 2) + '\n')
  return {
    dir,
    corpusSha256: built.corpus_sha256,
    evidenceSnapshotSha256: built.evidence_snapshot_sha256,
  }
}

const SAMPLE_CASE: EvalCase = {
  id: 'T01',
  company: 'Acme Test Co',
  category: 'Developer Tools',
  idea_blinded: 'A developer telemetry API for serverless runtimes.',
  assessment_cutoff: '2023-01-01',
  outcome: 'shutdown',
  causes: [
    {
      label: 'competition',
      role: 'primary',
      confidence: 'founder_postmortem',
      source_ids: ['S2'],
    },
  ],
  externally_observable_signals: ['Crowded observability incumbents'],
  internal_only_signals: ['Burn rate'],
  supporting_sources: [
    {
      id: 'S1',
      url: 'https://example.com/pre-cutoff',
      published_at: '2022-06-01',
      retrieved_at: '2027-01-01',
      available_at_cutoff: true,
      reveals_outcome: false,
    },
    {
      id: 'S2',
      url: 'https://example.com/postmortem',
      published_at: '2024-02-01',
      retrieved_at: '2027-01-01',
      available_at_cutoff: false,
      reveals_outcome: true,
    },
    {
      id: 'S3',
      url: 'https://example.com/leaky-pre-cutoff',
      published_at: '2022-12-15',
      retrieved_at: '2027-01-01',
      available_at_cutoff: true,
      reveals_outcome: true,
    },
  ],
  comparable_companies: ['Datadog', 'Honeycomb'],
  changed_conditions: [],
  split: 'dev',
}

const SKEWED_STATS: CategoryStats = {
  url: 'https://www.loot-drop.io/deep-dive/developer-tools',
  failures: 100,
  sharesPercent: {
    Competition: 80,
    'No Market Need': 5,
    'Unit Economics': 5,
    'Product/Tech Failure': 5,
    'Legal/Regulatory': 5,
  },
  capital: '$1B',
  averageYears: '3.5',
}

const FIXED_MODEL = {
  provider: 'example',
  name: 'test-model',
  release: '2026-12-01',
}

describe('eval/runners matrix config', () => {
  it('defines exact E0-E4 configurations matching docs/eval-v2-design.md §5', () => {
    assert.deepEqual(EXPERIMENT_MATRIX.E0, {
      id: 'E0',
      promptMode: 'baseline',
      useWebSearch: true,
      useLootDrop: false,
      scoringMode: 'none',
    })
    assert.deepEqual(EXPERIMENT_MATRIX.E1, {
      id: 'E1',
      promptMode: 'structured',
      useWebSearch: true,
      useLootDrop: false,
      scoringMode: 'none',
    })
    assert.deepEqual(EXPERIMENT_MATRIX.E2, {
      id: 'E2',
      promptMode: 'structured',
      useWebSearch: true,
      useLootDrop: true,
      scoringMode: 'none',
    })
    assert.deepEqual(EXPERIMENT_MATRIX.E3, {
      id: 'E3',
      promptMode: 'structured',
      useWebSearch: true,
      useLootDrop: true,
      scoringMode: 'historical',
    })
    assert.deepEqual(EXPERIMENT_MATRIX.E4, {
      id: 'E4',
      promptMode: 'structured',
      useWebSearch: true,
      useLootDrop: true,
      scoringMode: 'equal',
    })
  })
})

describe('eval/runners provenance', () => {
  it('validates pinned RunMetadata and rejects missing or floating model releases', () => {
    const metadata = buildRunMetadata({
      runId: '2027-01-01-e3-dev',
      experiment: 'E3',
      mode: 'live-search',
      split: 'dev',
      datasetDir: V2_DATASET_DIR,
      model: FIXED_MODEL,
      promptCommit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      scoringCommit: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      scoringVersion: '0.8.0',
      ranAt: '2027-01-01T00:00:00Z',
    })

    assert.equal(RunMetadataSchema.safeParse(metadata).success, true)
    assert.equal(metadata.corpus_sha256, verifyManifest(V2_DATASET_DIR).corpus_sha256)
    assert.equal(metadata.evidence_snapshot_sha256, null)

    // Backtest without frozen evidence snapshot must fail closed.
    assert.throws(
      () =>
        buildRunMetadata({
          runId: '2027-01-01-e3-backtest-no-snap',
          experiment: 'E3',
          mode: 'backtest',
          split: 'dev',
          datasetDir: V2_DATASET_DIR,
          model: FIXED_MODEL,
          promptCommit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          scoringCommit: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          scoringVersion: '0.8.0',
          ranAt: '2027-01-01T00:00:00Z',
        }),
      /requires a verified frozen evidence snapshot/,
    )

    // Changelog anchor verification rejects unknown anchors when enabled.
    assert.throws(
      () =>
        buildRunMetadata({
          runId: '2027-01-01-bad-changelog',
          experiment: 'E0',
          mode: 'live-search',
          split: 'dev',
          datasetDir: V2_DATASET_DIR,
          repoRoot: REPO_ROOT,
          verifyChangelogRefs: true,
          promptCommit: '0000000',
          scoringCommit: '0000000',
          model: FIXED_MODEL,
          scoringVersion: '0.8.0',
          ranAt: '2027-01-01T00:00:00Z',
        }),
      /Changelog anchor/,
    )

    for (const badRelease of [
      '',
      '   ',
      'latest',
      'Preview',
      'main',
      'master',
      'head',
      'canary',
      'nightly',
      'beta',
      'alpha',
      'edge',
      'stable',
      'default',
      'current',
      'next',
      'dev',
      'prod',
      'claude-sonnet-latest',
      'claude-sonnet-preview',
      'gpt-4o-beta',
      'model-main',
      'model_nightly',
      'v1.0.beta',
      'claude latest',
      'gpt-4o preview',
      'model+main',
      'model@nightly',
      'model=beta',
      'model,dev',
    ]) {
      assert.throws(
        () =>
          assertPinnedModel({
            provider: 'example',
            name: 'model',
            release: badRelease,
          }),
        /model\.release/,
      )
    }

    for (const goodRelease of [
      '2026-12-01',
      '20250514',
      'v1.2.3',
      'claude-sonnet-4-20250514',
      'gpt-4.1-2025-04-14',
    ]) {
      assert.equal(
        assertPinnedModel({
          provider: 'example',
          name: 'model',
          release: goodRelease,
        }).release,
        goodRelease,
      )
    }

    for (const badRunId of [
      '',
      '.',
      '..',
      '../escape',
      'foo/bar',
      'foo\\bar',
      'bad\0id',
      'run..id',
      'has space',
    ]) {
      assert.throws(() => assertValidRunId(badRunId), /Invalid run_id/)
      assert.throws(
        () =>
          buildRunMetadata({
            runId: badRunId,
            experiment: 'E0',
            mode: 'backtest',
            split: 'dev',
            datasetDir: V2_DATASET_DIR,
            model: FIXED_MODEL,
            promptCommit: 'aaaaaaa',
            scoringCommit: 'bbbbbbb',
            scoringVersion: '0.8.0',
            ranAt: '2027-01-01T00:00:00Z',
          }),
        /Invalid run_id/,
      )
    }

    assert.throws(
      () =>
        buildRunMetadata({
          runId: 'bad-corpus',
          experiment: 'E0',
          mode: 'backtest',
          split: 'dev',
          datasetDir: V2_DATASET_DIR,
          expectedCorpusSha256: '0'.repeat(64),
          model: FIXED_MODEL,
          promptCommit: 'aaaaaaa',
          scoringCommit: 'bbbbbbb',
          scoringVersion: '0.8.0',
          ranAt: '2027-01-01T00:00:00Z',
        }),
      /corpus_sha256 mismatch/,
    )
  })

  it('rejects tampered dataset manifests', () => {
    const { dir } = createTempDataset([SAMPLE_CASE])
    try {
      writeFileSync(join(dir, 'controls.jsonl'), '{"tampered":true}\n')
      assert.throws(
        () =>
          buildRunMetadata({
            runId: 'tampered-run',
            experiment: 'E0',
            mode: 'backtest',
            split: 'dev',
            datasetDir: dir,
            model: FIXED_MODEL,
            promptCommit: 'aaaaaaa',
            scoringCommit: 'bbbbbbb',
            scoringVersion: '0.8.0',
            ranAt: '2027-01-01T00:00:00Z',
          }),
        /manifest verification failed/,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('falls back cleanly in lookupGitProvenance when not in a git repo', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'falsify-no-git-'))
    try {
      const prov = lookupGitProvenance(tempDir, {
        fallbackHeadCommit: 'fallback-head',
        fallbackPromptCommit: 'fallback-prompt',
      })
      assert.equal(prov.headCommit, 'fallback-head')
      assert.equal(prov.promptCommit, 'fallback-prompt')
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })
})

describe('eval/runners controlled experiment execution', () => {
  it('enforces Loot Drop and scoring isolation across E0-E4', async () => {
    const { dir, corpusSha256 } = createTempDataset([SAMPLE_CASE])
    const outDir = join(dir, 'run-out')
    try {
      const answers = {
        'Market Crowding & Differentiation': { level: 2 as const, evidence: 'Strong crowding' },
        'Buyer Pain & Switching Urgency': { level: 0 as const, evidence: 'Clear pain' },
        'Structural Unit Economics': { level: 0 as const, evidence: 'Good margins' },
        'Technical & Distribution Feasibility': { level: 0 as const, evidence: 'Proven tech' },
        'Legal & Regulatory Exposure': { level: 0 as const, evidence: 'Standard compliance' },
      }

      const run = async (experiment: ExperimentId) => {
        let ldCalls = 0
        const report = await runExperiment({
          runId: `test-${experiment.toLowerCase()}-dev`,
          experiment,
          mode: 'backtest',
          split: 'dev',
          datasetDir: dir,
          expectedCorpusSha256: corpusSha256,
          lootDropSnapshotDate: '2022-12-01',
          lootDropSnapshotSha256: 'd'.repeat(64),
          model: FIXED_MODEL,
          promptCommit: 'aaaaaaa',
          scoringCommit: 'bbbbbbb',
          scoringVersion: '0.8.0',
          ranAt: '2027-01-01T00:00:00Z',
          lootDropReader: async () => {
            ldCalls += 1
            return SKEWED_STATS
          },
          hostProvider: () => ({
            comparableCompanies: ['Datadog'],
            predictedCauses: [{ label: 'competition', source_ids: ['S1'] }],
            citedSourceIds: ['S1'],
            answers,
          }),
        })
        return { report, ldCalls }
      }

      const e0 = await run('E0')
      const e1 = await run('E1')
      const e2 = await run('E2')
      const e3 = await run('E3')
      const e4 = await run('E4')

      assert.equal(e0.ldCalls, 0)
      assert.deepEqual(e0.report.results[0].queries, [])
      assert.equal(e0.report.results[0].score.riskScore, null)
      assert.equal(e1.ldCalls, 0)
      assert.equal(e1.report.results[0].score.riskScore, null)

      assert.equal(e2.ldCalls, 1)
      assert.equal(e2.report.results[0].score.riskScore, null)

      // E3 historical weights: Competition has 80% weight at level 2 (100) -> 80.
      assert.equal(e3.ldCalls, 1)
      assert.equal(e3.report.results[0].score.riskScore, 80)
      assert.equal(e3.report.results[0].score.weightedScore, 80)

      // E4 equal weights: 1 of 5 dims at level 2 (100), others 0 -> 20.
      assert.equal(e4.ldCalls, 1)
      assert.equal(e4.report.results[0].score.riskScore, 20)
      assert.equal(e4.report.results[0].score.weightedScore, null)

      assert.equal(e3.report.metrics.temporal.leakageCaseCount, 0)
      assert.equal(e3.report.metrics.temporal.meanCitationValidity, 1)
      assert.equal(e3.report.metrics.attribution.macroF1, 1)
      assert.equal(e3.report.metrics.attribution.meanUnsupportedAttributionRate, 0)
      assert.equal(e3.report.metrics.retrieval.meanPrecisionAtK, 0.2)
      assert.equal(e3.report.metrics.retrieval.meanRecallAtK, 0.5)

      writeRunDir(outDir, e3.report)
      assert.equal(JSON.parse(readFileSync(join(outDir, 'metadata.json'), 'utf8')).experiment, 'E3')
      assert.equal(JSON.parse(readFileSync(join(outDir, 'metrics.json'), 'utf8')).caseCount, 1)
      assert.equal(JSON.parse(readFileSync(join(outDir, 'results.json'), 'utf8')).length, 1)
      assert.match(readFileSync(join(outDir, 'summary.md'), 'utf8'), /test-e3-dev/)

      assert.throws(
        () => writeRunDir(join(dir, '..', 'escape-out'), e3.report, { baseDir: dir }),
        /outside baseDir/,
      )

      const outsideDir = mkdtempSync(join(tmpdir(), 'falsify-symlink-outside-'))
      try {
        const escapeLink = join(dir, 'link-escape')
        symlinkSync(outsideDir, escapeLink)
        assert.throws(
          () => writeRunDir(join(escapeLink, 'nested-run'), e3.report, { baseDir: dir }),
          /outside baseDir/,
        )
      } finally {
        rmSync(outsideDir, { recursive: true, force: true })
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('filters backtest sources strictly, blinds provider cases, filters searchResults, and flags leaked citations', async () => {
    const { dir } = createTempDataset([SAMPLE_CASE])
    try {
      let seenSearchSourceIds: string[] = []
      let seenHostSourceIds: string[] = []
      let seenSearchCaseKeys: string[] = []
      let seenHostCaseKeys: string[] = []
      let seenHostSearchIds: string[] = []
      let seenHostCaseRef = ''

      const report = await runExperiment({
        runId: 'test-backtest-leak',
        experiment: 'E1',
        mode: 'backtest',
        split: 'dev',
        datasetDir: dir,
        model: FIXED_MODEL,
        promptCommit: 'aaaaaaa',
        scoringCommit: 'bbbbbbb',
        scoringVersion: '0.8.0',
        ranAt: '2027-01-01T00:00:00Z',
        searchProvider: ({ evalCase, allowedSources }) => {
          seenSearchSourceIds = allowedSources.map((s) => s.id)
          seenSearchCaseKeys = Object.keys(evalCase)
          const results: SearchResult[] = [
            {
              id: 'S1',
              url: 'https://example.com/pre-cutoff',
              published_at: '2022-06-01',
              available_at_cutoff: true,
              reveals_outcome: false,
            },
            {
              id: 'S2',
              url: 'https://example.com/postmortem',
            },
            {
              id: 'S_URL_MATCH',
              url: 'https://example.com/postmortem/',
            },
            {
              id: 'S_POST_DATE',
              url: 'https://example.com/newer-article',
              published_at: '2023-06-01',
            },
            {
              id: 'S_SPOOFED_ALLOW',
              url: 'https://evil.example/unapproved',
              published_at: '2020-01-01',
              available_at_cutoff: true,
              reveals_outcome: false,
            },
            {
              id: 'S_FLAGGED_POST',
              url: 'https://example.com/post',
              available_at_cutoff: false,
              reveals_outcome: false,
            },
            {
              id: 'S_FLAGGED_OUTCOME',
              url: 'https://example.com/outcome',
              available_at_cutoff: true,
              reveals_outcome: true,
            },
          ]
          // Mutate searchProvider's case clone; hostProvider must stay untouched.
          evalCase.supporting_sources![0].url = 'https://mutated.example/'
          return results
        },
        hostProvider: ({ evalCase, allowedSources, searchResults }) => {
          seenHostSourceIds = allowedSources.map((s) => s.id)
          seenHostCaseKeys = Object.keys(evalCase)
          seenHostSearchIds = searchResults.map((r) => r.id)
          seenHostCaseRef = evalCase.case_ref
          assert.equal(evalCase.supporting_sources![0].url, 'https://example.com/pre-cutoff')
          return {
            comparableCompanies: ['Acme Test Co, Inc.', 'Datadog'],
            citedSourceIds: ['S1', 'S3', 'S999'],
            // S2 is hidden ONLY inside predictedCauses[].source_ids.
            predictedCauses: [{ label: 'competition', source_ids: ['S2'] }],
          }
        },
      })

      assert.deepEqual(seenSearchSourceIds, ['S1'])
      assert.deepEqual(seenHostSourceIds, ['S1'])
      assert.deepEqual(seenHostSearchIds, ['S1'])
      assert.equal(seenHostCaseRef, 'case_001')
      assert.ok(report.results[0].warnings.some((w) => w.includes('Dropped 6 search result(s)')))

      const forbiddenKeys = [
        'id',
        'outcome',
        'causes',
        'company',
        'externally_observable_signals',
        'internal_only_signals',
        'comparable_companies',
        'changed_conditions',
        'split',
        'evidence_gaps',
        'notes',
        'legacy_id',
      ]
      for (const key of forbiddenKeys) {
        assert.equal(seenSearchCaseKeys.includes(key), false, `searchProvider saw '${key}'`)
        assert.equal(seenHostCaseKeys.includes(key), false, `hostProvider saw '${key}'`)
      }

      const leak = report.results[0].temporalLeakage
      assert.equal(leak.leaked, true)
      assert.deepEqual(leak.postCutoffIds, ['S2'])
      assert.deepEqual(leak.outcomeRevealingIds, ['S3', 'S2'])
      assert.deepEqual(leak.unknownIds, ['S999'])
      assert.equal(report.metrics.temporal.leakageCaseCount, 1)
      assert.equal(report.metrics.temporal.postCutoffLeakCount, 1)
      assert.equal(report.metrics.temporal.outcomeRevealingLeakCount, 2)
      assert.equal(report.metrics.temporal.unknownCitationLeakCount, 1)
      assert.equal(report.metrics.retrieval.selfMatchLeakCount, 1)
      assert.equal(report.metrics.temporal.entityNameLeakCount, 1)
      assert.equal(report.results[0].retrieval.hits, 1)
      assert.equal(report.results[0].citationBreakdown.validity, 0.25)
      assert.equal(report.results[0].citationBreakdown.temporal_leak, 1)
      assert.equal(report.results[0].citationBreakdown.outcome_leak, 2)
      assert.equal(report.results[0].citationBreakdown.unmatched_source, 1)
      assert.equal(report.results[0].unsupportedAttributionRate, 1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('computes normalized effective weights in E4 and rejects invalid risk levels', async () => {
    const { dir } = createTempDataset([SAMPLE_CASE])
    try {
      const partialReport = await runExperiment({
        runId: 'test-e4-partial',
        experiment: 'E4',
        mode: 'backtest',
        split: 'dev',
        datasetDir: dir,
        lootDropSnapshotDate: '2022-12-01',
        lootDropSnapshotSha256: 'd'.repeat(64),
        model: FIXED_MODEL,
        promptCommit: 'aaaaaaa',
        scoringCommit: 'bbbbbbb',
        scoringVersion: '0.8.0',
        ranAt: '2027-01-01T00:00:00Z',
        lootDropReader: async () => SKEWED_STATS,
        hostProvider: () => ({
          answers: {
            'Market Crowding & Differentiation': { level: 2, evidence: 'Crowded' },
            'Buyer Pain & Switching Urgency': { level: 0, evidence: 'Strong pain' },
          },
        }),
      })
      assert.equal(partialReport.results[0].score.riskScore, 50)
      assert.equal(partialReport.results[0].score.coveragePercent, 40)
      assert.deepEqual(partialReport.results[0].score.weightsUsed, {
        'Market Crowding & Differentiation': 0.5,
        'Buyer Pain & Switching Urgency': 0.5,
        'Structural Unit Economics': 0,
        'Technical & Distribution Feasibility': 0,
        'Legal & Regulatory Exposure': 0,
      })

      const emptyReport = await runExperiment({
        runId: 'test-e4-empty',
        experiment: 'E4',
        mode: 'backtest',
        split: 'dev',
        datasetDir: dir,
        lootDropSnapshotDate: '2022-12-01',
        lootDropSnapshotSha256: 'd'.repeat(64),
        model: FIXED_MODEL,
        promptCommit: 'aaaaaaa',
        scoringCommit: 'bbbbbbb',
        scoringVersion: '0.8.0',
        ranAt: '2027-01-01T00:00:00Z',
        lootDropReader: async () => SKEWED_STATS,
        hostProvider: () => ({ answers: {} }),
      })
      assert.equal(emptyReport.results[0].score.riskScore, null)
      assert.equal(emptyReport.results[0].score.weightsUsed, null)

      for (const badLevel of [99, Number.NaN]) {
        await assert.rejects(
          () =>
            runExperiment({
              runId: 'test-e4-bad-level',
              experiment: 'E4',
              mode: 'backtest',
              split: 'dev',
              datasetDir: dir,
              lootDropSnapshotDate: '2022-12-01',
              lootDropSnapshotSha256: 'd'.repeat(64),
              model: FIXED_MODEL,
              promptCommit: 'aaaaaaa',
              scoringCommit: 'bbbbbbb',
              scoringVersion: '0.8.0',
              ranAt: '2027-01-01T00:00:00Z',
              lootDropReader: async () => SKEWED_STATS,
              hostProvider: () => ({
                answers: {
                  'Market Crowding & Differentiation': {
                    level: badLevel as unknown as RiskLevel,
                    evidence: 'Invalid',
                  },
                },
              }),
            }),
          RangeError,
        )
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('blinds live-search universally, excludes post-cutoff Loot Drop, guards held_out, and rejects null cutoff in backtest', async () => {
    const { dir } = createTempDataset(
      [SAMPLE_CASE],
      [{ ...SAMPLE_CASE, id: 'H01', company: 'Beta', split: 'held_out' }],
    )
    try {
      let liveKeys: string[] = []
      const liveReport = await runExperiment({
        runId: 'test-live-blind',
        experiment: 'E0',
        mode: 'live-search',
        split: 'dev',
        datasetDir: dir,
        model: FIXED_MODEL,
        promptCommit: 'aaaaaaa',
        scoringCommit: 'bbbbbbb',
        scoringVersion: '0.8.0',
        ranAt: '2027-01-01T00:00:00Z',
        searchProvider: ({ allowedSources }) => {
          assert.deepEqual(allowedSources, [])
          return []
        },
        hostProvider: ({ evalCase, allowedSources }) => {
          liveKeys = Object.keys(evalCase)
          assert.equal(evalCase.case_ref, 'case_001')
          assert.deepEqual(allowedSources, [])
          return {
            rationale: 'clean response',
            answers: {
              'Market Crowding & Differentiation': {
                level: 1,
                evidence: 'mentions t01_postmortem',
              },
            },
          }
        },
      })
      assert.deepEqual(liveKeys.sort(), ['case_ref', 'category', 'idea_blinded'])
      assert.equal(liveReport.metadata.evidence_snapshot_sha256, null)
      assert.equal(liveReport.metadata.lootdrop_snapshot_sha256, null)
      assert.equal(liveReport.metrics.temporal.entityNameLeakCount, 1)

      // Post-cutoff / unverified Loot Drop excluded fail-closed in backtest.
      const excludedReport = await runExperiment({
        runId: 'test-ld-excluded',
        experiment: 'E3',
        mode: 'backtest',
        split: 'dev',
        datasetDir: dir,
        lootDropSnapshotDate: '2025-01-01',
        lootDropSnapshotSha256: 'e'.repeat(64),
        model: FIXED_MODEL,
        promptCommit: 'aaaaaaa',
        scoringCommit: 'bbbbbbb',
        scoringVersion: '0.8.0',
        ranAt: '2027-01-01T00:00:00Z',
        lootDropReader: async () => SKEWED_STATS,
        hostProvider: ({ categoryData }) => {
          assert.equal(categoryData, null)
          return {}
        },
      })
      assert.equal(excludedReport.metrics.lootDropExcludedCount, 1)
      assert.equal(excludedReport.metrics.scoredCaseCount, 0)
      assert.equal(excludedReport.results[0].score.riskScore, null)
      assert.equal(excludedReport.metadata.lootdrop_snapshot_sha256, null)

      // held_out split throws without confirmHeldOutMilestone: true
      await assert.rejects(
        () =>
          runExperiment({
            runId: 'test-held-out-guard',
            experiment: 'E0',
            mode: 'live-search',
            split: 'held_out',
            datasetDir: dir,
            model: FIXED_MODEL,
            promptCommit: 'aaaaaaa',
            scoringCommit: 'bbbbbbb',
            scoringVersion: '0.8.0',
            ranAt: '2027-01-01T00:00:00Z',
            hostProvider: () => ({}),
          }),
        /confirmHeldOutMilestone/,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }

    const { dir: nullCutoffDir } = createTempDataset([
      {
        ...SAMPLE_CASE,
        assessment_cutoff: null,
        evidence_gaps: ['missing_assessment_cutoff'],
        supporting_sources: [],
        causes: [],
      },
    ])
    try {
      await assert.rejects(
        () =>
          runExperiment({
            runId: 'test-null-cutoff',
            experiment: 'E0',
            mode: 'backtest',
            split: 'dev',
            datasetDir: nullCutoffDir,
            model: FIXED_MODEL,
            promptCommit: 'aaaaaaa',
            scoringCommit: 'bbbbbbb',
            scoringVersion: '0.8.0',
            ranAt: '2027-01-01T00:00:00Z',
            hostProvider: () => ({}),
          }),
        /assessment_cutoff: null/,
      )
    } finally {
      rmSync(nullCutoffDir, { recursive: true, force: true })
    }
  })

  it('rejects duplicate case IDs, invalid k on empty splits, and warns when plan() throws', async () => {
    const { dir } = createTempDataset([SAMPLE_CASE, { ...SAMPLE_CASE, company: 'Other Co' }])
    try {
      await assert.rejects(
        () =>
          runExperiment({
            runId: 'test-proto-exp',
            experiment: 'toString' as unknown as ExperimentId,
            mode: 'backtest',
            split: 'dev',
            datasetDir: dir,
            model: FIXED_MODEL,
            promptCommit: 'aaaaaaa',
            scoringCommit: 'bbbbbbb',
            scoringVersion: '0.8.0',
            ranAt: '2027-01-01T00:00:00Z',
            hostProvider: () => ({}),
          }),
        /Unsupported experiment/,
      )

      await assert.rejects(
        () =>
          runExperiment({
            runId: 'test-dup-id',
            experiment: 'E0',
            mode: 'backtest',
            split: 'dev',
            datasetDir: dir,
            model: FIXED_MODEL,
            promptCommit: 'aaaaaaa',
            scoringCommit: 'bbbbbbb',
            scoringVersion: '0.8.0',
            ranAt: '2027-01-01T00:00:00Z',
            hostProvider: () => ({}),
          }),
        /Duplicate case id 'T01'/,
      )

      for (const badK of [-1, 0, 1.5, Number.NaN]) {
        await assert.rejects(
          () =>
            runExperiment({
              runId: 'test-bad-k',
              experiment: 'E0',
              mode: 'backtest',
              split: 'control',
              k: badK,
              datasetDir: dir,
              model: FIXED_MODEL,
              promptCommit: 'aaaaaaa',
              scoringCommit: 'bbbbbbb',
              scoringVersion: '0.8.0',
              ranAt: '2027-01-01T00:00:00Z',
              hostProvider: () => ({}),
            }),
          RangeError,
        )
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }

    const { dir: warnDir } = createTempDataset([{ ...SAMPLE_CASE, idea_blinded: '---' }])
    try {
      const report = await runExperiment({
        runId: 'test-plan-warning',
        experiment: 'E1',
        mode: 'backtest',
        split: 'dev',
        datasetDir: warnDir,
        model: FIXED_MODEL,
        promptCommit: 'aaaaaaa',
        scoringCommit: 'bbbbbbb',
        scoringVersion: '0.8.0',
        ranAt: '2027-01-01T00:00:00Z',
        hostProvider: () => ({}),
      })
      assert.deepEqual(report.results[0].queries, [])
      assert.ok(report.results[0].warnings.some((w) => w.includes("plan() failed for 'T01'")))
    } finally {
      rmSync(warnDir, { recursive: true, force: true })
    }
  })
})

describe('eval/runs baseline comparison artifacts', () => {
  it('records verified corpus hash, baseline SHA, and valid split counts', () => {
    const verification = verifyManifest(V2_DATASET_DIR)
    assert.equal(verification.ok, true)

    const metadata = JSON.parse(readFileSync(join(COMPARISON_DIR, 'metadata.json'), 'utf8')) as {
      corpus_sha256: string
      baseline_ref: string
    }
    const metrics = JSON.parse(readFileSync(join(COMPARISON_DIR, 'metrics.json'), 'utf8')) as {
      splits: {
        dev: { caseCount: number }
        held_out: { caseCount: number }
      }
      probes: { total: number; hardenedPassed: number }
    }
    const summary = readFileSync(join(COMPARISON_DIR, 'summary.md'), 'utf8')

    assert.equal(metadata.corpus_sha256, verification.corpus_sha256)
    assert.equal(metadata.baseline_ref, '0f128ff3f58c6b1c43480d97b0ee42f7481b2c71')
    assert.equal(metrics.splits.dev.caseCount, 17)
    assert.equal(metrics.splits.held_out.caseCount, 12)
    assert.ok(metrics.probes.total > 0)
    assert.equal(metrics.probes.hardenedPassed, metrics.probes.total)
    assert.match(summary, /baseline-v0\.8/)
    assert.match(summary, /`dev` \(17\)/)
    assert.match(summary, /`held_out` \(12\)/)
  })
})
