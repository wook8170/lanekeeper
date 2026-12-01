#!/usr/bin/env node
// PreToolUse(Bash|Agent|Task) final verification guard, active only while the lock file of
// lanekeeper-final-verify exists. Bash: a heavy run (test suite, build, install, e2e, browser,
// test stack start or stop) from a lane that is not allowed is blocked (project.final_verify.guard),
// and product-code changes after the freeze commit add a note with what to run again.
// Agent|Task: a brief that does not mention the lock gets a note with the line to add.
// The lock itself is the opt-in: the guard also runs in a repository without .lanekeeper/config.json
// (then project.final_verify takes its defaults). LANEKEEPER_ACTIVE=0 still turns it off.
// Read first: lib/final-verify.mjs. Not a safety hook: internal errors let the call through.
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
import { parse } from '../safety/shell.mjs'
import { deny, formatReasons } from '../safety/common.mjs'

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'eval'])
const SELF_RUN = /^lanekeeper-final-verify run\b/i

function compile(src) {
  try {
    return new RegExp(src, 'i')
  } catch {
    return null
  }
}

/** Heavy and browser slot rules plus the stack group and project.final_verify.stack_patterns. */
export function finalVerifyRules(config, s) {
  const stack = [...(patternGroups().stack || []), ...s.stackPatterns].map(compile).filter(Boolean)
  return [...rulesFor(config).map((r) => r.re), ...stack, SELF_RUN]
}

/** Simple commands of a command line that are heavy: [{ text, cwd, cwdKnown }]. */
export function heavyCommands(cmds, rules) {
  const out = []
  for (const c of cmds) {
    if (SHELLS.has(c.name)) continue
    const line = c.name === WRAPPER ? wrappedText(c) : commandText(c)
    if (rules.some((re) => re.test(line))) out.push({ text: line, cwd: c.cwd, cwdKnown: c.cwdKnown })
  }
  return out
}

/** Lane of the caller: the subagent's lane in lanes.json, else LANEKEEPER_LANE, else none. */
export function callerLane(input, sd, env) {
  if (input.agent_id && sd) {
    const lanes = readJson(path.join(sd, 'lanes.json'))?.lanes || []
    const hit = lanes.find((l) => l.agent_id === input.agent_id)
    if (hit) return hit.id
  }
  return env.LANEKEEPER_LANE || null
}

function context(input, env, overrides) {
  const cwd = input.cwd || process.cwd()
  const root = overrides.projectRoot || projectRoot(cwd, env)
  const resolved = overrides.resolved || resolveConfig({ projectDir: root, env })
  const file = FV.lockPath(root, env)
  const lock = FV.readLock(file)
  const s = FV.finalVerifySettings(resolved.config)
  return { cwd, root, resolved, file, lock, s, language: resolved.effective?.language || 'en' }
}

function judgeBash(input, env, c) {
  const lane = callerLane(input, stateDir(c.root), env)
  const cmds = parse(String(input.tool_input?.command || ''), { cwd: c.cwd, home: env.HOME || os.homedir() })
  const blocked = heavyCommands(cmds, finalVerifyRules(c.resolved.config, c.s)).find((h) => !FV.isAllowed(c.lock, { lane, cwd: h.cwd, cwdKnown: h.cwdKnown }))
  if (!blocked) return null
  const vars = { cmd: blocked.text.slice(0, 120), lane: lane || '-', owner: c.lock.owner_lane, label: c.lock.label || '-', allowed: [c.lock.owner_lane, ...c.lock.allow_lanes].join(', ') }
  return { level: c.s.guard === 'deny' ? 'deny' : 'warn', code: 'final_verify.heavy', vars }
}

/** A note once per new branch tip when product code changed after the freeze commit. */
function judgeDrift(c, overrides) {
  const drift = FV.freezeDrift(c.root, c.lock, c.s)
  if (!drift || c.lock.warned_tip === drift.tip) return null
  if (!overrides.dryRun) FV.writeLock(c.file, { ...c.lock, warned_tip: drift.tip })
  const t = translator(c.language)
  const files = drift.files ? drift.files.slice(0, 5).join(', ') : t('fv.history_rewritten')
  const rerun = drift.scope.commands.length ? drift.scope.commands.join(' ; ') : t('fv.rerun_unset', { packages: drift.scope.packages.join(', ') || '-' })
  return { level: 'warn', code: 'drift', vars: { freeze: c.lock.freeze.commit.slice(0, 9), tip: drift.tip.slice(0, 9), files, rerun } }
}

function judgeDispatch(input, env, c) {
  const brief = collectBrief(input.tool_input?.prompt, { cwd: c.cwd, projectRoot: c.root, home: env.HOME || os.homedir() })
  const lane = brief.marker?.attrs?.lane || null
  if (FV.briefMentions(brief.text) || (lane && FV.isAllowed(c.lock, { lane }))) return null
  const t = translator(c.language)
  return { level: 'warn', code: 'dispatch', vars: { line: FV.briefLine(c.lock, t) } }
}

export function evaluate(input, env = process.env, overrides = {}) {
  const tool = input.tool_name
  if (!['Bash', 'Agent', 'Task'].includes(tool)) return null
  const c = context(input, env, overrides)
  if (!c.lock || c.s.guard === 'off') return null
  const verdicts = tool === 'Bash' ? [judgeBash(input, env, c), judgeDrift(c, overrides)] : [judgeDispatch(input, env, c)]
  const found = verdicts.filter(Boolean)
  return found.length ? { verdicts: found, language: c.language } : null
}

export function handle(input, env = process.env, overrides = {}) {
  const r = evaluate(input, env, overrides)
  if (!r) return null
  const t = translator(r.language)
  const block = r.verdicts.find((v) => v.level === 'deny')
  const notes = r.verdicts.filter((v) => v !== block).map((v) => (v.code === 'final_verify.heavy' ? t('fv.heavy_warn', v.vars) : t(`fv.${v.code}`, v.vars)))
  if (block) {
    const reason = formatReasons(r.language, [deny(block.code, block.vars)])
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: [reason, ...notes].join('\n') } }
  }
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: `[lanekeeper] ${notes.join('\n')}` } }
}

/** On when the repository opted in, or when a final verification lock exists. */
export async function guardOn(input, env = process.env) {
  if (env.LANEKEEPER_ACTIVE === '0') return false
  if (await active(input, env)) return true
  return Boolean(FV.readLock(FV.lockPath(projectRoot(input.cwd || process.cwd(), env), env)))
}

if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  let raw = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => (raw += chunk))
  process.stdin.on('end', async () => {
    let out = null
    try {
      const input = JSON.parse(raw || '{}')
      if (await guardOn(input)) out = handle(input)
    } catch (e) {
      process.stderr.write(`[lanekeeper] ${String(e?.message || e)}\n`)
    }
    if (out) process.stdout.write(`${JSON.stringify(out)}\n`)
    process.exit(0)
  })
}
