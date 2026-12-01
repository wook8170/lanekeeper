// Ship final verification (project.final_verify): the lock file, the six steps in order, the
// product-code change check after the freeze commit, and which lanes may run heavy commands.
// Used by bin/lanekeeper-final-verify, hooks/scripts/final-verify/guard.mjs and lanekeeper-style.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { getPath, stateDir } from './config.mjs'
import { writeJsonAtomic } from './runtime.mjs'

export const LOCK_ENV = 'LANEKEEPER_FINAL_VERIFY_LOCK'
export const LOCK_NAME = 'final-verify.json'
export const HISTORY_NAME = 'final-verify-history.jsonl'

// Step 3 (repair) and step 4 (freeze) have no command: they are marked by hand.
export const STEPS = [
  { n: 1, id: 'precheck', command: 'precheck' },
  { n: 2, id: 'e2e', command: 'e2e' },
  { n: 3, id: 'repair', command: null },
  { n: 4, id: 'freeze', command: null },
  { n: 5, id: 'verify', command: 'verify' },
  { n: 6, id: 'docs', command: 'docs' },
]
const FREEZE_STEP = 4
const AFTER_FREEZE = [5, 6]

const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : [])
const text = (v) => (typeof v === 'string' ? v.trim() : '')

/** project.final_verify with defaults filled in. */
export function finalVerifySettings(config) {
  const f = getPath(config, 'project.final_verify') || {}
  const steps = f.steps || {}
  return {
    guard: ['deny', 'warn', 'off'].includes(f.guard) ? f.guard : 'deny',
    productPaths: list(f.product_paths),
    serverPaths: list(f.server_paths),
    stackPatterns: list(f.stack_patterns),
    rerun: { unit: text(f.rerun?.unit), server: text(f.rerun?.server) },
    steps: { precheck: text(steps.precheck), e2e: text(steps.e2e), verify: text(steps.verify), docs: text(steps.docs) },
  }
}

/** Lock file: $LANEKEEPER_FINAL_VERIFY_LOCK, else <git common dir>/lanekeeper/final-verify.json. */
export function lockPath(root, env = process.env) {
  if (env[LOCK_ENV]) return path.resolve(env[LOCK_ENV])
  const sd = root ? stateDir(root) : null
  return sd ? path.join(sd, LOCK_NAME) : null
}

export function readLock(file) {
  if (!file) return null
  try {
    const lock = JSON.parse(fs.readFileSync(file, 'utf8'))
    return lock && lock.version === 1 && lock.steps ? lock : null
  } catch {
    return null
  }
}

export const writeLock = (file, lock) => writeJsonAtomic(file, lock)

export function newLock({ label = '', ownerLane = 'main', branch = '', allowLanes = [], allowPaths = [], now = new Date() }) {
  return {
    version: 1,
    label,
    owner_lane: ownerLane,
    branch,
    started: now.toISOString(),
    allow_lanes: [...new Set(allowLanes)],
    allow_paths: [...new Set(allowPaths)],
    freeze: null,
    steps: {},
    refreezes: [],
    warned_tip: null,
  }
}

export const stepOf = (n) => STEPS.find((s) => s.n === Number(n)) || null
export const isDone = (lock, n) => Boolean(lock?.steps?.[String(n)]?.done_at)

/** The first step not marked done, or null when all six are done. */
export function nextStep(lock) {
  return STEPS.find((s) => !isDone(lock, s.n)) || null
}

/** Why step n cannot be marked now: 'unknown' · 'done' · 'order' (with the missing step), or null. */
export function blockedStep(lock, n) {
  const step = stepOf(n)
  if (!step) return { code: 'unknown' }
  if (isDone(lock, step.n)) return { code: 'done' }
  const missing = STEPS.find((s) => s.n < step.n && !isDone(lock, s.n))
  return missing ? { code: 'order', missing: missing.n } : null
}

export function markDone(lock, n, { commit = null, note = '', now = new Date() } = {}) {
  lock.steps[String(n)] = { done_at: now.toISOString(), commit, note }
  if (Number(n) === FREEZE_STEP) lock.freeze = { commit, at: now.toISOString() }
  return lock
}

/** Move the freeze to a new commit after a product-code change; steps 5 and 6 must run again. */
export function refreeze(lock, commit, { reason = '', now = new Date() } = {}) {
  if (lock.freeze) lock.refreezes.push({ from: lock.freeze.commit, to: commit, at: now.toISOString(), reason })
  for (const n of AFTER_FREEZE) delete lock.steps[String(n)]
  markDone(lock, FREEZE_STEP, { commit, note: reason, now })
  lock.warned_tip = null
  return lock
}

