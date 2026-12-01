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
// The drift note shown last ({ freeze, tip }); the hook writes it, never the lock itself.
export const WARNED_NAME = 'final-verify-warned.json'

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

// Without product_paths every file is product code except these docs and version files: anything
// under docs/, and at the top folder *.md, CHANGELOG and VERSION (src/changelog.ts stays product code).
const DOC_DIRS = ['docs/']
const isDocOrVersion = (file) => {
  if (DOC_DIRS.some((d) => file.startsWith(d))) return true
  return !file.includes('/') && (/\.md$/i.test(file) || /^CHANGELOG$/i.test(file) || file === 'VERSION')
}
// The project settings that decide the step commands: a change after the freeze counts as drift.
export const CONFIG_FILES = ['.lanekeeper/config.json']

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
    heavyPatterns: list(f.heavy_patterns),
    timeoutMinutes: Number.isInteger(f.run_timeout_minutes) && f.run_timeout_minutes > 0 ? f.run_timeout_minutes : 0,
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

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

/** Every field the CLI and the hook read is there and has its type. */
export function validLock(lock) {
  return (
    isObject(lock) &&
    lock.version === 1 &&
    typeof lock.owner_lane === 'string' &&
    isObject(lock.steps) &&
    Array.isArray(lock.allow_lanes) &&
    Array.isArray(lock.allow_paths) &&
    Array.isArray(lock.refreezes) &&
    (lock.freeze === null || (isObject(lock.freeze) && typeof lock.freeze.commit === 'string'))
  )
}

/**
 * { state, lock }: 'none' when there is no lock file, 'ok' with the lock, 'broken' when the file
 * exists but cannot be read or misses fields. A broken file still counts as a lock (nobody is allowed).
 */
export function readLockState(file) {
  if (!file || !fs.existsSync(file)) return { state: 'none', lock: null }
  try {
    const lock = JSON.parse(fs.readFileSync(file, 'utf8'))
    return validLock(lock) ? { state: 'ok', lock } : { state: 'broken', lock: null }
  } catch {
    return { state: 'broken', lock: null }
  }
}

/** The lock when it is readable, else null (also for a broken file: use readLockState to tell). */
export const readLock = (file) => readLockState(file).lock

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

// A folder is allowed when it is inside an allowed path and is not in another worktree nested in it
// (cwdTop is the git top folder of cwd, when known).
function inAllowedPath(lock, { cwd, cwdKnown = true, cwdTop = null }) {
  if (!cwd || !cwdKnown) return false
  return (lock.allow_paths || []).some((p) => within(cwd, p) && !(cwdTop && within(cwdTop, p) && real(cwdTop) !== real(p)))
}

/**
 * May this command run heavy work or record a step while the lock is held?
 * A known lane (subagent bound to a lane, or LANEKEEPER_LANE) is judged by its id only.
 * Without a lane the command's working folder must be inside an allowed path.
 */
export function isAllowed(lock, { lane = null, cwd = null, cwdKnown = true, cwdTop = null } = {}) {
  if (lane) return lane === lock.owner_lane || (lock.allow_lanes || []).includes(lane)
  return inAllowedPath(lock, { cwd, cwdKnown, cwdTop })
}

/** May this command change the lock itself (freeze, refreeze, allow, end)? The owner lane, or no lane in an allowed folder. */
export function isOwner(lock, { lane = null, cwd = null, cwdKnown = true, cwdTop = null } = {}) {
  if (lane) return lane === lock.owner_lane
  return inAllowedPath(lock, { cwd, cwdKnown, cwdTop })
}

/** Commands of lanekeeper-final-verify that change the lock: who may run each. */
export const CONTROL = { run: 'member', done: 'member', freeze: 'owner', refreeze: 'owner', allow: 'owner', end: 'owner' }

// ---- who calls the CLI -------------------------------------------------------

const FV_BIN = 'lanekeeper-final-verify'
// Programs that start a script given as a later word (node <path>/lanekeeper-final-verify, npx lanekeeper-final-verify).
const RUNNERS = new Set(['node', 'npx', 'pnpx', 'bunx', 'bun'])
// CLI options that take no value (bin/lanekeeper-final-verify parseOptions booleans).
const FLAG_OPTIONS = ['json', 'force']
const programOf = (word) => path.posix.basename(String(word?.text || ''))

