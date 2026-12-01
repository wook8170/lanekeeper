// Ship final verification: the lock, the six steps in order, the freeze commit check, the guard
// hook (heavy runs from other lanes, product-code drift, briefs) and the {{final_verify}} line.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { makeEnv, git, bin, runScript } from './l3-fixture.mjs'
import * as FV from '../lib/final-verify.mjs'
import * as guardModule from '../hooks/scripts/final-verify/guard.mjs'

const { evaluate } = guardModule

const PROJECT = {
  final_verify: {
    product_paths: ['apps/', 'packages/'],
    server_paths: ['apps/server/'],
    stack_patterns: ['\\be2e/harness/cli\\.ts (start|stop)\\b'],
    rerun: { unit: 'pnpm --filter ./{package} test', server: 'pnpm test:pg' },
    steps: { precheck: 'true', e2e: 'true', verify: 'true', docs: 'true' },
  },
}

function setup(project = PROJECT) {
  const fx = makeEnv()
  fs.mkdirSync(path.join(fx.repo, '.lanekeeper'))
  fs.writeFileSync(path.join(fx.repo, '.lanekeeper', 'config.json'), JSON.stringify(project))
  fs.mkdirSync(path.join(fx.repo, 'apps', 'server', 'src'), { recursive: true })
  fs.writeFileSync(path.join(fx.repo, 'apps', 'server', 'src', 'a.ts'), 'export const a = 1\n')
  git(fx.repo, 'add', '.')
  git(fx.repo, 'commit', '-q', '-m', 'app')
  const other = path.join(fx.base, 'other')
  fs.mkdirSync(other)
  const fv = (...args) => bin('lanekeeper-final-verify', args, fx.env, fx.repo)
  const lockFile = () => FV.lockPath(fx.repo, fx.env)
  const bash = (command, extra = {}) => evaluate({ tool_name: 'Bash', tool_input: { command }, cwd: fx.repo, ...extra }, fx.env, { projectRoot: fx.repo })
  const commit = (file, body) => {
    fs.mkdirSync(path.dirname(path.join(fx.repo, file)), { recursive: true })
    fs.writeFileSync(path.join(fx.repo, file), body)
    git(fx.repo, 'add', '.')
    git(fx.repo, 'commit', '-q', '-m', file)
  }
  return { ...fx, other, fv, lockFile, bash, commit }
}

const lock = (extra = {}) => ({ ...FV.newLock({ ownerLane: 'main', allowPaths: ['/w/verify'] }), ...extra })

test('steps go in order: a later step is refused until the earlier ones are done', () => {
  const l = lock()
  assert.deepEqual(FV.blockedStep(l, 2), { code: 'order', missing: 1 })
  assert.equal(FV.blockedStep(l, 1), null)
  FV.markDone(l, 1)
  assert.equal(FV.blockedStep(l, 1).code, 'done')
  assert.equal(FV.blockedStep(l, 7).code, 'unknown')
  assert.equal(FV.nextStep(l).n, 2)
})

test('freeze records the commit; refreeze moves it and resets steps 5 and 6', () => {
  const l = lock()
  for (const n of [1, 2, 3]) FV.markDone(l, n)
  FV.markDone(l, 4, { commit: 'aaa' })
  FV.markDone(l, 5)
  FV.markDone(l, 6)
  assert.equal(l.freeze.commit, 'aaa')
  FV.refreeze(l, 'bbb', { reason: 'fix' })
  assert.equal(l.freeze.commit, 'bbb')
  assert.equal(FV.isDone(l, 5), false)
  assert.equal(FV.isDone(l, 6), false)
  assert.equal(FV.isDone(l, 4), true)
  assert.deepEqual(l.refreezes.map((r) => [r.from, r.to]), [['aaa', 'bbb']])
})

test('isAllowed: a known lane by id only, otherwise the working folder', () => {
  const l = lock({ allow_lanes: ['verify-2'] })
  assert.equal(FV.isAllowed(l, { lane: 'main' }), true)
  assert.equal(FV.isAllowed(l, { lane: 'verify-2' }), true)
  assert.equal(FV.isAllowed(l, { lane: 'next-skin', cwd: '/w/verify' }), false)
  assert.equal(FV.isAllowed(l, { cwd: '/w/verify/apps' }), true)
  assert.equal(FV.isAllowed(l, { cwd: '/w/verify-other' }), false)
  assert.equal(FV.isAllowed(l, { cwd: '/w/verify', cwdKnown: false }), false)
})

