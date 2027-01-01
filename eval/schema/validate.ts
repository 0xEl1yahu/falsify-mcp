import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'

export const OUTCOMES = ['active', 'acquired', 'dissolved', 'shutdown', 'ipo'] as const

export const CAUSE_LABELS = [
  'competition',
  'no_pmf',
  'unsustainable_unit_economics',
  'exhausted_runway',
  'failed_fundraising',
  'founder_conflict',
  'governance_problems',
  'technical_infeasibility',
  'premature_market_entry',
  'insufficient_adoption',
] as const

export const CAUSE_ROLES = ['primary', 'contributing'] as const

export const CAUSE_CONFIDENCES = [
  'founder_postmortem',
  'founder_stated',
  'press_verified',
  'court_filing',
  'status_only',
  'unverified',
] as const

export const HIGH_CONFIDENCE_LEVELS = [
  'founder_postmortem',
  'founder_stated',
  'press_verified',
  'court_filing',
] as const

export const SPLITS = ['dev', 'held_out', 'control'] as const

export const EXPERIMENTS = ['E0', 'E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7'] as const

export const RUN_MODES = ['backtest', 'live-search'] as const

const HIGH_CONFIDENCE_SET = new Set<string>(HIGH_CONFIDENCE_LEVELS)

const CALENDAR_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/
const ISO_DATETIME_RE =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-](\d{2}):(\d{2}))$/
const HTTP_URL_RE = /^https?:\/\/[^\s/?#]+(?:[/?#][^\s]*)?$/
const NO_EDGE_WHITESPACE_RE = /^\S(?:[\s\S]*\S)?$/
const DOTTED_ACRONYM_RE = /(?:^|(?<=[\s.]))(\p{L}(?:\.\p{L})+\.?)(?=\s|$)/gu
const LEGAL_SUFFIX_RE =
  /\s+(?:incorporated|inc|limited|ltd|llc|llp|lp|corporation|corp|company|co|plc|gmbh|sas|sa|bv|ag)$/

const nonEmptyString = z
  .string()
  .regex(NO_EDGE_WHITESPACE_RE, 'Must be a non-empty string without leading or trailing whitespace')

export function isValidCalendarDate(value: string): boolean {
  if (!CALENDAR_DATE_RE.test(value)) return false
  const [yearStr, monthStr, dayStr] = value.split('-')
  const year = Number(yearStr)
  const month = Number(monthStr)
  const day = Number(dayStr)
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  )
}

function hasControlOrBackslash(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f || code === 0x5c) {
      return true
    }
  }
  return false
}

function isValidHttpUrl(value: string): boolean {
  if (hasControlOrBackslash(value)) return false
  if (!HTTP_URL_RE.test(value)) return false
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return false
  }
  return (
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    parsed.hostname.trim().length > 0 &&
    parsed.hostname !== '.' &&
    parsed.hostname !== '..'
  )
}

function isValidIsoDateTime(value: string): boolean {
  const match = ISO_DATETIME_RE.exec(value)
  if (!match) return false
  const [, datePart, hourStr, minuteStr, secondStr, tzPart, tzHourStr, tzMinuteStr] = match
  if (!isValidCalendarDate(datePart)) return false
  const hour = Number(hourStr)
  const minute = Number(minuteStr)
  const second = Number(secondStr)
  if (hour > 23 || minute > 59 || second > 59) return false
  if (tzPart !== 'Z') {
    const tzHour = Number(tzHourStr)
    const tzMinute = Number(tzMinuteStr)
    if (tzHour > 23 || tzMinute > 59) return false
  }
  return !Number.isNaN(Date.parse(value))
}

export const calendarDateSchema = z
  .string()
  .refine(isValidCalendarDate, { message: 'Must be a valid calendar date (YYYY-MM-DD)' })

export const httpUrlSchema = z
  .string()
  .refine(isValidHttpUrl, { message: 'Must be a valid http:// or https:// URL' })

export const sha256Schema = z
  .string()
  .regex(SHA256_HEX_RE, 'Must be a 64-character hexadecimal SHA-256 digest')

export const isoDateTimeSchema = z
  .string()
  .refine(isValidIsoDateTime, { message: 'Must be a valid ISO 8601 datetime with timezone offset' })

