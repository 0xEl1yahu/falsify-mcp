#!/usr/bin/env node
/**
 * Seeded stratified YC Graveyard sampler + anti-leakage validator.
 *
 * Modes:
 *   node experiments/scripts/build-corpus.mjs --sample [--seed 2026] [--per-category 3] [--exclude-pilot]
 *   node experiments/scripts/build-corpus.mjs --validate [--prompts experiments/data/prompts.json] [--truth experiments/data/ground_truth.json]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dataDir = path.join(root, 'data')

const PILOT_IDS = new Set([29641, 24816, 1786, 22701, 27694, 25892])

const CATEGORIES = [
  [
    'Developer Tools',
    (c, t) => /developer|devops|\bapi\b|testing|sdk|ci\/cd|observability/i.test(t),
  ],
  [
    'SaaS (B2B)',
    (c, t) =>
      /\bb2b\b|\bsaas\b/i.test(t) &&
      !/developer|devops|fintech|hardware|medical|biotech|cleantech|climate/i.test(t),
  ],
  ['Marketplace', (c, t) => /\bmarketplace\b/i.test(t)],
  [
    'AI',
    (c, t) =>
      /\bai\b|machine learning|\bnlp\b|\bllm\b|computer vision/i.test(t) &&
      /20(19|2[0-5])/.test(c.batch || ''),
  ],
  ['Financial & Fintech', (c, t) => /fintech|payments|banking|lending|credit|insurance/i.test(t)],
  ['Hardware', (c, t) => /hardware|robotics|\biot\b|drone|sensor|camera/i.test(t)],
  ['CleanTech', (c, t) => /cleantech|climate|solar|energy|battery|carbon|recycling|ev\b/i.test(t)],
  [
    'Medical',
    (c, t) =>
      /medical|healthcare|health tech|clinical|diagnostics|patient|telemedicine|hospital/i.test(t),
  ],
]

const VALID_CONFIDENCE = new Set([
  'founder_postmortem',
  'founder_stated',
  'status_only',
  'active_control',
])

const argValue = (flag, fallback) => {
  const i = process.argv.indexOf(flag)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

function makeRng(seed) {
  let s = seed >>> 0
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32
}

function sampleCorpus() {
  const seed = Number(argValue('--seed', '2026'))
  const perCategory = Number(argValue('--per-category', '3'))
  const excludePilot = process.argv.includes('--exclude-pilot')

  const rawPath = path.join(dataDir, 'yc_companies.json')
  const raw = JSON.parse(fs.readFileSync(rawPath, 'utf8'))
  const arr = Array.isArray(raw) ? raw : Object.values(raw).find(Array.isArray) || []
  const rand = makeRng(seed)
  const used = new Set()
  const candidates = []

  const isEligible = (c) =>
    (c.one_liner || '').trim().length > 15 &&
    (c.long_description || '').trim().length > 50 &&
    !/\b(crypto|nft|web3|defi|tokenomics)\b/i.test(`${c.name} ${c.one_liner}`) &&
    (!excludePilot || !PILOT_IDS.has(c.id))

  for (const [category, match] of CATEGORIES) {
    const pool = arr.filter((c) => {
      if (used.has(c.id) || !isEligible(c)) return false
      const text = [...(c.industries || []), ...(c.tags || []), c.one_liner || ''].join(' ')
      return match(c, text)
    })
    if (pool.length < perCategory) {
      throw new Error(
        `Category "${category}" only has ${pool.length} eligible YC entries (need ${perCategory})`,
      )
    }
    const shuffled = pool
      .map((item) => ({ item, key: rand() }))
      .sort((a, b) => a.key - b.key)
      .slice(0, perCategory)
      .map((x) => x.item)

    for (const c of shuffled) {
      used.add(c.id)
      candidates.push({
        candidate_id: `${category.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${c.id}`,
        category,
        in_pilot: PILOT_IDS.has(c.id),
        yc_id: c.id,
        name: c.name,
        batch: c.batch || null,
        website: c.website || null,
        industries: c.industries || [],
        tags: c.tags || [],
        one_liner: c.one_liner,
        long_description: c.long_description,
      })
    }
  }

  const outPath = path.join(dataDir, 'candidates.json')
  fs.writeFileSync(
    outPath,
    JSON.stringify(
      { seed, perCategory, excludePilot, count: candidates.length, candidates },
      null,
      2,
    ) + '\n',
  )
  console.log(
    `Wrote ${candidates.length} candidates (${CATEGORIES.length} categories x ${perCategory}) to ${outPath}`,
  )
  for (const [cat] of CATEGORIES) {
    const names = candidates
      .filter((c) => c.category === cat)
      .map((c) => `${c.name}${c.in_pilot ? '[pilot]' : ''}`)
    console.log(`  ${cat}: ${names.join(', ')}`)
  }
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function domainOf(url) {
  if (!url) return null
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return null
  }
}

function shortBatch(batch) {
  if (!batch) return null
  const m = batch.match(/(Winter|Summer|Spring|Fall)\s+20(\d{2})/i)
  if (!m) return null
  const letter = m[1][0].toUpperCase()
  return `${letter}${m[2]}`
}

function validateCorpus() {
  const promptsPath = path.resolve(argValue('--prompts', path.join(dataDir, 'prompts.json')))
  const truthPath = path.resolve(argValue('--truth', path.join(dataDir, 'ground_truth.json')))
  const prompts = JSON.parse(fs.readFileSync(promptsPath, 'utf8'))
  const truth = JSON.parse(fs.readFileSync(truthPath, 'utf8'))

  const truthById = new Map(truth.map((t) => [t.prompt_id, t]))
  const errors = []
  const seenIds = new Set()

  for (const p of prompts) {
    if (!p.prompt_id || seenIds.has(p.prompt_id))
      errors.push(`Duplicate/missing prompt_id: ${p.prompt_id}`)
    seenIds.add(p.prompt_id)
    if (!p.category || !p.idea || !Array.isArray(p.terms) || p.terms.length === 0) {
      errors.push(`${p.prompt_id}: requires category, idea, and non-empty terms[]`)
    }
    const t = truthById.get(p.prompt_id)
    if (!t) {
      errors.push(`${p.prompt_id}: missing matching entry in ground_truth.json`)
      continue
    }
    if (!VALID_CONFIDENCE.has(t.cause_confidence)) {
      errors.push(`${p.prompt_id}: invalid cause_confidence "${t.cause_confidence}"`)
    }

    const haystack = `${p.idea} ${(p.terms || []).join(' ')}`
    // Company name check (word boundary, skip tiny generic <=2-char names)
    if (t.name && t.name.trim().length >= 3) {
      const re = new RegExp(`\\b${escapeRe(t.name.trim())}\\b`, 'i')
      if (re.test(haystack)) errors.push(`${p.prompt_id}: LEAK company name "${t.name}"`)
    }
    // Website domain check
    const host = domainOf(t.website)
    if (host && haystack.toLowerCase().includes(host)) {
      errors.push(`${p.prompt_id}: LEAK domain "${host}"`)
    }
    // Batch checks (e.g. "Winter 2018", "W18", "YC W18")
    if (t.batch && new RegExp(`\\b${escapeRe(t.batch)}\\b`, 'i').test(haystack)) {
      errors.push(`${p.prompt_id}: LEAK batch "${t.batch}"`)
    }
    const sb = shortBatch(t.batch)
    if (sb && new RegExp(`\\b${escapeRe(sb)}\\b`).test(haystack)) {
      errors.push(`${p.prompt_id}: LEAK short batch "${sb}"`)
    }
    // Exact funding figure leak (e.g. "$7.1M" or "$944M")
    if (t.funding && haystack.toLowerCase().includes(String(t.funding).toLowerCase())) {
      errors.push(`${p.prompt_id}: LEAK funding "${t.funding}"`)
    }
    // Optional founder surnames check
    for (const founder of t.founders || []) {
      const parts = String(founder).trim().split(/\s+/)
      const surname = parts[parts.length - 1]
      if (
        surname &&
        surname.length >= 4 &&
        new RegExp(`\\b${escapeRe(surname)}\\b`, 'i').test(haystack)
      ) {
        errors.push(`${p.prompt_id}: LEAK founder surname "${surname}"`)
      }
    }
    // YC mention check
    if (/\b(y combinator|ycgraveyard|\byc\b)\b/i.test(haystack)) {
      errors.push(`${p.prompt_id}: LEAK YC reference in blind prompt`)
    }
  }

  for (const t of truth) {
    if (!seenIds.has(t.prompt_id))
      errors.push(`ground_truth.json has orphan prompt_id: ${t.prompt_id}`)
  }

  if (errors.length) {
    console.error(`VALIDATION FAILED (${errors.length} issue(s)):`)
    for (const e of errors) console.error('  -', e)
    process.exit(1)
  }
  const counts = truth.reduce((acc, t) => {
    acc[t.cause_confidence] = (acc[t.cause_confidence] || 0) + 1
    return acc
  }, {})
  console.log(
    `VALIDATION PASSED: ${prompts.length} prompts, 0 leaks. Tiers: ${JSON.stringify(counts)}`,
  )
}

if (process.argv.includes('--validate')) validateCorpus()
else sampleCorpus()