test('rerunScope: changed packages, server tests when server code changed', () => {
  const s = FV.finalVerifySettings({ project: PROJECT })
  const r = FV.rerunScope(['apps/server/src/a.ts', 'packages/types/src/i.ts', 'apps/web/x.tsx'], s)
  assert.deepEqual(r.packages, ['apps/server', 'apps/web', 'packages/types'])
  assert.equal(r.server, true)
  assert.ok(r.commands.includes('pnpm --filter ./apps/server test'))
  assert.equal(r.commands.at(-1), 'pnpm test:pg')
  assert.equal(FV.rerunScope(['apps/web/x.tsx'], s).server, false)
})

test('guard: no lock, no verdict', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  assert.equal(fx.bash('pnpm -r test'), null)
})

test('guard: heavy runs and stack start or stop from another folder are blocked; the owner folder runs', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  assert.equal(fx.fv('start', '--label', '1.18').status, 0)
  const deny = (cmd) => fx.bash(`cd ${fx.other} && ${cmd}`)?.verdicts.find((v) => v.level === 'deny')
  for (const cmd of ['pnpm -r test', 'npx playwright test', 'npx tsx e2e/harness/cli.ts stop', 'docker compose -f e2e.yml down', 'lanekeeper-slot --kind heavy -- pnpm -r test']) {
    assert.ok(deny(cmd), cmd)
  }
  const fromOther = evaluate({ tool_name: 'Bash', tool_input: { command: 'lanekeeper-final-verify run 5' }, cwd: fx.other }, fx.env, { projectRoot: fx.repo })
  assert.equal(fromOther.verdicts[0].level, 'deny', 'lanekeeper-final-verify run 5 from a session in another folder')
  for (const cmd of ['git status', 'npx vitest run src/a.test.ts', 'rg foo']) assert.equal(deny(cmd), undefined, cmd)
  assert.equal(fx.bash('pnpm -r test'), null)
})

test('guard: a subagent lane that is not allowed is blocked even in the owner folder', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  fx.fv('start')
  const sd = path.dirname(fx.lockFile())
  fs.writeFileSync(path.join(sd, 'lanes.json'), JSON.stringify({ lanes: [{ id: 'next-skin', agent_id: 'ag1' }, { id: 'verify-2', agent_id: 'ag2' }] }))
  assert.equal(fx.bash('pnpm -r test', { agent_id: 'ag1' }).verdicts[0].level, 'deny')
  fx.fv('allow', 'verify-2')
  assert.equal(fx.bash('pnpm -r test', { agent_id: 'ag2' }), null)
})

test('guard: warn mode notes instead of blocking', (t) => {
  const fx = setup({ final_verify: { ...PROJECT.final_verify, guard: 'warn' } })
  t.after(fx.cleanup)
  fx.fv('start')
  const r = fx.bash(`cd ${fx.other} && pnpm -r test`)
  assert.equal(r.verdicts[0].level, 'warn')
})

test('guard: product code after the freeze commit gets one note with what to run again', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  fx.fv('start')
  for (const n of ['1', '2', '3']) assert.equal(fx.fv('done', n).status, 0)
  assert.equal(fx.fv('freeze').status, 0)
  fx.commit('docs/notes.md', 'x\n')
  assert.equal(fx.bash('git status'), null, 'docs only: no note')
  fx.commit('apps/server/src/b.ts', 'export const b = 2\n')
  const note = fx.bash('git status').verdicts.find((v) => v.code === 'drift')
  assert.match(note.vars.rerun, /pnpm --filter \.\/apps\/server test ; pnpm test:pg/)
  assert.equal(fx.bash('git status'), null, 'same tip: no second note')
})

test('guard: a dispatch brief that does not mention the lock gets the line to add', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  fx.fv('start')
  const ask = (prompt) => evaluate({ tool_name: 'Agent', tool_input: { prompt }, cwd: fx.repo }, fx.env, { projectRoot: fx.repo })
  const r = ask('<!-- lanekeeper-brief v1 type=impl-spec lane=next-skin -->\nbuild the skin')
  assert.equal(r.verdicts[0].code, 'dispatch')
  assert.match(r.verdicts[0].vars.line, /lanekeeper-final-verify status/)
  assert.equal(ask('… see `lanekeeper-final-verify status` …'), null)
  assert.equal(ask('<!-- lanekeeper-brief v1 type=impl-spec lane=main -->'), null)
})

