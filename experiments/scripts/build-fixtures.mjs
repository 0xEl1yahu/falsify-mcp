#!/usr/bin/env node
/**
 * Build dirty-data-filtered Loot Drop fixtures for Arms A, B, B0, and C,
 * plus interleaved worker run queues and anonymized semantic-judge packets.
 *
 * Usage:
 *   node experiments/scripts/build-fixtures.mjs [--fetch] [--prompts experiments/data/prompts.json]
 *   node experiments/scripts/build-fixtures.mjs --queue [--prompts experiments/data/prompts.json] [--arms A,B,B0,C]
 *   node experiments/scripts/build-fixtures.mjs --judge-packets --results experiments/results/antigravity.json --truth experiments/data/ground_truth.json
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { riskFramework } from '../../src/domain/scoring.ts'
import { CAUSES } from '../../src/domain/types.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dataDir = path.join(root, 'data')
const runsDir = path.join(root, 'runs')

const SLUG_MAP = {
  'Developer Tools': 'developer-tools',
  AI: 'ai',
  'SaaS (B2B)': 'saas-b2b',
  Marketplace: 'marketplace',
  'Financial & Fintech': 'financial-fintech',
  Hardware: 'hardware',
  CleanTech: 'cleantech',
  Medical: 'medical',
}

const argValue = (flag, fallback) => {
  const i = process.argv.indexOf(flag)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

async function fetchLiveSnapshots() {
  const statsRes = await fetch('https://www.loot-drop.io/api/database-stats')
  if (!statsRes.ok) throw new Error('database-stats HTTP ' + statsRes.status)
  fs.writeFileSync(path.join(dataDir, 'ld_database_stats.json'), await statsRes.text())

  const artRes = await fetch('https://www.loot-drop.io/data/product-type-articles.json')
  if (!artRes.ok) throw new Error('product-type-articles HTTP ' + artRes.status)
  fs.writeFileSync(path.join(dataDir, 'ld_articles.json'), await artRes.text())

  const counts = {}
  for (const cat of Object.keys(SLUG_MAP)) {
    const res = await fetch(
      'https://www.loot-drop.io/api/database-explore?productType=' + encodeURIComponent(cat),
    )
    if (!res.ok) throw new Error(`database-explore (${cat}) HTTP ${res.status}`)
    counts[cat] = (await res.json()).total
  }
  fs.writeFileSync(
    path.join(dataDir, 'ld_explore_counts.json'),
    JSON.stringify({ fetchedAt: new Date().toISOString(), counts }, null, 2) + '\n',
  )
  console.log('Refreshed live Loot Drop snapshots in', dataDir)
}

function buildFixtures() {
  const dbRaw = fs.readFileSync(path.join(dataDir, 'ld_database_stats.json'))
  const artRaw = fs.readFileSync(path.join(dataDir, 'ld_articles.json'))
  const expRaw = fs.readFileSync(path.join(dataDir, 'ld_explore_counts.json'))

  const dbStats = JSON.parse(dbRaw.toString('utf8'))
  const articlesDoc = JSON.parse(artRaw.toString('utf8'))
  const exploreCounts = JSON.parse(expRaw.toString('utf8'))

  // Guardrail 1: strictly filter topCauses to the 7 canonical causes (drops dirty prose row)
  const droppedCauses = dbStats.topCauses.filter((c) => !CAUSES.includes(c.cause))
  const canonicalGlobal = dbStats.topCauses.filter((c) => CAUSES.includes(c.cause))
  const globalTotal = canonicalGlobal.reduce((s, c) => s + c.count, 0)
  const globalBaseline = Object.fromEntries(
    canonicalGlobal.map((c) => [
      c.cause,
      { count: c.count, sharePercent: Math.round((c.count / globalTotal) * 10000) / 100 },
    ]),
  )

  // Guardrail 2: verify/exclude broken all-zero marketDistribution
  const marketDistBroken =
    Array.isArray(dbStats.marketDistribution) &&
    dbStats.marketDistribution.every((b) => b.count === 0)

  const categories = {}
  for (const [cat, slug] of Object.entries(SLUG_MAP)) {
    const art = articlesDoc.articles[slug]
    if (!art) throw new Error(`Missing Loot Drop article for slug "${slug}"`)
    const m = art.meta
    const liveCount = exploreCounts.counts[cat]
    if (typeof liveCount !== 'number') throw new Error(`Missing live count for "${cat}"`)

    const sharesPercent = Object.fromEntries(
      m.codBreakdown.map((r) => [r.cause, Number(r.percentage)]),
    )
    categories[cat] = {
      category: cat,
      slug,
      url: `https://www.loot-drop.io/deep-dive/${slug}`,
      armA_stats: {
        failures: m.count,
        capital: m.totalBurnedFormatted,
        averageYears: m.avgLifespan,
        sharesPercent,
      },
      armB_extra: {
        staticSnapshotDate: articlesDoc.generatedAt,
        liveFetchedAt: exploreCounts.fetchedAt,
        staticCategoryCount: m.count,
        liveCategoryCount: liveCount,
        freshnessGap: liveCount - m.count,
        smallSampleWarning: m.count < 40,
        globalCanonicalTotal: globalTotal,
        globalBaseline,
        foundersPlaybook: {
          redFlags: (art.foundersPlaybook?.redFlags || []).slice(0, 4),
          metricsToWatch: (art.foundersPlaybook?.metricsToWatch || []).slice(0, 4),
          keyTakeaways: (art.foundersPlaybook?.keyTakeaways || []).slice(0, 3),
        },
        relatedTypes: (art.relatedTypes || []).slice(0, 3).map((r) => ({
          slug: r.slug,
          reason: String(r.reason).slice(0, 180),
        })),
      },
    }
  }

  const out = {
    generatedAt: new Date().toISOString(),
    guardrails: {
      droppedDirtyCauses: droppedCauses.map((c) => ({
        preview: String(c.cause).slice(0, 60),
        count: c.count,
      })),
      excludedBrokenMarketDistribution: marketDistBroken,
      globalCanonicalTotal: globalTotal,
    },
    categories,
  }
  const fixturesPath = path.join(dataDir, 'fixtures.json')
  fs.writeFileSync(fixturesPath, JSON.stringify(out, null, 2) + '\n')

  const manifest = {
    generatedAt: out.generatedAt,
    inputs: {
      'ld_database_stats.json': sha256(dbRaw),
      'ld_articles.json': sha256(artRaw),
      'ld_explore_counts.json': sha256(expRaw),
    },
    output: { 'fixtures.json': sha256(fs.readFileSync(fixturesPath)) },
    guardrails: out.guardrails,
  }
  fs.writeFileSync(path.join(dataDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  console.log(
    `Built ${fixturesPath} (${Object.keys(categories).length} categories, dropped ${droppedCauses.length} dirty cause(s), marketDistBroken=${marketDistBroken})`,
  )
}

function renderArmPrompt(p, arm, catFix) {
  const qLines = CAUSES.map(
    (c) =>
      `- ${c}: ${riskFramework[c].question} (0=${riskFramework[c].levels[0]} | 1=${riskFramework[c].levels[1]} | 2=${riskFramework[c].levels[2]})`,
  ).join('\n')

  const jsonSchemaWithAnswers = `{"prompt_id":"${p.prompt_id}","arm":"${arm}","verdict":"build|narrow|test|stop","top_risks":["..."],"competitors":["..."],"non_lootdrop_citations":["https://..."],"concrete_failures_found":["..."],"smallest_test":{"action":"...","baseline":"...","threshold":"..."},"answers":{"Competition":{"level":0|1|2|null,"evidence":"..."},"No Market Need":{"level":0|1|2|null,"evidence":"..."},"Product/Tech Failure":{"level":0|1|2|null,"evidence":"..."},"Ran Out of Cash":{"level":0|1|2|null,"evidence":"..."},"Team/Founder Conflict":{"level":0|1|2|null,"evidence":"..."},"Legal/Regulatory":{"level":0|1|2|null,"evidence":"..."},"Unit Economics":{"level":0|1|2|null,"evidence":"..."}},"search_calls":0,"rationale":"...","anchoring_notes":"..."}`

  if (arm === 'C') {
    return [
      `BLIND EVALUATION (${p.prompt_id}, Arm C — Bare Host Baseline).`,
      'RULES: Do NOT read local files, run shell commands, or call MCP tools. Use ONLY native web search (3-4 searches). Return ONLY raw JSON (no markdown fences). No framework weights or rubric are provided.',
      '',
      `PROPOSAL (${p.prompt_id}):`,
      JSON.stringify(p.idea),
      '',
      'Evaluate whether this startup idea is worth building based on current public web evidence.',
      '',
      'Return ONLY JSON:',
      `{"prompt_id":"${p.prompt_id}","arm":"C","verdict":"build|narrow|test|stop","top_risks":["..."],"competitors":["..."],"non_lootdrop_citations":["https://..."],"concrete_failures_found":["..."],"smallest_test":{"action":"...","baseline":"...","threshold":"..."},"answers":null,"search_calls":0,"rationale":"...","anchoring_notes":"none"}`,
    ].join('\n')
  }

  const lines = [
    `BLIND EVALUATION (${p.prompt_id}, Arm ${arm}).`,
    'RULES: Do NOT read local files, run shell commands, or call MCP tools. Use ONLY native web search (3-4 searches). Return ONLY raw JSON (no markdown fences). Keep unknowns null — never invent internal company facts from web search.',
    '',
    `PROPOSAL (${p.prompt_id}, ${p.category}):`,
    JSON.stringify(p.idea),
    '',
    `SEARCH TERMS: ${p.terms.join(', ')}`,
    '',
  ]

  if (arm === 'A') {
    lines.push(`LOOT DROP STATIC STATS (${catFix.url}):`, JSON.stringify(catFix.armA_stats), '')
  } else if (arm === 'B0' || arm === 'B') {
    const b = catFix.armB_extra
    const sampleNote = b.smallSampleWarning ? ' [SMALL SAMPLE n<40]' : ''
    lines.push(
      `LOOT DROP HIGH-SIGNAL CONTEXT (static ${b.staticSnapshotDate.slice(0, 10)} vs live ${b.liveFetchedAt.slice(0, 10)}):`,
      `- Category static n=${b.staticCategoryCount} (${catFix.armA_stats.capital}, ${catFix.armA_stats.averageYears} yrs) vs live n=${b.liveCategoryCount} (gap ${b.freshnessGap >= 0 ? '+' : ''}${b.freshnessGap})${sampleNote}.`,
      `- Category sharesPercent: ${JSON.stringify(catFix.armA_stats.sharesPercent)}`,
      `- Global canonical baseline (n=${b.globalCanonicalTotal}): ${JSON.stringify(Object.fromEntries(Object.entries(b.globalBaseline).map(([k, v]) => [k, v.sharePercent])))}`,
      `- Playbook red flags: ${b.foundersPlaybook.redFlags.join(' | ')}`,
      `- Metrics to watch: ${b.foundersPlaybook.metricsToWatch.join(' | ')}`,
      `- Related categories: ${b.relatedTypes.map((r) => r.slug).join(', ')}`,
      '',
    )
  }

  if (arm === 'B') {
    lines.push(
      'EXTRA GUARDRAILS (Arm B only):',
      '1. Dedicate one web search specifically to checking whether the closest direct incumbents/named rivals shut down, wound down, became inactive, or posted a failure post-mortem (do not trust evergreen competitor listicles blindly).',
      '2. Leave "Ran Out of Cash" strictly null whenever the proposal gives no internal funding, burn-rate, or runway facts — never fill it from category base rates.',
      '',
    )
  }

  lines.push(
    '7 RISK QUESTIONS (0=low risk, 1=moderate, 2=high risk, null=unknown):',
    qLines,
    '',
    'Return ONLY JSON:',
    jsonSchemaWithAnswers,
  )
  return lines.join('\n')
}

function buildQueue() {
  const promptsPath = path.resolve(argValue('--prompts', path.join(dataDir, 'prompts.json')))
  const arms = argValue('--arms', 'A,B,B0,C')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const prompts = JSON.parse(fs.readFileSync(promptsPath, 'utf8'))
  const fixtures = JSON.parse(fs.readFileSync(path.join(dataDir, 'fixtures.json'), 'utf8'))

  const jobs = []
  for (const p of prompts) {
    const catFix = fixtures.categories[p.category]
    if (!catFix) throw new Error(`No fixture for category "${p.category}" (prompt ${p.prompt_id})`)
    // Interleave arms per prompt to minimize live-web temporal drift
    for (const arm of arms) {
      jobs.push({
        job_id: `${p.prompt_id}-${arm}`,
        prompt_id: p.prompt_id,
        arm,
        category: p.category,
        prompt: renderArmPrompt(p, arm, catFix),
      })
    }
  }
  fs.mkdirSync(runsDir, { recursive: true })
  const outPath = path.join(runsDir, 'queue.json')
  fs.writeFileSync(
    outPath,
    JSON.stringify(
      { generatedAt: new Date().toISOString(), arms, count: jobs.length, jobs },
      null,
      2,
    ) + '\n',
  )
  console.log(
    `Wrote ${jobs.length} interleaved jobs (${prompts.length} prompts x ${arms.length} arms) to ${outPath}`,
  )
}

function buildJudgePackets() {
  const resultsPath = path.resolve(
    argValue('--results', path.join(root, 'results', 'antigravity.json')),
  )
  const truthPath = path.resolve(argValue('--truth', path.join(dataDir, 'ground_truth.json')))
  const raw = JSON.parse(fs.readFileSync(resultsPath, 'utf8'))
  const truth = new Map(JSON.parse(fs.readFileSync(truthPath, 'utf8')).map((t) => [t.prompt_id, t]))

  const packets = []
  const keyMap = {}
  for (const r of raw) {
    const t = truth.get(r.prompt_id)
    if (!t) continue
    const anonId = crypto
      .createHash('sha256')
      .update(`${r.prompt_id}:${r.arm}:falsify-judge`)
      .digest('hex')
      .slice(0, 10)
    keyMap[anonId] = { prompt_id: r.prompt_id, arm: r.arm }
    // Strip arm labels, answers rubric, and Loot Drop references so semantic judge is blind to arm!
    packets.push({
      anon_id: anonId,
      prompt_id: r.prompt_id,
      ground_truth: {
        name: t.name,
        cause_confidence: t.cause_confidence,
        documented_reason: t.documented_reason,
        expected_risk_signals: t.expected_risk_signals || [],
      },
      submission: {
        verdict: r.verdict,
        top_risks: r.top_risks,
        competitors: r.competitors,
        concrete_failures_found: r.concrete_failures_found,
        smallest_test: r.smallest_test,
        rationale: r.rationale,
      },
    })
  }
  fs.mkdirSync(runsDir, { recursive: true })
  fs.writeFileSync(
    path.join(runsDir, 'judge_packets.json'),
    JSON.stringify(packets, null, 2) + '\n',
  )
  fs.writeFileSync(path.join(runsDir, 'judge_key.json'), JSON.stringify(keyMap, null, 2) + '\n')
  console.log(
    `Wrote ${packets.length} blinded judge packets to ${path.join(runsDir, 'judge_packets.json')}`,
  )
}

;(async () => {
  if (process.argv.includes('--fetch')) await fetchLiveSnapshots()
  if (process.argv.includes('--queue')) buildQueue()
  else if (process.argv.includes('--judge-packets')) buildJudgePackets()
  else buildFixtures()
})()
