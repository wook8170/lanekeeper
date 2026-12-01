#!/usr/bin/env node
// PreToolUse(Bash|Agent|Task|Write|Edit|MultiEdit|NotebookEdit) final verification guard, active only while
// the lock file of lanekeeper-final-verify exists. Bash: a heavy run (test suite, build, install, e2e, browser,
// test stack start or stop) from a lane that is not allowed is blocked (project.final_verify.guard); the
// commands that change the lock (run, done from a lane that is not allowed; freeze, refreeze, allow, end from
// anyone but the owner) and writes to the lock file are always blocked. Those two are judged by the session
// folder (input.cwd), not by a `cd` inside the command; a lock command is found by the program's base name
// (also as the script of node or npx) and the first word that is not an option. Product-code changes after the freeze
// commit add a note with what to run again. Agent|Task: a brief that does not mention the lock gets a note.
// A subagent is judged by its lane only (lanes.json or dispatch.json), never by its folder. A lock file that
// cannot be read still counts as a lock that allows nobody, and an internal error then blocks the call.
// The lock itself is the opt-in: the guard also runs in a repository without .lanekeeper/config.json
// (then project.final_verify takes its defaults). LANEKEEPER_ACTIVE=0 still turns it off.
// Read first: lib/final-verify.mjs.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveConfig, projectRoot, stateDir } from '../../../lib/config.mjs'
import { translator } from '../../../lib/i18n.mjs'
import { active, readJson } from '../../../lib/runtime.mjs'
import { rulesFor, commandText, wrappedText, patternGroups, WRAPPER } from '../../../lib/heavy.mjs'
import { collectBrief } from '../../../lib/brief.mjs'
import * as FV from '../../../lib/final-verify.mjs'
import { parse, resolvePath } from '../safety/shell.mjs'
import { READ_ONLY } from '../safety/paths.mjs'
import { deny, formatReasons } from '../safety/common.mjs'

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'eval'])
const EDIT_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit']
const TOOLS = ['Bash', 'Agent', 'Task', ...EDIT_TOOLS]
// A lock file that cannot be read names no owner and no allowed lane or folder.
const BROKEN = { owner_lane: '', allow_lanes: [], allow_paths: [], label: '', steps: {}, freeze: null }

function compile(src) {
  try {
    return new RegExp(src, 'i')
  } catch {
    return null
  }
}

/** Heavy and browser slot rules plus the stack group and project.final_verify.stack_patterns and heavy_patterns. */
export function finalVerifyRules(config, s) {
  const extra = [...(patternGroups().stack || []), ...s.stackPatterns, ...s.heavyPatterns].map(compile).filter(Boolean)
  return [...rulesFor(config).map((r) => r.re), ...extra]
}

/** Does a simple command write the lock file, its history or the drift note? */
function writesLock(c, file, home) {
  const names = (text) => Boolean(text) && (FV.namesLockFile(text, file) || FV.namesLockFile(resolvePath(c.cwd, text, home), file))
  if ((c.redirs || []).some((r) => />/.test(r.op) && names(r.target))) return true
  return Boolean(c.name) && !READ_ONLY.has(c.name) && (c.words || []).some((w) => FV.namesLockFile(w.text, file))
}

/** The words of a simple command with the program first; for lanekeeper-slot the command it wraps. */
function programWords(c, line) {
  if (c.name !== WRAPPER) return [{ text: c.name, dynamic: c.dynamicName }, ...c.args]
  return line.split(/\s+/).filter(Boolean).map((text) => ({ text, dynamic: text.includes('$') }))
}

/** The mode a lock command needs: run and done 'member', the rest 'owner'; a verb known only at run time 'owner'. */
function controlMode(verb) {
  if (verb === '?') return 'owner'
  return verb && Object.hasOwn(FV.CONTROL, verb) ? FV.CONTROL[verb] : null
}

/**
 * Simple commands of a command line the guard judges: [{ text, cwd, cwdKnown, mode, code, verb }].
 * mode 'member' needs an allowed lane or folder, 'owner' the owner. A command whose name is only
 * known at run time ($X) counts as heavy. Lock commands and lock file writes are judged at
 * sessionCwd when it is given (a `cd` in the command does not make anyone the owner).
 */