test('guard hook process: blocked call returns a deny decision', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  fx.fv('start')
  const r = runScript('hooks/scripts/final-verify/guard.mjs', { tool_name: 'Bash', tool_input: { command: `cd ${fx.other} && pnpm -r test` }, cwd: fx.repo }, fx.env)
  assert.equal(r.out.hookSpecificOutput.permissionDecision, 'deny')
  assert.match(r.out.hookSpecificOutput.permissionDecisionReason, /final verification/)
})

test('guard hook process: the lock is the opt-in in a repository without .lanekeeper/config.json', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  fs.rmSync(path.join(fx.repo, '.lanekeeper'), { recursive: true })
  const env = { ...fx.env, LANEKEEPER_ACTIVE: '' }
  const call = (e) => runScript('hooks/scripts/final-verify/guard.mjs', { tool_name: 'Bash', tool_input: { command: `cd ${fx.other} && pnpm -r test` }, cwd: fx.repo }, e)
  assert.equal(call(env).out, null, 'no lock: silent')
  assert.equal(bin('lanekeeper-final-verify', ['start'], env, fx.repo).status, 0)
  assert.equal(call(env).out.hookSpecificOutput.permissionDecision, 'deny')
  assert.equal(call({ ...env, LANEKEEPER_ACTIVE: '0' }).out, null, 'LANEKEEPER_ACTIVE=0 turns it off')
})

test('cli: order, freeze on a clean tree, drift refuses step 5, refreeze, end', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  assert.equal(fx.fv('start').status, 0)
  assert.notEqual(fx.fv('start').status, 0, 'one lock per repository')
  assert.match(fx.fv('done', '2').stderr, /Step 1/)
  assert.equal(fx.fv('run', '1').status, 0)
  assert.equal(fx.fv('done', '2').status, 0)
  assert.equal(fx.fv('done', '3').status, 0)
  fs.writeFileSync(path.join(fx.repo, 'apps', 'server', 'src', 'a.ts'), 'dirty\n')
  assert.match(fx.fv('freeze').stderr, /uncommitted/)
  git(fx.repo, 'checkout', '--', '.')
  assert.equal(fx.fv('freeze').status, 0)
  fx.commit('apps/server/src/c.ts', 'c\n')
  assert.match(fx.fv('run', '5').stderr, /refreeze/)
  assert.match(fx.fv('status').stdout, /run again: pnpm --filter/)
  assert.equal(fx.fv('refreeze', '--reason', 'late fix').status, 0)
  assert.equal(fx.fv('run', '5').status, 0)
  assert.notEqual(fx.fv('end').status, 0, 'step 6 not done')
  fx.commit('docs/CHANGELOG.md', 'v\n')
  assert.equal(fx.fv('done', '6').status, 0)
  assert.match(fx.fv('next').stdout, /All six steps/)
  assert.equal(fx.fv('end').status, 0)
  assert.equal(fs.existsSync(fx.lockFile()), false)
  const history = fs.readFileSync(path.join(path.dirname(fx.lockFile()), FV.HISTORY_NAME), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.deepEqual(history.map((h) => h.event), ['start', 'end'])
  assert.equal(history[1].refreezes.length, 1)
})

test('cli: a failing step command is not recorded; end --force needs a reason', (t) => {
  const fx = setup({ final_verify: { ...PROJECT.final_verify, steps: { precheck: 'exit 3' } } })
  t.after(fx.cleanup)
  fx.fv('start')
  assert.equal(fx.fv('run', '1').status, 1)
  assert.equal(FV.isDone(FV.readLock(fx.lockFile()), 1), false)
  assert.notEqual(fx.fv('end', '--force').status, 0)
  assert.equal(fx.fv('end', '--force', '--reason', 'cancelled').status, 0)
})

test('cli: run is refused from a folder that is not allowed', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  fx.fv('start')
  const r = bin('lanekeeper-final-verify', ['run', '1', '--project', fx.repo], fx.env, fx.other)
  assert.match(r.stderr, /allowed list/)
})

test('lanekeeper-style brief: the final_verify line appears only while the lock is held', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  const brief = () => bin('lanekeeper-style', ['brief', 'impl', '--lang', 'en'], fx.env, fx.repo).stdout
  assert.doesNotMatch(brief(), /final_verify|final verification/)
  fx.fv('start', '--label', '1.18')
  assert.match(brief(), /- A ship final verification \(1\.18\) is running/)
})

