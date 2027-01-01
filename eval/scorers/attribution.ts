import { CAUSE_LABELS } from '../schema/validate.ts'
import type { CauseLabel } from '../schema/validate.ts'

export interface AttributionCase {
  gold: CauseLabel[]
  predicted: CauseLabel[]
}

export interface PredictedAttribution {
  label: CauseLabel
  source_ids: string[]
}

export interface LabelMetrics {
  tp: number
  fp: number
  fn: number
  precision: number | null
  recall: number | null
  f1: number | null
  support: number
}

export interface MacroF1Options {
  labels?: readonly CauseLabel[]
}

export interface MacroF1Result {
  macroF1: number | null
  activeLabels: CauseLabel[]
  perLabel: Partial<Record<CauseLabel, LabelMetrics>>
}

const VALID_CAUSE_LABELS = new Set<string>(CAUSE_LABELS)

function deduplicateLabels(labels: readonly CauseLabel[]): CauseLabel[] {
  const seen = new Set<CauseLabel>()
  const unique: CauseLabel[] = []
  for (const label of labels) {
    if (!VALID_CAUSE_LABELS.has(label)) {
      throw new RangeError(`Unknown cause label: '${String(label)}'`)
    }
    if (seen.has(label)) continue
    seen.add(label)
    unique.push(label)
  }
  return unique
}

export function macroF1(cases: AttributionCase[], options?: MacroF1Options): MacroF1Result {
  const labels = deduplicateLabels(options?.labels ?? CAUSE_LABELS)
  const perLabel: Partial<Record<CauseLabel, LabelMetrics>> = Object.create(null)
  const activeLabels: CauseLabel[] = []
  let activeF1Sum = 0

  for (const label of labels) {
    let tp = 0
    let fp = 0
    let fn = 0

    for (const item of cases) {
      const goldSet = new Set(item.gold)
      const predictedSet = new Set(item.predicted)
      const inGold = goldSet.has(label)
      const inPredicted = predictedSet.has(label)

      if (inGold && inPredicted) tp += 1
      else if (!inGold && inPredicted) fp += 1
      else if (inGold && !inPredicted) fn += 1
    }

    const support = tp + fn
    const total = tp + fp + fn

    if (total === 0) {
      perLabel[label] = {
        tp,
        fp,
        fn,
        precision: null,
        recall: null,
        f1: null,
        support,
      }
      continue
    }

    const precision = tp + fp > 0 ? tp / (tp + fp) : null
    const recall = tp + fn > 0 ? tp / (tp + fn) : null
    const f1 =
      tp === 0 || precision === null || recall === null
        ? 0
        : (2 * precision * recall) / (precision + recall)

    perLabel[label] = { tp, fp, fn, precision, recall, f1, support }
    activeLabels.push(label)
    activeF1Sum += f1
  }

  return {
    macroF1: activeLabels.length === 0 ? null : activeF1Sum / activeLabels.length,
    activeLabels,
    perLabel,
  }
}

export function unsupportedAttributionRate(
  predicted: PredictedAttribution[],
  validSourceIds: ReadonlySet<string> | string[],
): number | null {
  if (predicted.length === 0) return null

  const validSet = validSourceIds instanceof Set ? validSourceIds : new Set(validSourceIds)
  let unsupported = 0

  for (const assertion of predicted) {
    const hasValidSource = assertion.source_ids.some(
      (id) => typeof id === 'string' && id.trim().length > 0 && validSet.has(id),
    )
    if (!hasValidSource) unsupported += 1
  }

  return unsupported / predicted.length
}