// ---- allowed lanes -----------------------------------------------------------

function real(p) {
  try {
    return fs.realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}

const within = (child, parent) => {
  const rel = path.relative(real(parent), real(child))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * May this command run heavy work while the lock is held?
 * A known lane (subagent bound in lanes.json, or LANEKEEPER_LANE) is judged by its id only.
 * Without a lane the command's working folder must be inside an allowed path.
 */
export function isAllowed(lock, { lane = null, cwd = null, cwdKnown = true } = {}) {
  if (lane) return lane === lock.owner_lane || (lock.allow_lanes || []).includes(lane)
  if (!cwd || !cwdKnown) return false
  return (lock.allow_paths || []).some((p) => within(cwd, p))
}

// ---- product-code changes after the freeze ----------------------------------

function git(root, args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

export const branchTip = (root, branch) => (branch ? git(root, ['rev-parse', '-q', '--verify', `refs/heads/${branch}`]) : null)
export const headCommit = (root) => git(root, ['rev-parse', '-q', '--verify', 'HEAD'])
export const currentBranch = (root) => git(root, ['symbolic-ref', '-q', '--short', 'HEAD']) || ''
export const treeClean = (root) => git(root, ['status', '--porcelain', '--untracked-files=no']) === ''

const underAny = (file, prefixes) => prefixes.some((p) => file === p.replace(/\/+$/, '') || file.startsWith(p.endsWith('/') ? p : `${p}/`))

/** Files changed from `from` to `to` that count as product code (every file when no path is set). */
export function productChanges(root, from, to, productPaths) {
  if (!from || !to || from === to) return []
  const out = git(root, ['diff', '--name-only', from, to])
  if (out === null) return null
  const files = out.split('\n').filter(Boolean)
  return productPaths.length ? files.filter((f) => underAny(f, productPaths)) : files
}

/** The package folder of a file: the product path plus its next folder (apps/server/src/a.ts -> apps/server). */
export function packageOf(file, productPaths) {
  const p = productPaths.find((x) => underAny(file, [x]))
  if (!p) return file.split('/')[0]
  const prefix = p.replace(/\/+$/, '')
  const rest = file.slice(prefix.length + 1).split('/')
  return rest.length > 1 ? `${prefix}/${rest[0]}` : prefix
}

/** What to run again for the changed files: packages, whether server code changed, and the commands. */
export function rerunScope(files, s) {
  const packages = [...new Set(files.map((f) => packageOf(f, s.productPaths)))].sort()
  const server = s.serverPaths.length ? files.some((f) => underAny(f, s.serverPaths)) : false
  const commands = []
  if (s.rerun.unit) for (const pkg of packages) commands.push(s.rerun.unit.replace(/\{package\}/g, pkg))
  if (server && s.rerun.server) commands.push(s.rerun.server)
  return { packages, server, commands }
}

/**
 * Product-code drift of the frozen branch: { tip, files, scope } when the branch tip has
 * product changes after the freeze commit, else null. files is null when the freeze commit
 * is no longer an ancestor of the tip (history rewritten).
 */
export function freezeDrift(root, lock, s) {
  if (!lock?.freeze?.commit) return null
  const tip = branchTip(root, lock.branch) || headCommit(root)
  if (!tip || tip === lock.freeze.commit) return null
  const files = productChanges(root, lock.freeze.commit, tip, s.productPaths)
  if (files && !files.length) return null
  return { tip, files, scope: rerunScope(files || [], s) }
}

export function appendHistory(lockFile, entry) {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true })
  fs.appendFileSync(path.join(path.dirname(lockFile), HISTORY_NAME), `${JSON.stringify(entry)}\n`)
}

/** Text for {{final_verify}} in a brief while the lock is held, or '' (the line is dropped). */
export function briefLine(lock, t) {
  if (!lock) return ''
  return t('fv.brief', {
    label: lock.label || '-',
    owner: lock.owner_lane,
    freeze: lock.freeze?.commit ? lock.freeze.commit.slice(0, 9) : t('fv.no_freeze'),
  })
}

/** Has a brief already been told about the lock? */
export const briefMentions = (text) => /\blanekeeper-final-verify\b/.test(String(text || ''))