test('lockPath honours LANEKEEPER_FINAL_VERIFY_LOCK', () => {
  assert.equal(FV.lockPath('/nowhere', { [FV.LOCK_ENV]: '/tmp/x/lock.json' }), '/tmp/x/lock.json')
})

// ---- caller checks on the lock commands (owner or allowed folder) ----------

test('cli: allow, refreeze, done, freeze and end are refused from another folder or lane', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  fx.fv('start', '--allow-lane', 'verify-2')
  const from = (args, env = fx.env) => bin('lanekeeper-final-verify', [...args, '--project', fx.repo], env, fx.other)
  const intruder = { ...fx.env, LANEKEEPER_LANE: 'intruder' }
  for (const args of [['allow', 'intruder'], ['allow', fx.other], ['done', '1'], ['end', '--force', '--reason', 'x']]) {
    assert.notEqual(from(args).status, 0, args.join(' '))
    assert.notEqual(from(args, intruder).status, 0, `intruder ${args.join(' ')}`)
  }
  const r = from(['allow', 'intruder'], intruder)
  assert.match(r.stderr, /ask the owner session/)
  assert.doesNotMatch(r.stderr, /add it with|allow <lane>/)
  for (const n of ['1', '2', '3']) fx.fv('done', n)
  assert.notEqual(from(['freeze']).status, 0)
  fx.fv('freeze')
  assert.notEqual(from(['refreeze', '--reason', 'x'], intruder).status, 0)
  // an allowed lane records steps but does not change the lock
  const member = { ...fx.env, LANEKEEPER_LANE: 'verify-2' }
  assert.equal(from(['done', '5'], member).status, 0)
  assert.notEqual(from(['allow', 'other-lane'], member).status, 0)
  assert.notEqual(from(['end', '--force', '--reason', 'x'], member).status, 0)
  const lock = FV.readLock(fx.lockFile())
  assert.deepEqual([lock.allow_lanes, lock.refreezes.length], [['verify-2'], 0])
  assert.equal(fx.fv('end', '--force', '--reason', 'done').status, 0, 'the owner folder ends it')
})

test('guard: lock commands and writes to the lock file from another folder are blocked', (t) => {
  const fx = setup({ final_verify: { ...PROJECT.final_verify, guard: 'warn' } })
  t.after(fx.cleanup)
  fx.fv('start')
  const file = fx.lockFile()
  // The session folder decides lock commands and lock file writes (see the cd test below).
  const deny = (cmd, cwd = fx.other) => evaluate({ tool_name: 'Bash', tool_input: { command: cmd }, cwd }, fx.env, { projectRoot: fx.repo })?.verdicts.find((v) => v.level === 'deny')
  for (const sub of ['allow intruder', 'end --force --reason x', 'refreeze --reason x', 'done 5', 'freeze', 'run 1']) {
    assert.equal(deny(`lanekeeper-final-verify ${sub}`)?.code, 'final_verify.control', sub)
  }
  for (const cmd of [`rm ${file}`, `echo "{}" > ${file}`, `mv ${file} /tmp/x`, `node -e "require('fs').writeFileSync('${file}','{}')"`, `rm ${path.dirname(file)}/final-verify-warned.json`]) {
    assert.equal(deny(cmd)?.code, 'final_verify.lock_write', cmd)
  }
  assert.equal(deny(`cat ${file}`), undefined, 'reading is fine')
  assert.equal(deny('lanekeeper-final-verify status'), undefined)
  assert.equal(deny(`echo "{}" > ${file}`, fx.repo), undefined, 'the owner folder may')
  const edit = (cwd) => evaluate({ tool_name: 'Write', tool_input: { file_path: file, content: '{}' }, cwd }, fx.env, { projectRoot: fx.repo })
  assert.equal(edit(fx.other).verdicts[0].code, 'final_verify.lock_write')
  assert.equal(edit(fx.repo), null)
  assert.equal(evaluate({ tool_name: 'Edit', tool_input: { file_path: path.join(fx.repo, 'a.txt') }, cwd: fx.other }, fx.env, { projectRoot: fx.repo }), null)
})

test('messages: a blocked lane is told to ask the owner, not how to allow itself', () => {
  for (const lang of ['ko', 'en']) {
    const m = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'locales', `${lang}.json`), 'utf8'))
    for (const key of ['fv.err.not_allowed', 'fv.err.not_owner', 'safety.final_verify.heavy.fix', 'safety.final_verify.control.fix', 'safety.final_verify.lock_write.fix']) {
      assert.doesNotMatch(m[key], /final-verify allow/, `${lang} ${key}`)
      assert.match(m[key], /owner/, `${lang} ${key}`)
    }
  }
})

