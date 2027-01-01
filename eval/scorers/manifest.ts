import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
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
  evidence_snapshot_sha256: string | null
}

export interface VerifyManifestOptions {
  expectedCorpusSha256?: string
  expectedEvidenceSnapshotSha256?: string
}

export interface ManifestVerificationResult {
  ok: boolean
  errors: string[]
  manifest?: Manifest
  corpus_sha256?: string
  evidence_snapshot_sha256?: string | null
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

function listFilesSorted(rootDir: string, currentDir: string, out: string[]): void {
  const entries = readdirSync(currentDir).sort()
  for (const name of entries) {
    const fullPath = join(currentDir, name)
    const stat = lstatSync(fullPath)
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing to hash symlink inside evidence directory: ${fullPath}`)
    }
    if (stat.isDirectory()) {
      listFilesSorted(rootDir, fullPath, out)
    } else if (stat.isFile()) {
      out.push(relative(rootDir, fullPath).split(sep).join('/'))
    } else {
      throw new Error(`Refusing to skip non-regular entry inside evidence directory: ${fullPath}`)
    }
  }
}

export function computeEvidenceSnapshotSha256(datasetDir: string): string | null {
  const evidenceDir = join(datasetDir, 'evidence')
  let stat: ReturnType<typeof lstatSync>
  try {
    stat = lstatSync(evidenceDir)
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      return null
    }
    throw err
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`Invalid evidence directory (must be a non-symlink directory): ${evidenceDir}`)
  }
  const relPaths: string[] = []
  listFilesSorted(evidenceDir, evidenceDir, relPaths)
  if (relPaths.length === 0) return null
  const lines = relPaths.map((relPath) => {
    const content = readFileSync(join(evidenceDir, relPath))
    return `${relPath}:${sha256Hex(content)}`
  })
  return sha256Hex(lines.join('\n'))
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

  const evidenceSnapshotSha256 = computeEvidenceSnapshotSha256(datasetDir)
  const candidate = {
    version: options.version,
    created_at: options.createdAt,
    files: entries,
    ...(evidenceSnapshotSha256 !== null
      ? { evidence_snapshot_sha256: evidenceSnapshotSha256 }
      : {}),
    ...(options.notes !== undefined ? { notes: options.notes } : {}),
  }

  const manifest = ManifestSchema.parse(candidate)
  return {
    manifest,
    corpus_sha256: computeCorpusSha256(manifest.files),
    evidence_snapshot_sha256: evidenceSnapshotSha256,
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

  let actualEvidenceSnapshotSha256: string | null = null
  try {
    actualEvidenceSnapshotSha256 = computeEvidenceSnapshotSha256(datasetDir)
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err))
  }

  const declaredEvidenceSha = manifest.evidence_snapshot_sha256?.toLowerCase() ?? null
  if (declaredEvidenceSha !== null && actualEvidenceSnapshotSha256 === null) {
    errors.push(
      `manifest.json evidence_snapshot_sha256 declared (${declaredEvidenceSha}) but no evidence files found`,
    )
  } else if (declaredEvidenceSha === null && actualEvidenceSnapshotSha256 !== null) {
    errors.push(
      `evidence/ directory exists (sha256 ${actualEvidenceSnapshotSha256}) but manifest.json lacks evidence_snapshot_sha256`,
    )
  } else if (
    declaredEvidenceSha !== null &&
    actualEvidenceSnapshotSha256 !== null &&
    declaredEvidenceSha !== actualEvidenceSnapshotSha256
  ) {
    errors.push(
      `manifest.json evidence_snapshot_sha256 mismatch (expected ${declaredEvidenceSha}, got ${actualEvidenceSnapshotSha256})`,
    )
  }

  if (
    options?.expectedEvidenceSnapshotSha256 !== undefined &&
    actualEvidenceSnapshotSha256 !== options.expectedEvidenceSnapshotSha256.toLowerCase()
  ) {
    errors.push(
      `evidence_snapshot_sha256 mismatch against expected digest (expected ${options.expectedEvidenceSnapshotSha256}, got ${String(actualEvidenceSnapshotSha256)})`,
    )
  }

  return {
    ok: errors.length === 0,
    errors,
    manifest,
    ...(actualCorpusSha256 !== undefined ? { corpus_sha256: actualCorpusSha256 } : {}),
    evidence_snapshot_sha256: actualEvidenceSnapshotSha256,
  }
}