export function heavyCommands(cmds, rules, { file = null, home = '', sessionCwd = null } = {}) {
  const out = []
  for (const c of cmds) {
    if (SHELLS.has(c.name)) continue
    const line = c.name === WRAPPER ? wrappedText(c) : commandText(c)
    const at = { text: line, cwd: c.cwd, cwdKnown: c.cwdKnown }
    const lockAt = sessionCwd ? { text: line, cwd: sessionCwd, cwdKnown: true } : at
    const verb = FV.controlVerb(programWords(c, line))
    const mode = controlMode(verb)
    if (mode) out.push({ ...lockAt, mode, verb, code: 'final_verify.control' })
    else if (c.dynamicName || rules.some((re) => re.test(line))) out.push({ ...at, mode: 'member', code: 'final_verify.heavy' })
    if (file && writesLock(c, file, home)) out.push({ ...lockAt, mode: 'owner', code: 'final_verify.lock_write' })
  }
  return out
}

/**
 * Who calls: { lane, subagent }. A subagent's lane comes from lanes.json, else from the dispatch
 * that started it (dispatch.json); the session's LANEKEEPER_LANE is not its lane.
 */
export function callerOf(input, sd, env) {
  if (!input.agent_id) return { lane: env.LANEKEEPER_LANE || null, subagent: false }
  const lanes = (sd && readJson(path.join(sd, 'lanes.json'))?.lanes) || []
  const bound = lanes.find((l) => l.agent_id === input.agent_id)?.id
  const dispatched = sd ? readJson(path.join(sd, 'dispatch.json'))?.active?.[input.agent_id]?.lane : null
  return { lane: bound || dispatched || null, subagent: true }
}

/** May this caller run this command? A subagent without a lane never may; a broken lock is ended by the session only. */
function permitted(c, who, h) {
  if (c.broken) return h.code === 'final_verify.control' && h.verb === 'end' && !who.subagent
  if (who.subagent && !who.lane) return false
  const at = { lane: who.lane, cwd: h.cwd, cwdKnown: h.cwdKnown, cwdTop: who.lane ? null : FV.gitTop(h.cwd) }
  return h.mode === 'owner' ? FV.isOwner(c.lock, at) : FV.isAllowed(c.lock, at)
}

function verdict(c, who, h) {
  const code = c.broken && h.code === 'final_verify.heavy' ? 'final_verify.broken' : h.code
  const allowed = [c.lock.owner_lane, ...c.lock.allow_lanes].filter(Boolean).join(', ') || '-'
  const vars = { cmd: h.text.slice(0, 120), lane: who.lane || (who.subagent ? 'subagent' : '-'), owner: c.lock.owner_lane || '-', label: c.lock.label || '-', allowed, path: c.file }
  // warn mode softens heavy runs only; changing the lock is always blocked.
  return { level: code === 'final_verify.heavy' && c.s.guard !== 'deny' ? 'warn' : 'deny', code, vars }
}

function context(input, env, overrides) {
  const cwd = input.cwd || process.cwd()
  const root = overrides.projectRoot || projectRoot(cwd, env)
  const resolved = overrides.resolved || resolveConfig({ projectDir: root, env })
  const file = FV.lockPath(root, env)
  const { state, lock } = FV.readLockState(file)
  const s = FV.finalVerifySettings(resolved.config)
  return { cwd, root, resolved, file, state, broken: state === 'broken', lock: state === 'broken' ? BROKEN : lock, s, language: resolved.effective?.language || 'en' }
}

function judgeBash(input, env, c) {
  const who = callerOf(input, stateDir(c.root), env)
  const home = env.HOME || os.homedir()
  const cmds = parse(String(input.tool_input?.command || ''), { cwd: c.cwd, home })
  const found = heavyCommands(cmds, finalVerifyRules(c.resolved.config, c.s), { file: c.file, home, sessionCwd: c.cwd })
  const blocked = found.find((h) => !permitted(c, who, h))
  return blocked ? verdict(c, who, blocked) : null
}

function judgeEdit(input, env, c) {
  const target = input.tool_input?.file_path || input.tool_input?.notebook_path
  if (!target || !FV.namesLockFile(path.resolve(c.cwd, String(target)), c.file)) return null
  const who = callerOf(input, stateDir(c.root), env)
  const h = { text: `${input.tool_name} ${target}`, cwd: c.cwd, cwdKnown: true, mode: 'owner', code: 'final_verify.lock_write' }
  return permitted(c, who, h) ? null : verdict(c, who, h)
}

