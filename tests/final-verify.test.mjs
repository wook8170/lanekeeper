// Ship final verification: the lock, the six steps in order, the freeze commit check, the guard
// hook (heavy runs from other lanes, product-code drift, briefs) and the {{final_verify}} line.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { makeEnv, git, bin, runScript } from './l3-fixture.mjs'
import * as FV from '../lib/final-verify.mjs'
import { evaluate } from '../hooks/scripts/final-verify/guard.mjs'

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
  for (const cmd of ['pnpm -r test', 'npx playwright test', 'npx tsx e2e/harness/cli.ts stop', 'docker compose -f e2e.yml down', 'lanekeeper-slot --kind heavy -- pnpm -r test', 'lanekeeper-final-verify run 5']) {
    assert.ok(deny(cmd), cmd)
  }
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
