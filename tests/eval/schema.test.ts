import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import {
  CAUSE_CONFIDENCES,
  CAUSE_LABELS,
  CAUSE_ROLES,
  EXPERIMENTS,
  EvalCaseSchema,
  HIGH_CONFIDENCE_LEVELS,
  ManifestSchema,
  OUTCOMES,
  RUN_MODES,
  RunMetadataSchema,
  SPLITS,
  normalizeEntityName,
  validateCorpusSplits,
  validateJsonlFile,
} from '../../eval/schema/validate.ts'
import type { EvalCase, Manifest, RunMetadata } from '../../eval/schema/validate.ts'

function makeValidCase(overrides: Partial<EvalCase> = {}): EvalCase {
  return {
    id: 'F001',
    company: 'Example Co',
    category: 'Developer Tools',
    idea_blinded: 'Automated CI cache analyzer for monorepos',
    assessment_cutoff: '2019-01-01',
    outcome: 'shutdown',
    causes: [
      {
        label: 'no_pmf',
        role: 'primary',
        confidence: 'founder_postmortem',
        source_ids: ['S01'],
      },
      {
        label: 'failed_fundraising',
        role: 'contributing',
        confidence: 'unverified',
        source_ids: [],
      },
    ],
    externally_observable_signals: ['Dense incumbent CI market'],
    internal_only_signals: ['Monthly cash burn rate'],
    supporting_sources: [
      {
        id: 'S01',
        url: 'https://example.com/postmortem',
        published_at: '2020-03-15',
        retrieved_at: '2027-01-01',
        available_at_cutoff: false,
        reveals_outcome: true,
      },
    ],
    comparable_companies: ['Other CI Inc'],
    changed_conditions: ['Cloud build pricing dropped materially'],
    split: 'dev',
    ...overrides,
  }
}

function makeValidRunMetadata(overrides: Partial<RunMetadata> = {}): RunMetadata {
  return {
    run_id: '2027-01-01-e3-held_out',
    experiment: 'E3',
    mode: 'backtest',
    split: 'held_out',
    model: {
      provider: 'example',
      name: 'model-name',
      release: '2026-12-01',
    },
    prompt: {
      path: 'prompt.md',
      commit: '0f128ff3f58c6b1c43480d97b0ee42f7481b2c71',
      changelog_ref: 'PROMPT_CHANGELOG.md#v1',
    },
    scoring: {
      version: '0.8.0',
      commit: '0f128ff3f58c6b1c43480d97b0ee42f7481b2c71',
      changelog_ref: 'CHANGELOG.md#v0.8.0',
    },
    corpus_sha256: 'a'.repeat(64),
    evidence_snapshot_sha256: 'b'.repeat(64),
    lootdrop_snapshot_sha256: null,
    ran_at: '2027-01-01T00:00:00Z',
    ...overrides,
  }
}

