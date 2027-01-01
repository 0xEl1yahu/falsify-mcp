import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { RunMetadataSchema } from '../schema/validate.ts'
import type { Experiment, RunMetadata, RunMode, Split } from '../schema/validate.ts'
import { verifyManifest } from '../scorers/manifest.ts'
import type { GitProvenance, ModelPin } from './types.ts'

const FLOATING_MODEL_ALIASES = new Set([
  'latest',
  'preview',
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
  'auto',
])

const RELEASE_TOKEN_SPLIT_RE = /[^a-z0-9]+/
const SAFE_RUN_ID_RE = /^[A-Za-z0-9._-]+$/

export interface BuildRunMetadataInput {
  runId: string
  experiment: Experiment
  mode: RunMode
  split: Split
  datasetDir: string
  expectedCorpusSha256?: string
  expectedEvidenceSnapshotSha256?: string
  lootDropSnapshotSha256?: string | null
  verifyChangelogRefs?: boolean
  model: ModelPin
  promptPath?: string
  promptCommit?: string
  promptChangelogRef?: string
  scoringVersion?: string
  scoringCommit?: string
  scoringChangelogRef?: string
  repoRoot?: string
  ranAt?: string
}

export function assertValidRunId(runId: string): string {
  if (
    !runId ||
    !SAFE_RUN_ID_RE.test(runId) ||
    runId === '.' ||
    runId === '..' ||
    runId.includes('..')
  ) {
    throw new Error(
      `Invalid run_id '${runId}'; must match /^[A-Za-z0-9._-]+$/ without path separators or '..'`,
    )
  }
  return runId
}

export function assertPinnedModel(model: ModelPin): ModelPin {
  const provider = model.provider.trim()
  const name = model.name.trim()
  const release = model.release.trim()
  if (!provider) {
    throw new Error('model.provider must be a non-empty string')
  }
  if (!name) {
    throw new Error('model.name must be a non-empty string')
  }
  if (!release) {
    throw new Error('model.release must be pinned to a concrete version or snapshot date')
  }
  const lower = release.toLowerCase()
  const tokens = lower.split(RELEASE_TOKEN_SPLIT_RE).filter((token) => token.length > 0)
  if (
    FLOATING_MODEL_ALIASES.has(lower) ||
    tokens.some((token) => FLOATING_MODEL_ALIASES.has(token))
  ) {
    throw new Error(
      `model.release '${release}' contains a floating alias; pin an exact release or snapshot date`,
    )
  }
  if (model.provider !== provider || model.name !== name || model.release !== release) {
    throw new Error('model fields must not contain leading or trailing whitespace')
  }
  return { provider, name, release }
}

function runGit(args: string[], cwd: string): string | null {
  try {
    const out = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    return out.length > 0 ? out : null
  } catch {
    return null
  }
}

export function lookupGitProvenance(
  repoRoot = process.cwd(),
  options?: {
    promptPath?: string
    fallbackHeadCommit?: string
    fallbackPromptCommit?: string
  },
): GitProvenance {
  const root = resolve(repoRoot)
  const promptPath = options?.promptPath ?? 'prompt.md'
  const headCommit = runGit(['rev-parse', 'HEAD'], root) ?? options?.fallbackHeadCommit ?? 'unknown'
  const promptCommit =
    runGit(['log', '-n', '1', '--format=%H', '--', promptPath], root) ??
    options?.fallbackPromptCommit ??
    headCommit
  return { headCommit, promptCommit }
}