// ---- product code without product_paths -------------------------------------

test('cli: without product_paths start warns, and docs and version commits still let step 6 record', (t) => {
  const fx = setup({})
  t.after(fx.cleanup)
  const r = fx.fv('start')
  assert.equal(r.status, 0)
  assert.match(r.stderr, /product_paths is empty/)
  for (const n of ['1', '2', '3']) assert.equal(fx.fv('done', n).status, 0)
  assert.equal(fx.fv('freeze').status, 0)
  assert.equal(fx.fv('done', '5').status, 0)
  fx.commit('docs/CHANGELOG.md', 'v\n')
  fx.commit('VERSION', '1.19.0\n')
  fx.commit('README.md', 'r\n')
  fx.commit('CHANGELOG.md', 'c\n')
  assert.equal(fx.bash('git status'), null, 'no drift note for docs and version files')
  assert.equal(fx.fv('done', '6').status, 0)
})

test('cli: without product_paths other files still count as product code', (t) => {
  const fx = setup({})
  t.after(fx.cleanup)
  fx.fv('start')
  for (const n of ['1', '2', '3', '4', '5']) fx.fv('done', n)
  fx.commit('src/x.js', 'x\n')
  assert.match(fx.fv('done', '6').stderr, /src\/x\.js/)
})

test('cli: a change of .lanekeeper/config.json after the freeze counts as drift', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  fx.fv('start')
  for (const n of ['1', '2', '3', '4']) fx.fv('done', n)
  fx.commit('.lanekeeper/config.json', JSON.stringify({ final_verify: { ...PROJECT.final_verify, steps: { verify: 'true' } } }))
  assert.match(fx.fv('run', '5').stderr, /\.lanekeeper\/config\.json/)
  assert.ok(fx.bash('git status').verdicts.find((v) => v.code === 'drift'))
})

test('cli: a product file renamed out of the product paths still counts', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  fx.fv('start')
  for (const n of ['1', '2', '3', '4']) fx.fv('done', n)
  fs.mkdirSync(path.join(fx.repo, 'lib'))
  git(fx.repo, 'mv', 'apps/server/src/a.ts', 'lib/a.ts')
  git(fx.repo, 'commit', '-q', '-m', 'move')
  assert.match(fx.fv('done', '5').stderr, /apps\/server\/src\/a\.ts/)
})

// ---- a lock file that cannot be read ----------------------------------------

test('guard and cli: a broken lock or one with missing fields still counts as a lock', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  fx.fv('start')
  const file = fx.lockFile()
  for (const body of ['{broken', JSON.stringify({ version: 2, steps: {} }), JSON.stringify({ version: 1, steps: {} })]) {
    fs.writeFileSync(file, body)
    assert.equal(FV.readLockState(file).state, 'broken')
    assert.equal(fx.bash('pnpm -r test').verdicts[0].code, 'final_verify.broken', 'the owner folder too')
    const hook = runScript('hooks/scripts/final-verify/guard.mjs', { tool_name: 'Bash', tool_input: { command: 'pnpm -r test' }, cwd: fx.repo }, fx.env)
    assert.equal(hook.out.hookSpecificOutput.permissionDecision, 'deny', body)
    assert.equal(fx.bash('lanekeeper-final-verify end --force --reason broken'), null, 'end passes the hook')
    assert.notEqual(fx.fv('start').status, 0)
    assert.equal(fs.readFileSync(file, 'utf8'), body, 'start does not overwrite it')
    assert.notEqual(fx.fv('done', '1').status, 0)
  }
  assert.notEqual(fx.fv('end').status, 0, 'end needs --force and a reason')
  assert.equal(fx.fv('end', '--force', '--reason', 'broken file').status, 0)
  assert.equal(fs.existsSync(file), false)
})

test('guard: an internal error while a lock file exists blocks the call', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  fx.fv('start')
  const { failClosed } = guardModule
  const input = { tool_name: 'Bash', tool_input: { command: 'pnpm -r test' }, cwd: fx.repo }
  assert.equal(failClosed(input, fx.env).hookSpecificOutput.permissionDecision, 'deny')
  assert.equal(failClosed({ ...input, tool_input: { command: 'lanekeeper-final-verify status' } }, fx.env), null)
  assert.equal(failClosed({ tool_name: 'Agent', tool_input: {}, cwd: fx.repo }, fx.env), null)
})