/** The first word that is not an option or an option value, read the way lib/cli.mjs parseOptions reads it. */
function firstPositional(argv) {
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i].text)
    if (a === '--') return null
    if (!a.startsWith('--')) return argv[i]
    const takesValue = !a.includes('=') && !FLAG_OPTIONS.includes(a.slice(2))
    if (takesValue && argv[i + 1] && !String(argv[i + 1].text).startsWith('--')) i++
  }
  return null
}

/**
 * The verb of a lanekeeper-final-verify call, given its words with the program first ({ text, dynamic }):
 * the program by its base name, also as the script of node or npx, and the verb as the first word that
 * is not an option. '?' when the verb is only known at run time, null when this is not such a call.
 */
export function controlVerb(words) {
  let rest = words || []
  if (RUNNERS.has(programOf(rest[0]))) rest = rest.slice(Math.max(rest.findIndex((w) => programOf(w) === FV_BIN), 0))
  if (programOf(rest[0]) !== FV_BIN) return null
  const verb = firstPositional(rest.slice(1))
  if (!verb) return null
  return verb.dynamic ? '?' : String(verb.text).toLowerCase()
}

/** Is this process started by a subagent's shell? Claude Code marks it with AI_AGENT=claude-code_<version>_agent. */
export const isSubagentEnv = (env = process.env) => /^claude-code[_/].+[_/]agent$/.test(String(env.AI_AGENT || ''))

/** Does a word name the lock, its history or the drift note? */
export function namesLockFile(word, file) {
  const text = String(word || '')
  const names = [LOCK_NAME, HISTORY_NAME, WARNED_NAME, file ? path.basename(file) : null].filter(Boolean)
  return names.some((n) => text.includes(n)) || (file ? text.includes(file) : false)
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
export const gitTop = (cwd) => (cwd && fs.existsSync(cwd) ? git(cwd, ['rev-parse', '--show-toplevel']) : null)
/** The full id of a commit named by ref, or null when ref names no commit. */
export const commitOf = (root, ref) => (typeof ref === 'string' && ref && !ref.startsWith('-') ? git(root, ['rev-parse', '-q', '--verify', `${ref}^{commit}`]) : null)

const underAny = (file, prefixes) => prefixes.some((p) => file === p.replace(/\/+$/, '') || file.startsWith(p.endsWith('/') ? p : `${p}/`))

/**
 * Does a changed file count as product code? The project settings always do. With product_paths
 * only those paths do; without them every file does except docs and version files.
 */
export function isProductFile(file, s) {
  if (CONFIG_FILES.includes(file)) return true
  return s.productPaths.length ? underAny(file, s.productPaths) : !isDocOrVersion(file)
}

/** Files changed from `from` to `to` that count as product code; a rename shows both paths. */
export function productChanges(root, from, to, s) {
  if (!from || !to || from === to) return []
  const out = git(root, ['diff', '--name-only', '--no-renames', from, to])
  if (out === null) return null
  return out.split('\n').filter(Boolean).filter((f) => isProductFile(f, s))
}

/**
 * Tracked files with uncommitted changes (staged or not) that count as product code, or null when git
 * fails. Result files and indexes that a verification command rewrites are not product code.
 */
export function dirtyProductFiles(root, s) {
  const out = git(root, ['diff', '--name-only', '--no-renames', 'HEAD'])
  if (out === null) return null
  return out.split('\n').filter(Boolean).filter((f) => isProductFile(f, s))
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
  const packages = [...new Set(files.filter((f) => !CONFIG_FILES.includes(f)).map((f) => packageOf(f, s.productPaths)))].sort()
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
  // Without a branch only an allowed worktree's HEAD tells: another worktree has its own HEAD.
  const tip = branchTip(root, lock.branch) || (lock.branch || inAllowedPath(lock, { cwd: root }) ? headCommit(root) : null)
  if (!tip || tip === lock.freeze.commit) return null
  const files = productChanges(root, lock.freeze.commit, tip, s)
  if (files && !files.length) return null
  return { tip, files, scope: rerunScope(files || [], s) }
}

export const warnedPath = (lockFile) => path.join(path.dirname(lockFile), WARNED_NAME)

/** Was this drift (same freeze commit, same tip) already noted? */
export function alreadyWarned(lockFile, freeze, tip) {
  try {
    const w = JSON.parse(fs.readFileSync(warnedPath(lockFile), 'utf8'))
    return w?.freeze === freeze && w?.tip === tip
  } catch {
    return false
  }
}

export const markWarned = (lockFile, freeze, tip) => writeJsonAtomic(warnedPath(lockFile), { freeze, tip })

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