export const CauseSchema = z
  .object({
    label: z.enum(CAUSE_LABELS),
    role: z.enum(CAUSE_ROLES),
    confidence: z.enum(CAUSE_CONFIDENCES),
    source_ids: z.array(nonEmptyString),
  })
  .strict()
  .superRefine((cause, ctx) => {
    const seen = new Set<string>()
    for (let i = 0; i < cause.source_ids.length; i += 1) {
      const sourceId = cause.source_ids[i]
      if (seen.has(sourceId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['source_ids', i],
          message: `Duplicate source_id '${sourceId}' in cause '${cause.label}'`,
        })
      }
      seen.add(sourceId)
    }
  })

export const SupportingSourceSchema = z
  .object({
    id: nonEmptyString,
    url: httpUrlSchema,
    published_at: calendarDateSchema.nullable(),
    retrieved_at: calendarDateSchema,
    available_at_cutoff: z.boolean(),
    reveals_outcome: z.boolean(),
  })
  .strict()

export const EvalCaseSchema = z
  .object({
    id: nonEmptyString,
    company: nonEmptyString,
    category: nonEmptyString,
    idea_blinded: nonEmptyString,
    assessment_cutoff: calendarDateSchema.nullable(),
    outcome: z.enum(OUTCOMES),
    causes: z.array(CauseSchema),
    externally_observable_signals: z.array(z.string()),
    internal_only_signals: z.array(z.string()),
    supporting_sources: z.array(SupportingSourceSchema),
    comparable_companies: z.array(z.string()),
    changed_conditions: z.array(z.string()),
    split: z.enum(SPLITS),
    evidence_gaps: z.array(nonEmptyString).optional(),
    legacy_id: nonEmptyString.optional(),
    notes: z.string().optional(),
  })
  .strict()
  .superRefine((record, ctx) => {
    const gaps = new Set(record.evidence_gaps ?? [])

    if (record.assessment_cutoff === null && !gaps.has('missing_assessment_cutoff')) {
      ctx.addIssue({
        code: 'custom',
        path: ['assessment_cutoff'],
        message:
          "assessment_cutoff cannot be null unless evidence_gaps includes 'missing_assessment_cutoff'",
      })
    }

    const sourceIds = new Set<string>()
    for (let i = 0; i < record.supporting_sources.length; i += 1) {
      const source = record.supporting_sources[i]
      if (sourceIds.has(source.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['supporting_sources', i, 'id'],
          message: `Duplicate supporting source id '${source.id}'`,
        })
      }
      sourceIds.add(source.id)

      if (
        record.assessment_cutoff !== null &&
        source.published_at !== null &&
        source.available_at_cutoff === true &&
        source.published_at > record.assessment_cutoff
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['supporting_sources', i, 'available_at_cutoff'],
          message: `Source '${source.id}' published_at (${source.published_at}) is after assessment_cutoff (${record.assessment_cutoff}) and cannot have available_at_cutoff: true`,
        })
      }
    }

    const causeLabels = new Set<string>()
    for (let i = 0; i < record.causes.length; i += 1) {
      const cause = record.causes[i]
      if (causeLabels.has(cause.label)) {
        ctx.addIssue({
          code: 'custom',
          path: ['causes', i, 'label'],
          message: `Duplicate cause label '${cause.label}'`,
        })
      }
      causeLabels.add(cause.label)

      for (let j = 0; j < cause.source_ids.length; j += 1) {
        const refId = cause.source_ids[j]
        if (!sourceIds.has(refId)) {
          ctx.addIssue({
            code: 'custom',
            path: ['causes', i, 'source_ids', j],
            message: `Dangling source_id '${refId}' not found in supporting_sources`,
          })
        }
      }

      if (
        HIGH_CONFIDENCE_SET.has(cause.confidence) &&
        cause.source_ids.length === 0 &&
        !gaps.has('missing_supporting_sources')
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['causes', i, 'source_ids'],
          message: `High-confidence cause '${cause.label}' (${cause.confidence}) requires at least one source_id unless evidence_gaps includes 'missing_supporting_sources'`,
        })
      }
    }
  })

