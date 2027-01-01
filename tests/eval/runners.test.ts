import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import {
  EXPERIMENT_MATRIX,
  assertPinnedModel,
  buildRunMetadata,
  lookupGitProvenance,
  runExperiment,
  writeRunDir,
} from '../../eval/runners/index.ts'
import type { ExperimentId } from '../../eval/runners/index.ts'
import { RunMetadataSchema } from '../../eval/schema/validate.ts'
import type { EvalCase } from '../../eval/schema/validate.ts'
import { buildManifest, verifyManifest } from '../../eval/scorers/manifest.ts'
import type { CategoryStats } from '../../src/domain/types.ts'

const REPO_ROOT = resolve(import.meta.dirname, '..', '..')
const V2_DATASET_DIR = join(REPO_ROOT, 'eval/datasets/v2')
const COMPARISON_DIR = join(REPO_ROOT, 'eval/runs/2027-01-01-baseline-v0.8-vs-hardened-v0.8')

function createTempDataset(devCases: EvalCase[], heldOutCases: EvalCase[] = []) {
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
  const built = buildManifest(dir, {
    version: 'v2-test',
    createdAt: '2027-01-01',
  })
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(built.manifest, null, 2) + '\n')
  return { dir, corpusSha256: built.corpus_sha256 }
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
      mode: 'backtest',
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

    for (const badRelease of ['', '   ', 'latest', 'Preview', 'claude-sonnet-latest']) {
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
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('filters backtest sources strictly and flags leaked citations', async () => {
    const { dir } = createTempDataset([SAMPLE_CASE])
    try {
      let seenSearchSourceIds: string[] = []
      let seenHostSourceIds: string[] = []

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
        searchProvider: ({ allowedSources }) => {
          seenSearchSourceIds = allowedSources.map((s) => s.id)
          return allowedSources.map((s) => ({
            id: s.id,
            url: s.url,
            published_at: s.published_at,
            available_at_cutoff: s.available_at_cutoff,
            reveals_outcome: s.reveals_outcome,
          }))
        },
        hostProvider: ({ allowedSources }) => {
          seenHostSourceIds = allowedSources.map((s) => s.id)
          return {
            citedSourceIds: ['S1', 'S2', 'S3', 'S999'],
            predictedCauses: [{ label: 'competition', source_ids: ['S2'] }],
          }
        },
      })

      assert.deepEqual(seenSearchSourceIds, ['S1'])
      assert.deepEqual(seenHostSourceIds, ['S1'])

      const leak = report.results[0].temporalLeakage
      assert.equal(leak.leaked, true)
      assert.deepEqual(leak.postCutoffIds, ['S2'])
      assert.deepEqual(leak.outcomeRevealingIds, ['S2', 'S3'])
      assert.deepEqual(leak.unknownIds, ['S999'])
      assert.equal(report.metrics.temporal.leakageCaseCount, 1)
      assert.equal(report.metrics.temporal.postCutoffLeakCount, 1)
      assert.equal(report.metrics.temporal.outcomeRevealingLeakCount, 2)
      assert.equal(report.metrics.temporal.unknownCitationLeakCount, 1)
      assert.equal(report.results[0].unsupportedAttributionRate, 1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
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
