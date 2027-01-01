import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ManifestSchema } from '../schema/validate.ts'
import type { Manifest } from '../schema/validate.ts'

const SPLIT_FILES = [
  { key: 'dev', filename: 'dev.jsonl' },
  { key: 'held_out', filename: 'held_out.jsonl' },
  { key: 'controls', filename: 'controls.jsonl' },
] as const

export interface BuildManifestOptions {
  version: string
  createdAt: string
  notes?: string
}

export interface BuiltManifest {
  manifest: Manifest
  corpus_sha256: string
}

export interface VerifyManifestOptions {
  expectedCorpusSha256?: string
}

export interface ManifestVerificationResult {
  ok: boolean
  errors: string[]
  manifest?: Manifest
  corpus_sha256?: string
}

export function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

export function countJsonlRecords(content: string): number {
  if (content.trim().length === 0) return 0
  let count = 0
  for (const line of content.split(/\r?\n/)) {
    if (line.trim().length > 0) count += 1
  }
  return count
}

export function computeCorpusSha256(files: Manifest['files']): string {
  const canonical = SPLIT_FILES.map(({ key, filename }) => {
    const entry = files[key]
    return `${key}:${filename}:${entry.sha256.toLowerCase()}:${entry.count}`
  }).join('\n')
  return sha256Hex(canonical)
}

export function buildManifest(datasetDir: string, options: BuildManifestOptions): BuiltManifest {
  const entries: Record<(typeof SPLIT_FILES)[number]['key'], Manifest['files']['dev']> = {
    dev: { path: 'dev.jsonl', sha256: '', count: 0 },
    held_out: { path: 'held_out.jsonl', sha256: '', count: 0 },
    controls: { path: 'controls.jsonl', sha256: '', count: 0 },
  }

  for (const { key, filename } of SPLIT_FILES) {
    const filePath = join(datasetDir, filename)
    const content = readFileSync(filePath)
    entries[key] = {
      path: filename,
      sha256: sha256Hex(content),
      count: countJsonlRecords(content.toString('utf8')),
    }
  }

  const candidate = {
    version: options.version,
    created_at: options.createdAt,
    files: entries,
    ...(options.notes !== undefined ? { notes: options.notes } : {}),
  }

  const manifest = ManifestSchema.parse(candidate)
  return {
    manifest,
    corpus_sha256: computeCorpusSha256(manifest.files),
  }
}

export function verifyManifest(
  datasetDir: string,
  options?: VerifyManifestOptions,
): ManifestVerificationResult {
  const errors: string[] = []
  const manifestPath = join(datasetDir, 'manifest.json')

  let rawJson: unknown
  try {
    rawJson = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    return { ok: false, errors: [`manifest.json: failed to read or parse JSON (${detail})`] }
  }

  const parsed = ManifestSchema.safeParse(rawJson)
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('; ')
    return { ok: false, errors: [`manifest.json: ${details}`] }
  }

  const manifest = parsed.data
  const actualFiles: Manifest['files'] = {
    dev: { path: 'dev.jsonl', sha256: '', count: 0 },
    held_out: { path: 'held_out.jsonl', sha256: '', count: 0 },
    controls: { path: 'controls.jsonl', sha256: '', count: 0 },
  }
  let allFilesRead = true

  for (const { key, filename } of SPLIT_FILES) {
    const entry = manifest.files[key]
    if (entry.path !== filename) {
      errors.push(
        `manifest.json files.${key}.path mismatch (expected '${filename}', got '${entry.path}')`,
      )
    }

    const filePath = join(datasetDir, filename)
    let content: Buffer
    try {
      content = readFileSync(filePath)
    } catch (err) {
      allFilesRead = false
      const detail = err instanceof Error ? err.message : String(err)
      errors.push(`Missing or unreadable split file '${filename}': ${detail}`)
      continue
    }

    const actualSha256 = sha256Hex(content)
    const actualCount = countJsonlRecords(content.toString('utf8'))
    actualFiles[key] = { path: filename, sha256: actualSha256, count: actualCount }

    if (entry.sha256.toLowerCase() !== actualSha256) {
      errors.push(
        `manifest.json files.${key}.sha256 mismatch (expected ${entry.sha256}, got ${actualSha256})`,
      )
    }
    if (entry.count !== actualCount) {
      errors.push(
        `manifest.json files.${key}.count mismatch (expected ${entry.count}, got ${actualCount})`,
      )
    }
  }

  let actualCorpusSha256: string | undefined
  if (allFilesRead) {
    actualCorpusSha256 = computeCorpusSha256(actualFiles)
    const manifestCorpusSha256 = computeCorpusSha256(manifest.files)
    if (actualCorpusSha256 !== manifestCorpusSha256) {
      errors.push(
        `corpus_sha256 mismatch (expected ${manifestCorpusSha256}, got ${actualCorpusSha256})`,
      )
    }
    if (
      options?.expectedCorpusSha256 !== undefined &&
      actualCorpusSha256 !== options.expectedCorpusSha256.toLowerCase()
    ) {
      errors.push(
        `corpus_sha256 mismatch against expected digest (expected ${options.expectedCorpusSha256}, got ${actualCorpusSha256})`,
      )
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    manifest,
    ...(actualCorpusSha256 !== undefined ? { corpus_sha256: actualCorpusSha256 } : {}),
  }
}