export const RunMetadataSchema = z
  .object({
    run_id: nonEmptyString,
    experiment: z.enum(EXPERIMENTS),
    mode: z.enum(RUN_MODES),
    split: z.enum(SPLITS),
    model: z
      .object({
        provider: nonEmptyString,
        name: nonEmptyString,
        release: nonEmptyString,
      })
      .strict(),
    prompt: z
      .object({
        path: nonEmptyString,
        commit: nonEmptyString,
        changelog_ref: nonEmptyString,
      })
      .strict(),
    scoring: z
      .object({
        version: nonEmptyString,
        commit: nonEmptyString,
        changelog_ref: nonEmptyString,
      })
      .strict(),
    corpus_sha256: sha256Schema,
    evidence_snapshot_sha256: sha256Schema.nullable().optional(),
    lootdrop_snapshot_sha256: sha256Schema.nullable().optional(),
    ran_at: isoDateTimeSchema,
  })
  .strict()
  .superRefine((meta, ctx) => {
    if (
      meta.mode === 'backtest' &&
      (meta.evidence_snapshot_sha256 === undefined || meta.evidence_snapshot_sha256 === null)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['evidence_snapshot_sha256'],
        message: "evidence_snapshot_sha256 is required and cannot be null in 'backtest' mode",
      })
    }
  })

export const ManifestFileEntrySchema = z
  .object({
    path: nonEmptyString,
    sha256: sha256Schema,
    count: z.number().int().min(0),
  })
  .strict()

export const ManifestSchema = z
  .object({
    version: nonEmptyString,
    created_at: z.union([calendarDateSchema, isoDateTimeSchema]),
    files: z
      .object({
        dev: ManifestFileEntrySchema,
        held_out: ManifestFileEntrySchema,
        controls: ManifestFileEntrySchema,
      })
      .strict(),
    evidence_snapshot_sha256: sha256Schema.optional(),
    notes: z.string().optional(),
  })
  .strict()

export type Outcome = (typeof OUTCOMES)[number]
export type CauseLabel = (typeof CAUSE_LABELS)[number]
export type CauseRole = (typeof CAUSE_ROLES)[number]
export type CauseConfidence = (typeof CAUSE_CONFIDENCES)[number]
export type Split = (typeof SPLITS)[number]
export type Experiment = (typeof EXPERIMENTS)[number]
export type RunMode = (typeof RUN_MODES)[number]
export type EvalCause = z.infer<typeof CauseSchema>
export type SupportingSource = z.infer<typeof SupportingSourceSchema>
export type EvalCase = z.infer<typeof EvalCaseSchema>
export type RunMetadata = z.infer<typeof RunMetadataSchema>
export type Manifest = z.infer<typeof ManifestSchema>

export interface CorpusSplitsInput {
  dev: EvalCase[]
  heldOut: EvalCase[]
  controls: EvalCase[]
}

export interface CorpusSplitValidationResult {
  valid: boolean
  errors: string[]
}

export function normalizeEntityName(raw: string): string {
  let normalized = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{M}\p{N}.]+/gu, ' ')
    .replace(DOTTED_ACRONYM_RE, (token) => token.replace(/\./g, ''))
    .replace(/\.+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  while (LEGAL_SUFFIX_RE.test(normalized)) {
    const stripped = normalized.replace(LEGAL_SUFFIX_RE, '').trim()
    if (stripped.length === 0) break
    normalized = stripped
  }

  return normalized
}

function formatZodIssues(issues: z.ZodIssue[]): string {
  return issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : '<root>'
      return `${path}: ${issue.message}`
    })
    .join('; ')
}

export function validateJsonlFile(filePath: string): EvalCase[] {
  const raw = readFileSync(filePath, 'utf8')
  if (raw.trim().length === 0) {
    return []
  }

  const lines = raw.split(/\r?\n/)
  const cases: EvalCase[] = []
  const errors: string[] = []

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNumber = idx + 1
    const line = lines[idx]
    if (line.trim().length === 0) continue

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(line)
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      errors.push(`${filePath}:${lineNumber}: invalid JSON (${detail})`)
      continue
    }

    const result = EvalCaseSchema.safeParse(parsedJson)
    if (!result.success) {
      errors.push(`${filePath}:${lineNumber}: ${formatZodIssues(result.error.issues)}`)
      continue
    }

    cases.push(result.data)
  }

  if (errors.length > 0) {
    throw new Error(`Validation failed for ${filePath}:\n${errors.join('\n')}`)
  }

  return cases
}