/** A note once per new branch tip when product code changed after the freeze commit (kept beside the lock). */
function judgeDrift(c, overrides) {
  if (c.broken) return null
  const drift = FV.freezeDrift(c.root, c.lock, c.s)
  if (!drift || FV.alreadyWarned(c.file, c.lock.freeze.commit, drift.tip)) return null
  if (!overrides.dryRun) FV.markWarned(c.file, c.lock.freeze.commit, drift.tip)
  const t = translator(c.language)
  const files = drift.files ? drift.files.slice(0, 5).join(', ') : t('fv.history_rewritten')
  const rerun = drift.scope.commands.length ? drift.scope.commands.join(' ; ') : t('fv.rerun_unset', { packages: drift.scope.packages.join(', ') || '-' })
  return { level: 'warn', code: 'drift', vars: { freeze: c.lock.freeze.commit.slice(0, 9), tip: drift.tip.slice(0, 9), files, rerun } }
}

function judgeDispatch(input, env, c) {
  const brief = collectBrief(input.tool_input?.prompt, { cwd: c.cwd, projectRoot: c.root, home: env.HOME || os.homedir() })
  const lane = brief.marker?.attrs?.lane || null
  if (FV.briefMentions(brief.text) || (lane && !c.broken && FV.isAllowed(c.lock, { lane }))) return null
  const t = translator(c.language)
  return { level: 'warn', code: 'dispatch', vars: { line: FV.briefLine(c.lock, t) } }
}

export function evaluate(input, env = process.env, overrides = {}) {
  const tool = input.tool_name
  if (!TOOLS.includes(tool)) return null
  const c = context(input, env, overrides)
  if (c.state === 'none' || c.s.guard === 'off') return null
  let verdicts
  if (tool === 'Bash') verdicts = [judgeBash(input, env, c), judgeDrift(c, overrides)]
  else if (EDIT_TOOLS.includes(tool)) verdicts = [judgeEdit(input, env, c)]
  else verdicts = [judgeDispatch(input, env, c)]
  const found = verdicts.filter(Boolean)
  return found.length ? { verdicts: found, language: c.language } : null
}

const denyOutput = (reason, notes = []) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: [reason, ...notes].join('\n') } })

export function handle(input, env = process.env, overrides = {}) {
  const r = evaluate(input, env, overrides)
  if (!r) return null
  const t = translator(r.language)
  const block = r.verdicts.find((v) => v.level === 'deny')
  const notes = r.verdicts.filter((v) => v !== block).map((v) => (v.code === 'final_verify.heavy' ? t('fv.heavy_warn', v.vars) : t(`fv.${v.code}`, v.vars)))
  if (block) return denyOutput(formatReasons(r.language, [deny(block.code, block.vars)]), notes)
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: `[lanekeeper] ${notes.join('\n')}` } }
}

const lockFileOf = (input, env) => FV.lockPath(projectRoot(input.cwd || process.cwd(), env), env)

/** On when the repository opted in, or when a lock file exists (also one that cannot be read). */
export async function guardOn(input, env = process.env) {
  if (env.LANEKEEPER_ACTIVE === '0') return false
  if (await active(input, env)) return true
  const file = lockFileOf(input, env)
  return Boolean(file && fs.existsSync(file))
}

/**
 * The guard failed while a lock file exists: block the call instead of letting it through, except
 * Agent|Task and lanekeeper-final-verify itself (it checks the caller on its own).
 */
export function failClosed(input, env = process.env) {
  if (!['Bash', ...EDIT_TOOLS].includes(input?.tool_name)) return null
  const file = lockFileOf(input, env)
  if (!file || !fs.existsSync(file)) return null
  const command = String(input.tool_input?.command || '').trim()
  if (input.tool_name === 'Bash' && /^lanekeeper-final-verify\b/.test(command)) return null
  const vars = { cmd: (command || input.tool_name).slice(0, 120), path: file }
  return denyOutput(formatReasons('en', [deny('final_verify.broken', vars)]))
}

if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  let raw = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => (raw += chunk))
  process.stdin.on('end', async () => {
    let out = null
    let input = {}
    try {
      input = JSON.parse(raw || '{}')
      if (await guardOn(input)) out = handle(input)
    } catch (e) {
      process.stderr.write(`[lanekeeper] ${String(e?.message || e)}\n`)
      try {
        out = failClosed(input)
      } catch (e2) {
        process.stderr.write(`[lanekeeper] ${String(e2?.message || e2)}\n`)
      }
    }
    if (out) process.stdout.write(`${JSON.stringify(out)}\n`)
    process.exit(0)
  })
}