// ---- the hook does not write the lock ----------------------------------------

test('guard: the drift note is kept beside the lock and the lock is not rewritten', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  fx.fv('start')
  for (const n of ['1', '2', '3', '4']) fx.fv('done', n)
  fx.commit('apps/server/src/b.ts', 'b\n')
  const before = fs.readFileSync(fx.lockFile(), 'utf8')
  assert.ok(fx.bash('git status').verdicts.find((v) => v.code === 'drift'))
  assert.equal(fs.readFileSync(fx.lockFile(), 'utf8'), before)
  assert.ok(fs.existsSync(FV.warnedPath(fx.lockFile())))
  assert.equal(fx.bash('git status'), null, 'same tip: no second note')
  assert.equal(fx.fv('refreeze', '--reason', 'fix').status, 0)
  fx.commit('apps/server/src/c.ts', 'c\n')
  assert.ok(fx.bash('git status').verdicts.find((v) => v.code === 'drift'), 'a new freeze gets its own note')
})

// ---- subagents and nested worktrees -----------------------------------------

test('guard: a subagent without a lane is judged by its lane, not by the owner folder', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  fx.fv('start', '--allow-lane', 'verify-2')
  const env = { ...fx.env, LANEKEEPER_LANE: 'main' }
  const run = (agent) => evaluate({ tool_name: 'Bash', tool_input: { command: 'pnpm -r test' }, cwd: fx.repo, agent_id: agent }, env, { projectRoot: fx.repo })
  assert.equal(run('zz').verdicts[0].level, 'deny', 'not in lanes.json: the session lane does not count')
  const sd = path.dirname(fx.lockFile())
  fs.writeFileSync(path.join(sd, 'dispatch.json'), JSON.stringify({ pending: [], active: { ag2: { lane: 'verify-2' }, ag3: { lane: 'next-skin' } } }))
  assert.equal(run('ag2'), null, 'the dispatch named an allowed lane')
  assert.equal(run('ag3').verdicts[0].level, 'deny')
  assert.equal(run(undefined), null, 'the session itself')
})

test('guard: a worktree nested inside the owner checkout is not the owner folder', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  fx.fv('start')
  git(fx.repo, 'worktree', 'add', '-q', '-b', 'next', 'wt-next')
  const r = evaluate({ tool_name: 'Bash', tool_input: { command: 'pnpm -r test' }, cwd: path.join(fx.repo, 'wt-next') }, fx.env, { projectRoot: fx.repo })
  assert.equal(r.verdicts[0].level, 'deny')
  assert.equal(fx.bash('cd apps && pnpm -r test'), null, 'a subfolder of the owner checkout is fine')
})

// ---- heavy commands -------------------------------------------------------------

test('guard: npx -y, direct node runners, a command in a variable and project heavy_patterns are heavy', (t) => {
  const fx = setup({ final_verify: { ...PROJECT.final_verify, heavy_patterns: ['^pnpm( \\S+)* (test:pg|verify:all|gate)\\b', '^(pkill|killall)\\b'] } })
  t.after(fx.cleanup)
  fx.fv('start')
  const deny = (cmd) => fx.bash(`cd ${fx.other} && ${cmd}`)?.verdicts.find((v) => v.level === 'deny')
  for (const cmd of ['npx -y vitest run', 'node node_modules/vitest/vitest.mjs run', 'npx --yes playwright test', 'X="pnpm -r test"; $X', 'pnpm test:pg', 'pnpm verify:all', 'pkill -f vite']) {
    assert.ok(deny(cmd), cmd)
  }
  assert.equal(deny('npx -y vitest run src/a.test.ts'), undefined, 'a single file still runs')
})

// ---- small checks of the CLI ------------------------------------------------------

test('cli: freeze --commit must name a commit and the tree must be clean; allow <word> is a lane', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  fx.fv('start')
  for (const n of ['1', '2', '3']) fx.fv('done', n)
  assert.equal(fx.fv('freeze', '--commit', 'nonsense').status, 2)
  fs.writeFileSync(path.join(fx.repo, 'apps', 'server', 'src', 'a.ts'), 'dirty\n')
  assert.match(fx.fv('freeze', '--commit', 'HEAD').stderr, /uncommitted/)
  git(fx.repo, 'checkout', '--', '.')
  assert.equal(fx.fv('freeze', '--commit', 'HEAD').status, 0)
  assert.equal(FV.readLock(fx.lockFile()).freeze.commit, FV.headCommit(fx.repo), 'recorded as the full commit id')
  fs.mkdirSync(path.join(fx.repo, 'docs'))
  fx.fv('allow', 'docs')
  fx.fv('allow', './docs')
  const lock = FV.readLock(fx.lockFile())
  assert.ok(lock.allow_lanes.includes('docs'))
  assert.ok(lock.allow_paths.includes(fs.realpathSync(path.join(fx.repo, 'docs'))))
})

