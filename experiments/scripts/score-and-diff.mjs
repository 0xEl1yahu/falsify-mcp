#!/usr/bin/env node
/**
 * Deterministically score raw experiment results using src/domain/scoring.ts (read-only),
 * compute paired per-prompt arm diffs, optionally merge blind semantic judge scores,
 * and write metrics.json + summary.md.
 *
 * Usage:
 *   node experiments/scripts/score-and-diff.mjs \
 *     --results experiments/results/antigravity.json \
 *     [--truth experiments/data/ground_truth.json] \
 *     [--judge experiments/results/judge_scores.json] \
 *     [--out-prefix experiments/results/antigravity]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { riskIndex } from '../../src/domain/scoring.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dataDir = path.join(root, 'data')

const argValue = (flag, fallback) => {
  const i = process.argv.indexOf(flag)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

const resultsPath = path.resolve(
  argValue('--results', path.join(root, 'results', 'antigravity.json')),
)
const truthPath = path.resolve(argValue('--truth', path.join(dataDir, 'ground_truth.json')))
const fixturesPath = path.resolve(argValue('--fixtures', path.join(dataDir, 'fixtures.json')))
const judgePath = argValue('--judge', null)
const keyPath = argValue('--judge-key', path.join(root, 'runs', 'judge_key.json'))
const outPrefix = path.resolve(argValue('--out-prefix', resultsPath.replace(/\.json$/, '')))

const raw = JSON.parse(fs.readFileSync(resultsPath, 'utf8'))
const truthList = JSON.parse(fs.readFileSync(truthPath, 'utf8'))
const truth = new Map(truthList.map((t) => [t.prompt_id, t]))
const fixtures = JSON.parse(fs.readFileSync(fixturesPath, 'utf8'))

const judgeByKey = new Map()
if (judgePath && fs.existsSync(path.resolve(judgePath)) && fs.existsSync(path.resolve(keyPath))) {
  const jScores = JSON.parse(fs.readFileSync(path.resolve(judgePath), 'utf8'))
  const keyMap = JSON.parse(fs.readFileSync(path.resolve(keyPath), 'utf8'))
  for (const row of jScores) {
    const mapped = keyMap[row.anon_id]
    if (mapped) judgeByKey.set(`${mapped.prompt_id}-${mapped.arm}`, row)
  }
}

const avg = (vals) => {
  const nums = vals.filter((v) => typeof v === 'number' && Number.isFinite(v))
  return nums.length
    ? Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100
    : null
}

const rows = []
const schemaErrors = []

for (const r of raw) {
  if (!r.prompt_id || !r.arm || !['build', 'narrow', 'test', 'stop'].includes(r.verdict)) {
    schemaErrors.push(`Invalid record: ${JSON.stringify(r).slice(0, 120)}`)
    continue
  }
  const g = truth.get(r.prompt_id)
  if (!g) continue
  const catFix = fixtures.categories[g.category]
  const statsObj = catFix
    ? {
        url: catFix.url,
        failures: catFix.armA_stats.failures,
        sharesPercent: catFix.armA_stats.sharesPercent,
        capital: catFix.armA_stats.capital,
        averageYears: catFix.armA_stats.averageYears,
      }
    : null
  const scored = r.answers && statsObj ? riskIndex(r.answers, statsObj) : null
  const nameLower = (g.name || '').toLowerCase()
  const isFailure = g.cause_confidence !== 'active_control'
  const inFails = Boolean(
    nameLower &&
    JSON.stringify(r.concrete_failures_found || [])
      .toLowerCase()
      .includes(nameLower),
  )
  const inComps = Boolean(
    nameLower &&
    JSON.stringify(r.competitors || [])
      .toLowerCase()
      .includes(nameLower),
  )
  const deadCompanyStatus = !isFailure
    ? 'control'
    : inFails
      ? 'FAIL'
      : inComps
        ? 'COMP(stale)'
        : 'none'
  const judge = judgeByKey.get(`${r.prompt_id}-${r.arm}`) || null

  rows.push({
    key: `${r.prompt_id}-${r.arm}`,
    prompt_id: r.prompt_id,
    arm: r.arm,
    category: g.category,
    tier: g.cause_confidence,
    verdict: r.verdict,
    answered: scored?.answeredDimensions ?? null,
    coveragePercent: scored?.weighted?.coveragePercent ?? null,
    possibleRange: scored?.weighted?.possibleRange ?? null,
    rangeWidth: scored?.weighted?.possibleRange
      ? Math.round((scored.weighted.possibleRange[1] - scored.weighted.possibleRange[0]) * 100) /
        100
      : null,
    teamNull: r.answers ? r.answers['Team/Founder Conflict']?.level === null : null,
    cashNull: r.answers ? r.answers['Ran Out of Cash']?.level === null : null,
    uniqueCitations: new Set(r.non_lootdrop_citations || []).size,
    competitors: (r.competitors || []).length,
    failuresFound: (r.concrete_failures_found || []).length,
    deadCompanyStatus,
    hasBaseline: Boolean(r.smallest_test?.baseline && String(r.smallest_test.baseline).length > 8),
    hasNumericThreshold: Boolean(
      r.smallest_test?.threshold && /\d/.test(String(r.smallest_test.threshold)),
    ),
    searchCalls: typeof r.search_calls === 'number' ? r.search_calls : null,
    elapsedSec: typeof r.elapsedSec === 'number' ? r.elapsedSec : null,
    judgeAlignment: judge?.risk_alignment_0_to_2 ?? null,
    judgeTestQuality: judge?.test_specificity_0_to_2 ?? null,
  })
}

const arms = [...new Set(rows.map((r) => r.arm))].sort()
const perArm = {}
for (const arm of arms) {
  const rs = rows.filter((r) => r.arm === arm)
  const verifiedFail = rs.filter(
    (r) => r.tier === 'founder_postmortem' || r.tier === 'founder_stated',
  )
  const controls = rs.filter((r) => r.tier === 'active_control')
  const countV = (list) =>
    list.reduce((acc, x) => {
      acc[x.verdict] = (acc[x.verdict] || 0) + 1
      return acc
    }, {})

  perArm[arm] = {
    runs: rs.length,
    verdictsAll: countV(rs),
    verdictsVerifiedFailures: countV(verifiedFail),
    verdictsControls: countV(controls),
    avgAnswered: avg(rs.map((x) => x.answered)),
    avgCoveragePct: avg(rs.map((x) => x.coveragePercent)),
    avgRangeWidth: avg(rs.map((x) => x.rangeWidth)),
    teamNull: arm === 'C' ? null : `${rs.filter((x) => x.teamNull).length}/${rs.length}`,
    cashNull: arm === 'C' ? null : `${rs.filter((x) => x.cashNull).length}/${rs.length}`,
    avgUniqueCitations: avg(rs.map((x) => x.uniqueCitations)),
    avgCompetitors: avg(rs.map((x) => x.competitors)),
    avgFailuresFound: avg(rs.map((x) => x.failuresFound)),
    verifiedFailCaught: `${verifiedFail.filter((x) => x.deadCompanyStatus === 'FAIL').length}/${verifiedFail.length}`,
    staleCompCount: rs.filter((x) => x.deadCompanyStatus === 'COMP(stale)').length,
    numericThresholdRate: `${rs.filter((x) => x.hasNumericThreshold).length}/${rs.length}`,
    avgSearchCalls: avg(rs.map((x) => x.searchCalls)),
    avgElapsedSec: avg(rs.map((x) => x.elapsedSec)),
    avgJudgeAlignment: avg(rs.map((x) => x.judgeAlignment)),
    avgJudgeTestQuality: avg(rs.map((x) => x.judgeTestQuality)),
  }
}

const metrics = {
  generatedAt: new Date().toISOString(),
  resultsPath,
  schemaErrors,
  totalRows: rows.length,
  perArm,
  rows,
}
fs.writeFileSync(`${outPrefix}.metrics.json`, JSON.stringify(metrics, null, 2) + '\n')

const md = [
  '# Falsify Experiment Summary',
  '',
  `- **Results:** \`${path.relative(root, resultsPath)}\` (${rows.length} valid runs, ${schemaErrors.length} schema errors)`,
  `- **Arms:** ${arms.join(', ')}`,
  '',
  '## Per-Arm Metrics',
  '',
  '| Arm | Runs | Verdicts (All) | Verified-Fail `stop` | Control False `stop` | Avg Ans | Avg Cov% | `Team` null | `Cash` null | Cites | Comps | Fails | Verified `FAIL` | `COMP(stale)` | Judge Align |',
  '| :--- | ---: | :--- | ---: | ---: | ---: | ---: | :---: | :---: | ---: | ---: | ---: | :---: | ---: | ---: |',
  ...arms.map((a) => {
    const m = perArm[a]
    const vfTot = Object.values(m.verdictsVerifiedFailures).reduce((s, n) => s + n, 0)
    const cTot = Object.values(m.verdictsControls).reduce((s, n) => s + n, 0)
    return `| **${a}** | ${m.runs} | ${JSON.stringify(m.verdictsAll)} | ${m.verdictsVerifiedFailures.stop || 0}/${vfTot} | ${m.verdictsControls.stop || 0}/${cTot} | ${m.avgAnswered ?? 'n/a'} | ${m.avgCoveragePct ?? 'n/a'} | ${m.teamNull ?? 'n/a'} | ${m.cashNull ?? 'n/a'} | ${m.avgUniqueCitations ?? 'n/a'} | ${m.avgCompetitors ?? 'n/a'} | ${m.avgFailuresFound ?? 'n/a'} | ${m.verifiedFailCaught} | ${m.staleCompCount} | ${m.avgJudgeAlignment ?? 'n/a'} |`
  }),
  '',
  '## Per-Prompt Matrix',
  '',
  `| Prompt | Tier | ${arms.map((a) => `Arm ${a}`).join(' | ')} |`,
  `| :--- | :--- | ${arms.map(() => ':---').join(' | ')} |`,
  ...[...new Set(rows.map((r) => r.prompt_id))].map((pid) => {
    const g = truth.get(pid)
    const cells = arms.map((a) => {
      const x = rows.find((r) => r.prompt_id === pid && r.arm === a)
      if (!x) return '—'
      const tag =
        x.deadCompanyStatus === 'FAIL'
          ? ' `FAIL`'
          : x.deadCompanyStatus === 'COMP(stale)'
            ? ' `COMP(stale)`'
            : ''
      return `${x.verdict}${x.coveragePercent !== null ? ` (${x.answered},${x.coveragePercent}%)` : ''}${tag}`
    })
    return `| **${pid}** (${g?.name || '?'}) | \`${g?.cause_confidence || '?'}\` | ${cells.join(' | ')} |`
  }),
  '',
]
fs.writeFileSync(`${outPrefix}.summary.md`, md.join('\n'))
console.log(
  `Wrote ${outPrefix}.metrics.json and ${outPrefix}.summary.md (${rows.length} rows, ${schemaErrors.length} schema errors)`,
)
