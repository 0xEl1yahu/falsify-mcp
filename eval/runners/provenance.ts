import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { RunMetadataSchema } from '../schema/validate.ts'
import type { Experiment, RunMetadata, RunMode, Split } from '../schema/validate.ts'
import { verifyManifest } from '../scorers/manifest.ts'
import type { GitProvenance, ModelPin } from './types.ts'

const FLOATING_MODEL_ALIASES = new Set([
  'latest',
  'current',
  'default',
  'stable',
  'head',
  'nightly',
  'beta',
  'alpha',
  'preview',
  'auto',
  'canary',
  'edge',
])

const FLOATING_ALIAS_SUFFIX_RE = /(?:^|[-_.:/])(latest|current|nightly|canary|auto)$/i

export interface BuildRunMetadataInput {
  runId: string
  experiment: Experiment
  mode: RunMode
  split: Split
  datasetDir: string
  expectedCorpusSha256?: string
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
  if (FLOATING_MODEL_ALIASES.has(lower) || FLOATING_ALIAS_SUFFIX_RE.test(lower)) {
    throw new Error(
      `model.release '${release}' is a floating alias; pin an exact release or snapshot date`,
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

export function verifyCorpusIntegrity(datasetDir: string, expectedCorpusSha256?: string): string {
  const result = verifyManifest(
    datasetDir,
    expectedCorpusSha256 !== undefined ? { expectedCorpusSha256 } : undefined,
  )
  if (!result.ok || result.corpus_sha256 === undefined) {
    throw new Error(
      `Dataset manifest verification failed for ${datasetDir}:\n${result.errors.map((e) => `  - ${e}`).join('\n')}`,
    )
  }
  return result.corpus_sha256
}

export function buildRunMetadata(input: BuildRunMetadataInput): RunMetadata {
  const model = assertPinnedModel(input.model)
  const corpusSha256 = verifyCorpusIntegrity(input.datasetDir, input.expectedCorpusSha256)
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

  const candidate = {
    run_id: input.runId,
    experiment: input.experiment,
    mode: input.mode,
    split: input.split,
    model,
    prompt: {
      path: promptPath,
      commit: promptCommit,
      changelog_ref: input.promptChangelogRef ?? `PROMPT_CHANGELOG.md#${promptCommit.slice(0, 7)}`,
    },
    scoring: {
      version: scoringVersion,
      commit: scoringCommit,
      changelog_ref: input.scoringChangelogRef ?? `CHANGELOG.md#${scoringCommit.slice(0, 7)}`,
    },
    corpus_sha256: corpusSha256,
    ran_at: ranAt,
  }

  return RunMetadataSchema.parse(candidate)
}