test('cli: run records the HEAD it started on and refuses when the command moved HEAD', (t) => {
  const fx = setup({ final_verify: { ...PROJECT.final_verify, steps: { ...PROJECT.final_verify.steps, precheck: 'git -c user.name=t -c user.email=t@e commit -q --allow-empty -m moved' } } })
  t.after(fx.cleanup)
  fx.fv('start')
  const r = fx.fv('run', '1')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /HEAD moved/)
  assert.equal(FV.isDone(FV.readLock(fx.lockFile()), 1), false)
})

test('freezeDrift: a lock without a branch is judged only in an allowed worktree', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  git(fx.repo, 'worktree', 'add', '-q', '-b', 'side', path.join(fx.base, 'side'))
  const side = path.join(fx.base, 'side')
  fs.writeFileSync(path.join(side, 'apps', 'server', 'src', 'z.ts'), 'z\n')
  git(side, 'add', '.')
  git(side, 'commit', '-q', '-m', 'side')
  const l = lock({ branch: '', allow_paths: [fx.repo] })
  FV.markDone(l, 4, { commit: FV.headCommit(fx.repo) })
  const s = FV.finalVerifySettings({ project: PROJECT })
  assert.equal(FV.freezeDrift(side, l, s), null)
  assert.equal(FV.freezeDrift(fx.repo, l, s), null, 'no change in the allowed worktree')
})

// ---- step 5 may rewrite result files; lock commands by program name and session folder ----------------

test('cli: a step command that rewrites a tracked result file is recorded; one that changes product files is not', (t) => {
  const project = (verify) => ({ final_verify: { ...PROJECT.final_verify, steps: { ...PROJECT.final_verify.steps, e2e: 'echo e2e >> docs/test-results/index.json', verify } } })
  const fx = setup(project('echo verify >> docs/test-results/index.json'))
  t.after(fx.cleanup)
  fx.commit('docs/test-results/index.json', '{}\n')
  fx.fv('start')
  assert.equal(fx.fv('run', '1').status, 0)
  assert.equal(fx.fv('run', '2').status, 0)
  assert.equal(fx.fv('done', '3').status, 0)
  assert.equal(fx.fv('freeze').status, 0, 'the uncommitted e2e result does not block the freeze')
  const r = fx.fv('run', '5')
  assert.equal(r.status, 0, r.stderr)
  assert.equal(FV.isDone(FV.readLock(fx.lockFile()), 5), true)

  const fy = setup(project('echo changed >> apps/server/src/a.ts'))
  t.after(fy.cleanup)
  fy.fv('start')
  for (const n of ['1', '2', '3', '4']) assert.equal(fy.fv('done', n).status, 0)
  const bad = fy.fv('run', '5')
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /product files changed \(apps\/server\/src\/a\.ts\)/)
  assert.doesNotMatch(bad.stderr, /revert/)
  assert.equal(FV.isDone(FV.readLock(fy.lockFile()), 5), false)
  assert.match(fy.fv('done', '5').stderr, /uncommitted changes \(apps\/server\/src\/a\.ts\)/)
})

test('cli: done 5 and freeze accept uncommitted result files but not uncommitted product files', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  fx.commit('docs/test-results/index.json', '{}\n')
  fx.fv('start')
  for (const n of ['1', '2', '3']) fx.fv('done', n)
  fs.writeFileSync(path.join(fx.repo, 'docs', 'test-results', 'index.json'), '{"e2e":1}\n')
  assert.equal(fx.fv('freeze').status, 0)
  fs.writeFileSync(path.join(fx.repo, 'docs', 'test-results', 'index.json'), '{"e2e":1,"unit":1}\n')
  assert.equal(fx.fv('done', '5').status, 0)
})