export function readPackageVersion(repoRoot = process.cwd()): string {
  try {
    const pkg = JSON.parse(readFileSync(join(resolve(repoRoot), 'package.json'), 'utf8')) as {
      version?: unknown
    }
    return typeof pkg.version === 'string' && pkg.version.trim().length > 0
      ? pkg.version.trim()
      : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

export interface VerifiedCorpusIntegrity {
  corpusSha256: string
  evidenceSnapshotSha256: string | null
}

export function verifyCorpusIntegrityDetails(
  datasetDir: string,
  options?: { expectedCorpusSha256?: string; expectedEvidenceSnapshotSha256?: string },
): VerifiedCorpusIntegrity {
  const result = verifyManifest(datasetDir, options)
  if (!result.ok || result.corpus_sha256 === undefined) {
    throw new Error(
      `Dataset manifest verification failed for ${datasetDir}:\n${result.errors.map((e) => `  - ${e}`).join('\n')}`,
    )
  }
  return {
    corpusSha256: result.corpus_sha256,
    evidenceSnapshotSha256: result.evidence_snapshot_sha256 ?? null,
  }
}

export function verifyCorpusIntegrity(datasetDir: string, expectedCorpusSha256?: string): string {
  return verifyCorpusIntegrityDetails(
    datasetDir,
    expectedCorpusSha256 !== undefined ? { expectedCorpusSha256 } : undefined,
  ).corpusSha256
}

export function verifyChangelogRef(repoRoot: string, ref: string): void {
  const hashIdx = ref.indexOf('#')
  if (hashIdx <= 0 || hashIdx === ref.length - 1) {
    throw new Error(`Invalid changelog_ref '${ref}': expected '<file>#<anchor>'`)
  }
  const relPath = ref.slice(0, hashIdx)
  const anchor = ref.slice(hashIdx + 1)
  if (relPath !== 'CHANGELOG.md' && relPath !== 'PROMPT_CHANGELOG.md') {
    throw new Error(`Invalid changelog_ref '${ref}': expected CHANGELOG.md or PROMPT_CHANGELOG.md`)
  }
  const fullPath = join(resolve(repoRoot), relPath)
  if (!existsSync(fullPath)) {
    throw new Error(`Missing changelog file referenced by '${ref}': ${fullPath}`)
  }
  const content = readFileSync(fullPath, 'utf8')
  const escaped = anchor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const isHexSha = /^[0-9a-f]{7,40}$/i.test(anchor)
  const matched = isHexSha
    ? new RegExp(`(?<![0-9a-f])${escaped}(?![0-9a-f])`, 'i').test(content)
    : new RegExp(`^#{1,6}\\s+.*\\b${escaped}\\b|\\b${escaped}\\b(?=\\s*[:\\-])`, 'm').test(content)
  if (!matched) {
    throw new Error(`Changelog anchor '${anchor}' not found in ${relPath} (ref: '${ref}')`)
  }
}

export function buildRunMetadata(input: BuildRunMetadataInput): RunMetadata {
  const runId = assertValidRunId(input.runId)
  const model = assertPinnedModel(input.model)
  const integrity = verifyCorpusIntegrityDetails(input.datasetDir, {
    expectedCorpusSha256: input.expectedCorpusSha256,
    expectedEvidenceSnapshotSha256: input.expectedEvidenceSnapshotSha256,
  })
  if (input.mode === 'backtest' && integrity.evidenceSnapshotSha256 === null) {
    throw new Error(
      `Mode 'backtest' requires a verified frozen evidence snapshot (evidence/ hashed in manifest.json as evidence_snapshot_sha256) for ${input.datasetDir}`,
    )
  }
  const repoRoot = input.repoRoot ?? process.cwd()
  const promptPath = input.promptPath ?? 'prompt.md'
  const git =
    input.promptCommit === undefined || input.scoringCommit === undefined
      ? lookupGitProvenance(repoRoot, { promptPath })
      : null

  const promptCommit = input.promptCommit ?? git?.promptCommit ?? 'unknown'
  const scoringCommit = input.scoringCommit ?? git?.headCommit ?? 'unknown'
  const scoringVersion = input.scoringVersion ?? readPackageVersion(repoRoot)
  const ranAt = input.ranAt ?? new Date().toISOString()

  const promptChangelogRef =
    input.promptChangelogRef ?? `PROMPT_CHANGELOG.md#${promptCommit.slice(0, 7)}`
  const scoringChangelogRef =
    input.scoringChangelogRef ?? `CHANGELOG.md#${scoringCommit.slice(0, 7)}`

  if (input.verifyChangelogRefs === true) {
    verifyChangelogRef(repoRoot, promptChangelogRef)
    verifyChangelogRef(repoRoot, scoringChangelogRef)
  }

  const candidate = {
    run_id: runId,
    experiment: input.experiment,
    mode: input.mode,
    split: input.split,
    model,
    prompt: {
      path: promptPath,
      commit: promptCommit,
      changelog_ref: promptChangelogRef,
    },
    scoring: {
      version: scoringVersion,
      commit: scoringCommit,
      changelog_ref: scoringChangelogRef,
    },
    corpus_sha256: integrity.corpusSha256,
    evidence_snapshot_sha256: input.mode === 'backtest' ? integrity.evidenceSnapshotSha256 : null,
    lootdrop_snapshot_sha256: input.lootDropSnapshotSha256 ?? null,
    ran_at: ranAt,
  }

  return RunMetadataSchema.parse(candidate)
}
