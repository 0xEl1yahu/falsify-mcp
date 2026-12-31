#!/usr/bin/env node
/**
 * Cross-harness Codex CLI slice runner (keeps ~/.codex/auth.json while ignoring
 * user config/rules/memories via codex-cli flags, isolated temp working dir,
 * resumable per-job checkpointing, and live concurrency).
 *
 * Usage:
 *   node experiments/scripts/run-codex-slice.mjs \
 *     --queue experiments/runs/queue.json \
 *     --prompts F03,F08,F12,F15,F18,C03 \
 *     --arms A,B,C \
 *     [--concurrency 3] \
 *     [--out experiments/results/codex.json] \
 *     [--codex-bin /path/to/codex] \
 *     [--dry-run]
 */
import cp from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const argValue = (flag, fallback) => {
  const i = process.argv.indexOf(flag)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

function findCodexBin(explicit) {
  if (explicit) return explicit
  const candidates = [
    'codex',
    path.join(os.homedir(), '.local/bin/codex'),
    '/opt/homebrew/bin/codex',
    '/usr/local/bin/codex',
  ]
  for (const c of candidates) {
    try {
      cp.execFileSync(c, ['--version'], { stdio: 'ignore' })
      return c
    } catch {
      /* binary not found on this candidate path */
    }
  }
  return null
}

function extractJson(text) {
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
  try {
    return JSON.parse(trimmed)
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1))
    throw new Error('Could not extract JSON from Codex output')
  }
}

function isQuotaError(msg) {
  return /\b(429|resource_exhausted|rate[ _-]?limit|quota)\b/i.test(msg)
}

function runJob(codexBin, job, workDir) {
  return new Promise((resolve, reject) => {
    const msgFile = path.join(workDir, `${job.job_id}.last.txt`)
    const args = [
      'exec',
      '--ignore-user-config',
      '--ignore-rules',
      '--no-read-memories',
      '--no-subagents',
      '--ephemeral',
      '--web-search',
      'live',
      '-s',
      'read-only',
      '-C',
      workDir,
      '--skip-git-repo-check',
      '--color',
      'never',
      '-o',
      msgFile,
      job.prompt,
    ]
    const t0 = Date.now()
    const child = cp.spawn(codexBin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGTERM')
      reject(new Error(`Timeout (240s) on ${job.job_id}`))
    }, 240_000)

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const elapsedSec = Math.round((Date.now() - t0) / 1000)
      if (code !== 0) {
        const detail = (stderr || stdout).trim().slice(-600)
        return reject(new Error(`codex exited ${code} on ${job.job_id}: ${detail}`))
      }
      try {
        const rawText = fs.existsSync(msgFile) ? fs.readFileSync(msgFile, 'utf8') : stdout
        const parsed = extractJson(rawText)
        resolve({
          ...parsed,
          job_id: job.job_id,
          prompt_id: job.prompt_id,
          arm: job.arm,
          harness: 'codex',
          elapsedSec,
        })
      } catch (err) {
        reject(new Error(`Parse error on ${job.job_id}: ${err.message}`))
      }
    })
  })
}

const queuePath = path.resolve(argValue('--queue', path.join(root, 'runs', 'queue.json')))
const outPath = path.resolve(argValue('--out', path.join(root, 'results', 'codex.json')))
const promptFilter = argValue('--prompts', '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
const arms = argValue('--arms', 'A,B,C')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
const concurrency = Math.max(1, Number(argValue('--concurrency', '3')) || 3)
const dryRun = process.argv.includes('--dry-run')

const queue = JSON.parse(fs.readFileSync(queuePath, 'utf8'))
const selected = queue.jobs.filter(
  (j) => arms.includes(j.arm) && (!promptFilter.length || promptFilter.includes(j.prompt_id)),
)

if (dryRun) {
  console.log(
    `DRY RUN: selected ${selected.length} job(s) (concurrency=${concurrency}): ${selected.map((j) => j.job_id).join(', ')}`,
  )
  const bin = findCodexBin(argValue('--codex-bin', null))
  console.log(
    `codex binary detected: ${bin ?? 'NOT FOUND (install Codex CLI or pass --codex-bin)'}`,
  )
  process.exit(0)
}

const codexBin = findCodexBin(argValue('--codex-bin', null))
if (!codexBin) {
  console.error('Codex CLI not found. Install it or pass --codex-bin /path/to/codex.')
  process.exit(1)
}

fs.mkdirSync(path.dirname(outPath), { recursive: true })
const existing = fs.existsSync(outPath) ? JSON.parse(fs.readFileSync(outPath, 'utf8')) : []
const doneIds = new Set(existing.map((r) => r.job_id).filter(Boolean))
const pending = selected.filter((j) => !doneIds.has(j.job_id))
const results = [...existing]

console.log(
  `Codex slice: ${selected.length} selected, ${doneIds.size} already saved, ${pending.length} pending (concurrency=${concurrency}, bin=${codexBin})`,
)

const tmpWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'falsify-codex-slice-'))
let quotaHit = false
let failCount = 0

try {
  for (let i = 0; i < pending.length; i += concurrency) {
    if (quotaHit) break
    const batch = pending.slice(i, i + concurrency)
    console.log(
      `[batch ${Math.floor(i / concurrency) + 1}/${Math.ceil(pending.length / concurrency)}] starting: ${batch.map((j) => j.job_id).join(', ')}`,
    )
    const outcomes = await Promise.all(
      batch.map(async (job) => {
        try {
          const rec = await runJob(codexBin, job, tmpWorkDir)
          results.push(rec)
          fs.writeFileSync(outPath, JSON.stringify(results, null, 2) + '\n')
          console.log(
            `  OK  ${job.job_id} (${rec.elapsedSec}s, verdict=${rec.verdict}) [${results.length}/${selected.length}]`,
          )
          return { ok: true }
        } catch (err) {
          failCount++
          const msg = err instanceof Error ? err.message : String(err)
          console.error(`  ERR ${job.job_id}: ${msg}`)
          if (isQuotaError(msg)) {
            quotaHit = true
            console.error('  QUOTA/RATE-LIMIT detected; halting after current batch.')
          }
          return { ok: false, err: msg }
        }
      }),
    )
    void outcomes
  }
  console.log(
    `${quotaHit ? 'STOPPED_ON_QUOTA' : 'DONE'}: ${results.length}/${selected.length} saved to ${outPath} (errors=${failCount})`,
  )
  if (quotaHit || failCount > 0) process.exitCode = 1
} finally {
  fs.rmSync(tmpWorkDir, { recursive: true, force: true })
}