function sha256(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'falsify-eval-schema-'))
  try {
    fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('JSON Schema files are valid Draft 2020-12 and match TS enum constants', () => {
  const caseSchema = JSON.parse(readFileSync('eval/schema/case.schema.json', 'utf8'))
  const runSchema = JSON.parse(readFileSync('eval/schema/run-metadata.schema.json', 'utf8'))

  assert.equal(caseSchema.$schema, 'https://json-schema.org/draft/2020-12/schema')
  assert.equal(runSchema.$schema, 'https://json-schema.org/draft/2020-12/schema')

  assert.deepEqual(caseSchema.properties.outcome.enum, [...OUTCOMES])
  assert.deepEqual(caseSchema.properties.split.enum, [...SPLITS])
  assert.deepEqual(caseSchema.$defs.cause.properties.label.enum, [...CAUSE_LABELS])
  assert.deepEqual(caseSchema.$defs.cause.properties.role.enum, [...CAUSE_ROLES])
  assert.deepEqual(caseSchema.$defs.cause.properties.confidence.enum, [...CAUSE_CONFIDENCES])

  assert.equal(CAUSE_LABELS.length, 10)
  assert.deepEqual(
    [...HIGH_CONFIDENCE_LEVELS],
    ['founder_postmortem', 'founder_stated', 'press_verified', 'court_filing'],
  )

  assert.deepEqual(runSchema.properties.experiment.enum, [...EXPERIMENTS])
  assert.deepEqual(runSchema.properties.mode.enum, [...RUN_MODES])
  assert.deepEqual(runSchema.properties.split.enum, [...SPLITS])
})

test('EvalCaseSchema accepts valid cases including optional fields and leap-day dates', () => {
  const full = makeValidCase({
    assessment_cutoff: '2020-02-29',
    supporting_sources: [
      {
        id: 'S01',
        url: 'http://example.com/archive',
        published_at: null,
        retrieved_at: '2024-02-29',
        available_at_cutoff: true,
        reveals_outcome: false,
      },
    ],
    evidence_gaps: ['partial_financials'],
    legacy_id: 'F04',
    notes: 'Curator note',
  })

  const parsed = EvalCaseSchema.safeParse(full)
  assert.equal(parsed.success, true)
})

test('EvalCaseSchema rejects invalid enums and unexpected keys', () => {
  assert.equal(EvalCaseSchema.safeParse({ ...makeValidCase(), outcome: 'bankrupt' }).success, false)
  assert.equal(EvalCaseSchema.safeParse({ ...makeValidCase(), split: 'train' }).success, false)
  assert.equal(EvalCaseSchema.safeParse({ ...makeValidCase(), extra_field: true }).success, false)

  const badLabel = makeValidCase({
    causes: [
      { label: 'bad_cause' as never, role: 'primary', confidence: 'unverified', source_ids: [] },
    ],
  })
  assert.equal(EvalCaseSchema.safeParse(badLabel).success, false)

  const badRole = makeValidCase({
    causes: [
      { label: 'no_pmf', role: 'secondary' as never, confidence: 'unverified', source_ids: [] },
    ],
  })
  assert.equal(EvalCaseSchema.safeParse(badRole).success, false)

  const badConfidence = makeValidCase({
    causes: [{ label: 'no_pmf', role: 'primary', confidence: 'rumor' as never, source_ids: [] }],
  })
  assert.equal(EvalCaseSchema.safeParse(badConfidence).success, false)
})

test('EvalCaseSchema rejects invalid calendar dates and non-http(s) URLs', () => {
  for (const badDate of [
    '2020-02-30',
    '2021-02-29',
    '2020-13-01',
    '2020-00-10',
    '2020/01/01',
    'not-a-date',
  ]) {
    assert.equal(
      EvalCaseSchema.safeParse(makeValidCase({ assessment_cutoff: badDate })).success,
      false,
      `expected assessment_cutoff '${badDate}' to fail`,
    )
    assert.equal(
      EvalCaseSchema.safeParse(
        makeValidCase({
          supporting_sources: [
            {
              id: 'S01',
              url: 'https://example.com/a',
              published_at: badDate,
              retrieved_at: '2027-01-01',
              available_at_cutoff: false,
              reveals_outcome: true,
            },
          ],
        }),
      ).success,
      false,
      `expected published_at '${badDate}' to fail`,
    )
    assert.equal(
      EvalCaseSchema.safeParse(
        makeValidCase({
          supporting_sources: [
            {
              id: 'S01',
              url: 'https://example.com/a',
              published_at: '2020-01-01',
              retrieved_at: badDate,
              available_at_cutoff: false,
              reveals_outcome: true,
            },
          ],
        }),
      ).success,
      false,
      `expected retrieved_at '${badDate}' to fail`,
    )
  }

  for (const badUrl of [
    'ftp://example.com/file',
    'javascript:alert(1)',
    'file:///etc/passwd',
    '/relative/path',
    'http://',
    'example.com',
  ]) {
    const res = EvalCaseSchema.safeParse(
      makeValidCase({
        supporting_sources: [
          {
            id: 'S01',
            url: badUrl,
            published_at: '2020-01-01',
            retrieved_at: '2027-01-01',
            available_at_cutoff: false,
            reveals_outcome: true,
          },
        ],
      }),
    )
    assert.equal(res.success, false, `expected url '${badUrl}' to fail`)
  }
})

test('EvalCaseSchema enforces dangling source_ids, duplicate source IDs, and duplicate causes', () => {
  const dangling = makeValidCase({
    causes: [
      { label: 'no_pmf', role: 'primary', confidence: 'founder_postmortem', source_ids: ['S99'] },
    ],
  })
  const danglingRes = EvalCaseSchema.safeParse(dangling)
  assert.equal(danglingRes.success, false)
  assert.match(danglingRes.error.issues[0].message, /Dangling source_id/)

  const dupSource = makeValidCase({
    supporting_sources: [
      {
        id: 'S01',
        url: 'https://example.com/1',
        published_at: '2020-01-01',
        retrieved_at: '2027-01-01',
        available_at_cutoff: false,
        reveals_outcome: true,
      },
      {
        id: 'S01',
        url: 'https://example.com/2',
        published_at: '2020-02-01',
        retrieved_at: '2027-01-01',
        available_at_cutoff: false,
        reveals_outcome: true,
      },
    ],
  })
  const dupSourceRes = EvalCaseSchema.safeParse(dupSource)
  assert.equal(dupSourceRes.success, false)
  assert.match(dupSourceRes.error.issues[0].message, /Duplicate supporting source id/)

  const dupCause = makeValidCase({
    causes: [
      { label: 'no_pmf', role: 'primary', confidence: 'founder_postmortem', source_ids: ['S01'] },
      { label: 'no_pmf', role: 'contributing', confidence: 'unverified', source_ids: [] },
    ],
  })
  const dupCauseRes = EvalCaseSchema.safeParse(dupCause)
  assert.equal(dupCauseRes.success, false)
  assert.match(dupCauseRes.error.issues[0].message, /Duplicate cause label/)

  const dupCauseSourceRef = makeValidCase({
    causes: [
      {
        label: 'no_pmf',
        role: 'primary',
        confidence: 'founder_postmortem',
        source_ids: ['S01', 'S01'],
      },
    ],
  })
  assert.equal(EvalCaseSchema.safeParse(dupCauseSourceRef).success, false)
})

test('EvalCaseSchema requires source_ids for high-confidence causes unless evidence_gaps allows it', () => {
  for (const level of HIGH_CONFIDENCE_LEVELS) {
    const rejected = makeValidCase({
      causes: [{ label: 'competition', role: 'primary', confidence: level, source_ids: [] }],
      supporting_sources: [],
    })
    assert.equal(
      EvalCaseSchema.safeParse(rejected).success,
      false,
      `expected ${level} with empty source_ids to be rejected`,
    )

    const allowed = makeValidCase({
      causes: [{ label: 'competition', role: 'primary', confidence: level, source_ids: [] }],
      supporting_sources: [],
      evidence_gaps: ['missing_supporting_sources'],
    })
    assert.equal(
      EvalCaseSchema.safeParse(allowed).success,
      true,
      `expected ${level} with missing_supporting_sources gap to be allowed`,
    )
  }

  for (const lowLevel of ['status_only', 'unverified'] as const) {
    const allowed = makeValidCase({
      causes: [
        { label: 'exhausted_runway', role: 'contributing', confidence: lowLevel, source_ids: [] },
      ],
      supporting_sources: [],
    })
    assert.equal(EvalCaseSchema.safeParse(allowed).success, true)
  }
})

test('EvalCaseSchema rejects null assessment_cutoff unless missing_assessment_cutoff is flagged', () => {
  assert.equal(EvalCaseSchema.safeParse(makeValidCase({ assessment_cutoff: null })).success, false)
  assert.equal(
    EvalCaseSchema.safeParse(
      makeValidCase({ assessment_cutoff: null, evidence_gaps: ['missing_supporting_sources'] }),
    ).success,
    false,
  )
  assert.equal(
    EvalCaseSchema.safeParse(
      makeValidCase({ assessment_cutoff: null, evidence_gaps: ['missing_assessment_cutoff'] }),
    ).success,
    true,
  )
})

test('validateJsonlFile handles empty files, blank lines, and reports 1-indexed errors', () => {
  withTempDir((dir) => {
    const emptyPath = join(dir, 'empty.jsonl')
    writeFileSync(emptyPath, '')
    assert.deepEqual(validateJsonlFile(emptyPath), [])

    const blankPath = join(dir, 'blank.jsonl')
    writeFileSync(blankPath, '  \n\n\t\n')
    assert.deepEqual(validateJsonlFile(blankPath), [])

    const validPath = join(dir, 'valid.jsonl')
    const c1 = makeValidCase({ id: 'F001', company: 'Alpha' })
    const c2 = makeValidCase({ id: 'F002', company: 'Beta' })
    writeFileSync(validPath, `\n${JSON.stringify(c1)}\n\n${JSON.stringify(c2)}\n`)
    const loaded = validateJsonlFile(validPath)
    assert.equal(loaded.length, 2)
    assert.deepEqual(
      loaded.map((c) => c.id),
      ['F001', 'F002'],
    )

    const badJsonPath = join(dir, 'bad-json.jsonl')
    writeFileSync(badJsonPath, `${JSON.stringify(c1)}\n\n{not json}\n`)
    assert.throws(() => validateJsonlFile(badJsonPath), /bad-json\.jsonl:3: invalid JSON/)

    const badSchemaPath = join(dir, 'bad-schema.jsonl')
    writeFileSync(
      badSchemaPath,
      `${JSON.stringify(c1)}\n${JSON.stringify({ ...c2, outcome: 'unknown' })}\n`,
    )
    assert.throws(() => validateJsonlFile(badSchemaPath), /bad-schema\.jsonl:2:.*outcome/)
  })
})

test('EvalCaseSchema rejects invalid URLs, padded identifiers, and contradictory temporal metadata', () => {
  for (const badUrl of [
    ' https://example.com',
    'https://example.com ',
    'https://example.com/with space',
    'https://example.com/\n',
    'https://example.com/\x00',
    'https://example.com\\foo',
    'https://.',
    'HTTPS://example.com',
    'https:///path-only',
  ]) {
    const res = EvalCaseSchema.safeParse(
      makeValidCase({
        supporting_sources: [
          {
            id: 'S01',
            url: badUrl,
            published_at: '2018-01-01',
            retrieved_at: '2027-01-01',
            available_at_cutoff: true,
            reveals_outcome: false,
          },
        ],
      }),
    )
    assert.equal(res.success, false, `expected url '${JSON.stringify(badUrl)}' to fail`)
  }

  for (const padded of [' F001', 'F001 ', ' F001 ', '   ', '']) {
    assert.equal(EvalCaseSchema.safeParse(makeValidCase({ id: padded })).success, false)
    assert.equal(EvalCaseSchema.safeParse(makeValidCase({ company: padded })).success, false)
    assert.equal(EvalCaseSchema.safeParse(makeValidCase({ category: padded })).success, false)
    assert.equal(EvalCaseSchema.safeParse(makeValidCase({ idea_blinded: padded })).success, false)
    assert.equal(EvalCaseSchema.safeParse(makeValidCase({ legacy_id: padded })).success, false)
    assert.equal(
      EvalCaseSchema.safeParse(makeValidCase({ evidence_gaps: [padded] })).success,
      false,
    )
    assert.equal(
      EvalCaseSchema.safeParse(
        makeValidCase({
          causes: [
            {
              label: 'no_pmf',
              role: 'primary',
              confidence: 'founder_postmortem',
              source_ids: [padded],
            },
          ],
          supporting_sources: [
            {
              id: padded,
              url: 'https://example.com/postmortem',
              published_at: '2018-01-01',
              retrieved_at: '2027-01-01',
              available_at_cutoff: true,
              reveals_outcome: false,
            },
          ],
        }),
      ).success,
      false,
    )
  }

  const contradictory = makeValidCase({
    assessment_cutoff: '2019-01-01',
    supporting_sources: [
      {
        id: 'S01',
        url: 'https://example.com/postmortem',
        published_at: '2019-01-02',
        retrieved_at: '2027-01-01',
        available_at_cutoff: true,
        reveals_outcome: false,
      },
    ],
  })
  const contradictoryRes = EvalCaseSchema.safeParse(contradictory)
  assert.equal(contradictoryRes.success, false)
  assert.match(contradictoryRes.error.issues[0].message, /after assessment_cutoff/)

  const onCutoff = makeValidCase({
    assessment_cutoff: '2019-01-01',
    supporting_sources: [
      {
        id: 'S01',
        url: 'https://example.com/precutoff',
        published_at: '2019-01-01',
        retrieved_at: '2027-01-01',
        available_at_cutoff: true,
        reveals_outcome: false,
      },
    ],
  })
  assert.equal(EvalCaseSchema.safeParse(onCutoff).success, true)

  const postCutoffUnavailable = makeValidCase({
    assessment_cutoff: '2019-01-01',
    supporting_sources: [
      {
        id: 'S01',
        url: 'https://example.com/postmortem',
        published_at: '2020-03-15',
        retrieved_at: '2027-01-01',
        available_at_cutoff: false,
        reveals_outcome: true,
      },
    ],
  })
  assert.equal(EvalCaseSchema.safeParse(postCutoffUnavailable).success, true)

  const nullPublishedAvailable = makeValidCase({
    assessment_cutoff: '2019-01-01',
    supporting_sources: [
      {
        id: 'S01',
        url: 'https://example.com/undated',
        published_at: null,
        retrieved_at: '2027-01-01',
        available_at_cutoff: true,
        reveals_outcome: false,
      },
    ],
  })
  assert.equal(EvalCaseSchema.safeParse(nullPublishedAvailable).success, true)
})

test('validateCorpusSplits enforces unique ids, split matching, and cross-split entity isolation', () => {
  assert.equal(normalizeEntityName('Acme, Inc.'), 'acme')
  assert.equal(normalizeEntityName('Acme L.L.C.'), 'acme')
  assert.equal(normalizeEntityName('Acme.L.L.C.'), 'acme')
  assert.equal(normalizeEntityName('Foo, S.A.'), 'foo')
  assert.equal(normalizeEntityName('Bar P.L.C.'), 'bar')
  assert.equal(normalizeEntityName('Baz B.V.'), 'baz')
  assert.equal(normalizeEntityName('Qux L.L.P.'), 'qux')
  assert.equal(normalizeEntityName('Haus G.m.b.H.'), 'haus')
  assert.equal(normalizeEntityName('Bank A.G.'), 'bank')
  assert.equal(normalizeEntityName('株式会社テスト'), '株式会社テスト')
  assert.equal(normalizeEntityName('グーグル'), 'グーグル')
  assert.notEqual(normalizeEntityName('ダ'), normalizeEntityName('タ'))
  assert.equal(normalizeEntityName('पता'), 'पता')
  assert.notEqual(normalizeEntityName('पता'), normalizeEntityName('पत'))
  assert.equal(normalizeEntityName('삼성전자'), '삼성전자')
  assert.equal(normalizeEntityName('Société Générale S.A.'), 'societe generale')
  assert.equal(normalizeEntityName("Byju's"), 'byjus')
  assert.equal(normalizeEntityName('Co'), 'co')

  const clean = validateCorpusSplits({
    dev: [
      makeValidCase({ id: 'D001', company: 'Acme Corp.', split: 'dev' }),
      makeValidCase({ id: 'D002', company: 'Acme', split: 'dev' }),
    ],
    heldOut: [makeValidCase({ id: 'H001', company: 'Beta Labs', split: 'held_out' })],
    controls: [makeValidCase({ id: 'C001', company: 'Airbnb', split: 'control' })],
  })
  assert.equal(clean.valid, true)
  assert.deepEqual(clean.errors, [])

  const leaky = validateCorpusSplits({
    dev: [
      makeValidCase({ id: 'D001', company: 'Acme L.L.C.', split: 'dev' }),
      makeValidCase({ id: 'D001', company: '株式会社テスト', split: 'dev' }),
    ],
    heldOut: [
      makeValidCase({ id: 'H001', company: 'acme', split: 'held_out' }),
      makeValidCase({ id: 'H002', company: '株式会社テスト', split: 'held_out' }),
    ],
    controls: [makeValidCase({ id: 'D001', company: 'Airbnb', split: 'dev' })],
  })
  assert.equal(leaky.valid, false)
  assert.ok(leaky.errors.some((e) => e.includes('Entity leakage') && e.includes('acme')))
  assert.ok(leaky.errors.some((e) => e.includes('株式会社テスト')))
  assert.ok(leaky.errors.some((e) => e.includes("Duplicate case id 'D001' in 'dev'")))
  assert.ok(
    leaky.errors.some((e) =>
      e.includes("Duplicate case id 'D001' found in both 'dev' and 'control'"),
    ),
  )
  assert.ok(leaky.errors.some((e) => e.includes("mismatched split 'dev'")))
})

test('RunMetadataSchema validates provenance fields strictly', () => {
  assert.equal(RunMetadataSchema.safeParse(makeValidRunMetadata()).success, true)
  assert.equal(
    RunMetadataSchema.safeParse(makeValidRunMetadata({ ran_at: '2027-01-01T12:30:45.123+02:00' }))
      .success,
    true,
  )
  assert.equal(
    RunMetadataSchema.safeParse(makeValidRunMetadata({ experiment: 'E8' as never })).success,
    false,
  )
  assert.equal(
    RunMetadataSchema.safeParse(makeValidRunMetadata({ mode: 'offline' as never })).success,
    false,
  )
  // Backtest requires non-null evidence_snapshot_sha256; live-search allows null.
  assert.equal(
    RunMetadataSchema.safeParse(
      makeValidRunMetadata({ mode: 'backtest', evidence_snapshot_sha256: null }),
    ).success,
    false,
  )
  assert.equal(
    RunMetadataSchema.safeParse(
      makeValidRunMetadata({ mode: 'backtest', evidence_snapshot_sha256: undefined }),
    ).success,
    false,
  )
  assert.equal(
    RunMetadataSchema.safeParse(
      makeValidRunMetadata({ mode: 'live-search', evidence_snapshot_sha256: null }),
    ).success,
    true,
  )
  assert.equal(
    RunMetadataSchema.safeParse(
      makeValidRunMetadata({ mode: 'backtest', lootdrop_snapshot_sha256: 'c'.repeat(64) }),
    ).success,
    true,
  )
  assert.equal(
    RunMetadataSchema.safeParse(
      makeValidRunMetadata({ mode: 'backtest', lootdrop_snapshot_sha256: 'not-hex' }),
    ).success,
    false,
  )
  assert.equal(
    RunMetadataSchema.safeParse(makeValidRunMetadata({ corpus_sha256: 'abc123' })).success,
    false,
  )
  for (const badDateTime of [
    '2027-01-01T00:00:00',
    '2027-02-30T00:00:00Z',
    '2027-01-01T24:00:00Z',
    '2027-01-01T23:60:00Z',
    '2027-01-01T23:59:60Z',
    '2027-01-01T00:00:00+24:00',
    '2027-01-01T00:00:00-25:00',
    '2027-01-01T00:00:00+05:60',
  ]) {
    assert.equal(
      RunMetadataSchema.safeParse(makeValidRunMetadata({ ran_at: badDateTime })).success,
      false,
      `expected ran_at '${badDateTime}' to fail`,
    )
  }
  assert.equal(
    RunMetadataSchema.safeParse(makeValidRunMetadata({ run_id: ' run-1 ' })).success,
    false,
  )
  assert.equal(RunMetadataSchema.safeParse({ ...makeValidRunMetadata(), extra: 1 }).success, false)
})

test('ManifestSchema validates dataset manifests strictly', () => {
  const manifest: Manifest = {
    version: 'v2',
    created_at: '2027-01-01',
    files: {
      dev: { path: 'dev.jsonl', sha256: '1'.repeat(64), count: 1 },
      held_out: { path: 'held_out.jsonl', sha256: '2'.repeat(64), count: 1 },
      controls: { path: 'controls.jsonl', sha256: '3'.repeat(64), count: 0 },
    },
    notes: 'Initial freeze',
  }
  assert.equal(ManifestSchema.safeParse(manifest).success, true)
  assert.equal(
    ManifestSchema.safeParse({ ...manifest, created_at: '2027-01-01T00:00:00Z' }).success,
    true,
  )
  assert.equal(
    ManifestSchema.safeParse({
      ...manifest,
      files: {
        ...manifest.files,
        dev: { path: 'dev.jsonl', sha256: 'bad', count: 1 },
      },
    }).success,
    false,
  )
  assert.equal(
    ManifestSchema.safeParse({
      ...manifest,
      files: {
        ...manifest.files,
        controls: { path: 'controls.jsonl', sha256: '3'.repeat(64), count: -1 },
      },
    }).success,
    false,
  )
  assert.equal(
    ManifestSchema.safeParse({ ...manifest, evidence_snapshot_sha256: '4'.repeat(64) }).success,
    true,
  )
  assert.equal(
    ManifestSchema.safeParse({ ...manifest, evidence_snapshot_sha256: 'bad' }).success,
    false,
  )
  assert.equal(ManifestSchema.safeParse({ ...manifest, extra: true }).success, false)
})

test('CLI validates dataset directory and manifest hashes', () => {
  withTempDir((dir) => {
    const devText = `${JSON.stringify(makeValidCase({ id: 'D1', company: 'Alpha', split: 'dev' }))}\n`
    const heldOutText = `${JSON.stringify(makeValidCase({ id: 'H1', company: 'Beta', split: 'held_out' }))}\n`
    const controlsText = `${JSON.stringify(makeValidCase({ id: 'C1', company: 'WeWork', split: 'control' }))}\n`

    writeFileSync(join(dir, 'dev.jsonl'), devText)
    writeFileSync(join(dir, 'held_out.jsonl'), heldOutText)
    writeFileSync(join(dir, 'controls.jsonl'), controlsText)

    const validManifest: Manifest = {
      version: 'v2',
      created_at: '2027-01-01',
      files: {
        dev: { path: 'dev.jsonl', sha256: sha256(devText), count: 1 },
        held_out: { path: 'held_out.jsonl', sha256: sha256(heldOutText), count: 1 },
        controls: { path: 'controls.jsonl', sha256: sha256(controlsText), count: 1 },
      },
    }
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(validManifest, null, 2))

    const okOutput = execFileSync(process.execPath, ['eval/schema/validate.ts', dir], {
      encoding: 'utf8',
    })
    assert.match(okOutput, /OK: dev=1, held_out=1, controls=1 \(manifest verified\)/)

    const badManifest: Manifest = {
      ...validManifest,
      files: {
        ...validManifest.files,
        dev: { path: 'dev.jsonl', sha256: '0'.repeat(64), count: 2 },
      },
    }
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(badManifest, null, 2))

    const failRun = spawnSync(process.execPath, ['eval/schema/validate.ts', dir], {
      encoding: 'utf8',
    })
    assert.equal(failRun.status, 1)
    assert.match(failRun.stderr, /sha256 mismatch/)
    assert.match(failRun.stderr, /count mismatch/)

    const wrongPathManifest: Manifest = {
      ...validManifest,
      files: {
        ...validManifest.files,
        dev: { path: 'other.jsonl', sha256: sha256(devText), count: 1 },
      },
    }
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(wrongPathManifest, null, 2))
    const wrongPathRun = spawnSync(process.execPath, ['eval/schema/validate.ts', dir], {
      encoding: 'utf8',
    })
    assert.equal(wrongPathRun.status, 1)
    assert.match(wrongPathRun.stderr, /files\.dev\.path mismatch/)

    // Invalid JSONL file should not trigger a spurious manifest count/sha256 mismatch
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(validManifest, null, 2))
    writeFileSync(join(dir, 'dev.jsonl'), '{bad json}\n')
    const invalidJsonlRun = spawnSync(process.execPath, ['eval/schema/validate.ts', dir], {
      encoding: 'utf8',
    })
    assert.equal(invalidJsonlRun.status, 1)
    assert.match(invalidJsonlRun.stderr, /invalid JSON/)
    assert.doesNotMatch(invalidJsonlRun.stderr, /files\.dev\.count mismatch/)
    assert.doesNotMatch(invalidJsonlRun.stderr, /files\.dev\.sha256 mismatch/)

    // Symlinked CLI invocation must execute instead of silently exiting 0
    writeFileSync(join(dir, 'dev.jsonl'), devText)
    const symlinkPath = join(dir, 'validate-link.ts')
    symlinkSync(resolve('eval/schema/validate.ts'), symlinkPath)
    const symlinkOk = spawnSync(process.execPath, [symlinkPath, dir], { encoding: 'utf8' })
    assert.equal(symlinkOk.status, 0)
    assert.match(symlinkOk.stdout, /OK: dev=1, held_out=1, controls=1 \(manifest verified\)/)

    // CLI must reject unhashed or tampered evidence/ directory
    const evidenceDir = join(dir, 'evidence')
    execFileSync('mkdir', ['-p', evidenceDir])
    writeFileSync(join(evidenceDir, 'D1.txt'), 'frozen')
    const unhashedEv = spawnSync(process.execPath, ['eval/schema/validate.ts', dir], {
      encoding: 'utf8',
    })
    assert.equal(unhashedEv.status, 1)
    assert.match(unhashedEv.stderr, /lacks evidence_snapshot_sha256/)
    const validWithEv: Manifest = {
      ...validManifest,
      evidence_snapshot_sha256: sha256(`D1.txt:${sha256('frozen')}`),
    }
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(validWithEv, null, 2))
    const evOk = spawnSync(process.execPath, ['eval/schema/validate.ts', dir], { encoding: 'utf8' })
    assert.equal(evOk.status, 0)
    writeFileSync(join(evidenceDir, 'D1.txt'), 'tampered')
    const evBad = spawnSync(process.execPath, ['eval/schema/validate.ts', dir], {
      encoding: 'utf8',
    })
    assert.equal(evBad.status, 1)
    assert.match(evBad.stderr, /evidence_snapshot_sha256 mismatch/)
  })
})