export function validateCorpusSplits(input: CorpusSplitsInput): CorpusSplitValidationResult {
  const errors: string[] = []
  const seenIds = new Map<string, Split>()
  const entitySplits = new Map<string, { split: Split; exampleName: string }>()

  const groups: ReadonlyArray<{ expectedSplit: Split; label: string; records: EvalCase[] }> = [
    { expectedSplit: 'dev', label: 'dev', records: input.dev },
    { expectedSplit: 'held_out', label: 'heldOut', records: input.heldOut },
    { expectedSplit: 'control', label: 'controls', records: input.controls },
  ]

  for (const { expectedSplit, label, records } of groups) {
    for (const record of records) {
      if (record.split !== expectedSplit) {
        errors.push(
          `Case '${record.id}' in ${label} has mismatched split '${record.split}' (expected '${expectedSplit}')`,
        )
      }

      const prevSplit = seenIds.get(record.id)
      if (prevSplit !== undefined) {
        if (prevSplit === expectedSplit) {
          errors.push(`Duplicate case id '${record.id}' in '${expectedSplit}'`)
        } else {
          errors.push(
            `Duplicate case id '${record.id}' found in both '${prevSplit}' and '${expectedSplit}'`,
          )
        }
      } else {
        seenIds.set(record.id, expectedSplit)
      }

      const normalized = normalizeEntityName(record.company)
      if (normalized.length === 0) {
        errors.push(`Case '${record.id}' has empty normalized company name '${record.company}'`)
        continue
      }

      const existing = entitySplits.get(normalized)
      if (existing !== undefined && existing.split !== expectedSplit) {
        errors.push(
          `Entity leakage across splits: '${record.company}' (normalized '${normalized}', case '${record.id}' in '${expectedSplit}') overlaps with '${existing.exampleName}' in '${existing.split}'`,
        )
      } else if (existing === undefined) {
        entitySplits.set(normalized, { split: expectedSplit, exampleName: record.company })
      }
    }
  }

  return { valid: errors.length === 0, errors }
}

function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function hashEvidenceDir(datasetDir: string): string | null {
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
  const walk = (currentDir: string) => {
    for (const name of readdirSync(currentDir).sort()) {
      const fullPath = join(currentDir, name)
      const entryStat = lstatSync(fullPath)
      if (entryStat.isSymbolicLink()) {
        throw new Error(`Refusing to hash symlink inside evidence directory: ${fullPath}`)
      }
      if (entryStat.isDirectory()) walk(fullPath)
      else if (entryStat.isFile())
        relPaths.push(relative(evidenceDir, fullPath).split(sep).join('/'))
      else {
        throw new Error(`Refusing to skip non-regular entry inside evidence directory: ${fullPath}`)
      }
    }
  }
  walk(evidenceDir)
  if (relPaths.length === 0) return null
  const lines = relPaths.map((relPath) => `${relPath}:${sha256File(join(evidenceDir, relPath))}`)
  return createHash('sha256').update(lines.join('\n')).digest('hex')
}