test('guard: lock commands are found by the program base name and the first word that is not an option', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  fx.fv('start')
  const binPath = path.join(path.dirname(path.dirname(new URL(import.meta.url).pathname)), 'bin', 'lanekeeper-final-verify')
  const sub = (command) => fx.bash(command, { agent_id: 'zz' })?.verdicts.find((v) => v.level === 'deny')?.code
  const away = (command) => evaluate({ tool_name: 'Bash', tool_input: { command }, cwd: fx.other }, fx.env, { projectRoot: fx.repo })?.verdicts.find((v) => v.level === 'deny')?.code
  assert.equal(sub('lanekeeper-final-verify --lang en end --force --reason x'), 'final_verify.control')
  assert.equal(sub(`node ${binPath} end --force --reason x`), 'final_verify.control')
  assert.equal(sub('./bin/lanekeeper-final-verify --json done 1'), 'final_verify.control')
  assert.equal(away(`lanekeeper-final-verify --project ${fx.repo} allow intruder`), 'final_verify.control')
  assert.equal(away(`npx lanekeeper-final-verify end --force --reason x --project ${fx.repo}`), 'final_verify.control')
  assert.equal(away(`node --no-warnings ../lk/bin/lanekeeper-final-verify --lang ko refreeze --reason x`), 'final_verify.control')
  assert.equal(away('V=end; lanekeeper-final-verify $V --force --reason x'), 'final_verify.control', 'a verb known only at run time')
  assert.equal(away(`lanekeeper-final-verify --project ${fx.repo} status`), undefined, 'status changes nothing')
  assert.equal(fx.bash(`node ${binPath} --lang en done 1`), null, 'the owner folder still records')
})

test('guard: lock commands and lock file writes are judged at the session folder, not after a cd', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  fx.fv('start')
  const away = (command) => evaluate({ tool_name: 'Bash', tool_input: { command }, cwd: fx.other }, fx.env, { projectRoot: fx.repo })?.verdicts.find((v) => v.level === 'deny')?.code
  assert.equal(away(`cd ${fx.repo} && lanekeeper-final-verify end --force --reason x`), 'final_verify.control')
  assert.equal(away(`cd ${fx.repo} && lanekeeper-final-verify done 1`), 'final_verify.control')
  assert.equal(away(`cd ${path.dirname(fx.lockFile())} && echo '{}' > final-verify.json`), 'final_verify.lock_write')
  assert.equal(fx.bash('cd apps && lanekeeper-final-verify done 1'), null, 'a cd inside the owner folder is fine')
})

test('cli: a subagent shell (AI_AGENT) cannot change the lock and needs a lane for run and done', (t) => {
  const fx = setup()
  t.after(fx.cleanup)
  fx.fv('start')
  const agentEnv = { ...fx.env, AI_AGENT: 'claude-code_2-1-328_agent' }
  const asAgent = (...args) => bin('lanekeeper-final-verify', args, agentEnv, fx.repo)
  for (const args of [['end', '--force', '--reason', 'x'], ['allow', 'intruder'], ['run', '1']]) {
    const r = asAgent(...args)
    assert.equal(r.status, 1, args.join(' '))
    assert.match(r.stderr, /subagent cannot run/)
  }
  assert.ok(fs.existsSync(fx.lockFile()))
  assert.equal(bin('lanekeeper-final-verify', ['done', '1'], { ...agentEnv, LANEKEEPER_LANE: 'main' }, fx.repo).status, 0, 'run and done with a lane')
  assert.equal(bin('lanekeeper-final-verify', ['status'], agentEnv, fx.repo).status, 0)
  assert.equal(FV.isSubagentEnv({ AI_AGENT: 'claude-code_2-1-328' }), false)
  fs.writeFileSync(fx.lockFile(), '{broken')
  assert.equal(fx.bash('lanekeeper-final-verify end --force --reason broken', { agent_id: 'zz' }).verdicts[0].level, 'deny', 'hook: a subagent does not end a broken lock')
  assert.match(asAgent('end', '--force', '--reason', 'broken').stderr, /subagent cannot run/)
  assert.ok(fs.existsSync(fx.lockFile()))
})

test('isProductFile without product_paths: docs/, top-level *.md, CHANGELOG and VERSION only, by path', () => {
  const s = FV.finalVerifySettings({})
  for (const f of ['docs/a.md', 'docs/site/app.js', 'README.md', 'CHANGELOG.md', 'CHANGELOG', 'VERSION']) assert.equal(FV.isProductFile(f, s), false, f)
  for (const f of ['src/changelog.ts', 'src/ChangelogView.tsx', 'packages/a/VERSION', 'packages/a/README.md', 'CHANGELOG.ts', '.lanekeeper/config.json']) assert.equal(FV.isProductFile(f, s), true, f)
})