function runCli(datasetDir: string): number {
  const dir = resolve(datasetDir)
  const devPath = join(dir, 'dev.jsonl')
  const heldOutPath = join(dir, 'held_out.jsonl')
  const controlsPath = join(dir, 'controls.jsonl')
  const manifestPath = join(dir, 'manifest.json')

  const errors: string[] = []
  const loaded: CorpusSplitsInput = { dev: [], heldOut: [], controls: [] }
  const failedSplits = new Set<keyof CorpusSplitsInput>()

  const splitFiles: ReadonlyArray<{
    key: keyof CorpusSplitsInput
    path: string
    name: string
  }> = [
    { key: 'dev', path: devPath, name: 'dev.jsonl' },
    { key: 'heldOut', path: heldOutPath, name: 'held_out.jsonl' },
    { key: 'controls', path: controlsPath, name: 'controls.jsonl' },
  ]

  for (const file of splitFiles) {
    if (!existsSync(file.path)) {
      failedSplits.add(file.key)
      errors.push(`Missing required split file: ${file.name}`)
      continue
    }
    try {
      loaded[file.key] = validateJsonlFile(file.path)
    } catch (err) {
      failedSplits.add(file.key)
      errors.push(err instanceof Error ? err.message : String(err))
    }
  }

  const splitResult = validateCorpusSplits(loaded)
  if (!splitResult.valid) {
    errors.push(...splitResult.errors)
  }

  if (existsSync(manifestPath)) {
    try {
      const manifestRaw: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
      const parsed = ManifestSchema.safeParse(manifestRaw)
      if (!parsed.success) {
        errors.push(`manifest.json: ${formatZodIssues(parsed.error.issues)}`)
      } else {
        const checks: ReadonlyArray<{
          entryName: keyof Manifest['files']
          splitKey: keyof CorpusSplitsInput
          expectedPath: string
          actualPath: string
          actualCount: number
        }> = [
          {
            entryName: 'dev',
            splitKey: 'dev',
            expectedPath: 'dev.jsonl',
            actualPath: devPath,
            actualCount: loaded.dev.length,
          },
          {
            entryName: 'held_out',
            splitKey: 'heldOut',
            expectedPath: 'held_out.jsonl',
            actualPath: heldOutPath,
            actualCount: loaded.heldOut.length,
          },
          {
            entryName: 'controls',
            splitKey: 'controls',
            expectedPath: 'controls.jsonl',
            actualPath: controlsPath,
            actualCount: loaded.controls.length,
          },
        ]

        for (const check of checks) {
          const entry = parsed.data.files[check.entryName]
          if (entry.path !== check.expectedPath) {
            errors.push(
              `manifest.json files.${check.entryName}.path mismatch (expected '${check.expectedPath}', got '${entry.path}')`,
            )
          }
          if (failedSplits.has(check.splitKey)) continue
          const actualHash = sha256File(check.actualPath)
          if (entry.sha256.toLowerCase() !== actualHash) {
            errors.push(
              `manifest.json files.${check.entryName}.sha256 mismatch (expected ${entry.sha256}, got ${actualHash})`,
            )
          }
          if (entry.count !== check.actualCount) {
            errors.push(
              `manifest.json files.${check.entryName}.count mismatch (expected ${entry.count}, got ${check.actualCount})`,
            )
          }
        }

        let actualEvidenceSha: string | null = null
        try {
          actualEvidenceSha = hashEvidenceDir(dir)
        } catch (err) {
          errors.push(err instanceof Error ? err.message : String(err))
        }
        const declaredEvidenceSha = parsed.data.evidence_snapshot_sha256?.toLowerCase() ?? null
        if (declaredEvidenceSha !== null && actualEvidenceSha === null) {
          errors.push(
            `manifest.json evidence_snapshot_sha256 declared (${declaredEvidenceSha}) but no evidence files found`,
          )
        } else if (declaredEvidenceSha === null && actualEvidenceSha !== null) {
          errors.push(
            `evidence/ directory exists (sha256 ${actualEvidenceSha}) but manifest.json lacks evidence_snapshot_sha256`,
          )
        } else if (
          declaredEvidenceSha !== null &&
          actualEvidenceSha !== null &&
          declaredEvidenceSha !== actualEvidenceSha
        ) {
          errors.push(
            `manifest.json evidence_snapshot_sha256 mismatch (expected ${declaredEvidenceSha}, got ${actualEvidenceSha})`,
          )
        }
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      errors.push(`manifest.json: invalid JSON (${detail})`)
    }
  }

  if (errors.length > 0) {
    console.error(`Dataset validation failed (${errors.length} error(s)):`)
    for (const error of errors) {
      console.error(`  - ${error}`)
    }
    return 1
  }

  console.log(
    `OK: dev=${loaded.dev.length}, held_out=${loaded.heldOut.length}, controls=${loaded.controls.length}` +
      (existsSync(manifestPath) ? ' (manifest verified)' : ''),
  )
  return 0
}

function resolveEntryPath(entry: string): string {
  const resolved = resolve(entry)
  try {
    return realpathSync(resolved)
  } catch {
    return resolved
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolveEntryPath(process.argv[1])).href
) {
  const datasetDir = process.argv[2]
  if (!datasetDir) {
    console.error('Usage: node eval/schema/validate.ts <dataset-dir>')
    process.exitCode = 1
  } else {
    process.exitCode = runCli(datasetDir)
  }
}
