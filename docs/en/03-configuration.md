# Configuration

Lanekeeper settings come in four file layers. Values the team decides together go in the project settings committed to the repository; machine specifics and personal preferences go in files under your home folder that are not committed. This page lists the files of each layer, how values are merged, and the default and meaning of every key.

## 1. Settings layers

| Layer | File | Tracked by git | Holds |
|---|---|---|---|
| Default | Plugin `defaults/config.json`, `machine.json`, `personal.json`, `routing.json` | Plugin repository | The default of every key |
| Project | `<repository>/.lanekeeper/config.json` | Committed | Project kind, branch rules, storage paths, verification command, voice map |
| Machine | `~/.lanekeeper/machine.json` | No | Lane count, run slots, load threshold, protected ports, lane port range |
| Plugin settings screen | `/plugin configure lanekeeper@lanekeeper` | No | Message language, report detail. Read only when hooks run |
| Personal | `~/.lanekeeper/routing.json`, `~/.lanekeeper/personal.json` | No | Model routing and denied models, language, report detail, automatic resume, handoff, token guard |

The top-level keys of the project file are the `project` namespace. `machine`, `personal` and `routing` sections in the same file are read as values of those namespaces. For example, a project lowers the lane count to 2 with `"machine": { "lanes": { "max": 2 } }` in `.lanekeeper/config.json`.

To use another folder than `~/.lanekeeper`, set the environment variable `LANEKEEPER_HOME`. Sample files are in the plugin's `examples/` folder.

## 2. How values are merged

| Kind of key | Rule | Keys |
|---|---|---|
| Ordinary value | The higher layer wins: personal > plugin settings screen > machine > project > default | Every key not in the two rows below |
| Protected list | Union of every layer. No layer can remove an entry another layer added | `routing.denied`, `machine.ports.protected`, `project.git.protected_branches`, `project.protected_paths`, `project.protected_data.paths`, `project.protected_data.ports`, `project.protected_data.containers` |
| Cap | The smallest value among the non-default layers. The default applies only when no other layer sets it | `machine.lanes.max`, `machine.slots.heavy.count`, `machine.slots.browser.count`, `machine.load.max` |

Caps leave the default out so that a personal machine file can set a value above the default (3 lanes). A project can only lower it further.

## 3. Commands to check settings

```
lanekeeper-config get <key>         merged value
lanekeeper-config explain <key>     merge rule, applied layer, every layer that sets it
lanekeeper-config validate          format check per file; exit code 1 on errors
lanekeeper-config dump              the whole merged settings
lanekeeper-config doctor            checks and where the main values come from
```

Unknown keys are ignored with a warning. A value of the wrong form is an error, and while a settings error exists the safety hooks block git changes, killing processes, deletion and browser runs.

```
lanekeeper-config validate
Settings are valid.
```

## 4. Key reference

Defaults are written as JSON. Keys marked "reserved" are format-checked only; no command or hook of this version reads them. Keys marked "skill reference" are not read by commands; Claude follows them through the skill instructions.

### 4.1 Model routing (`routing`)

Kept in the personal file `~/.lanekeeper/routing.json`.

| Key | Default | Meaning | Example |
|---|---|---|---|
| `routing.version` | `1` | File format version | `1` |
| `routing.models` | see below | Agent tool value (`agent_param`) and grade (`rank`) per model name. A larger rank is a higher grade | `{"opus":{"agent_param":"opus","rank":3}}` |
| `routing.denied` | `[]` | Models not to use. Merged as a protected list | `["haiku"]` |
| `routing.denied_note` | `{}` | Notes on why a model is denied (skill reference) | `{"haiku":"personal choice"}` |
| `routing.tasks` | see below | Per task type: `label`, `chain` (fallback order), `floor` (minimum grade), `on_floor` (`wait-notify`), `differ_from` (`implementer`), `weight` (`light` · `heavy`, `heavy` when missing) | `{"review":{"chain":["opus"]}}` |
| `routing.limits_state` | `"${CLAUDE_PLUGIN_DATA}/limits.json"` | File that records models out of quota | keep the default |

The default `routing.models` are opus (rank 3), sonnet (2) and haiku (1). Every Claude Code account can use these three. The eleven default `routing.tasks` match the table in section 2 of [Features](02-features.md). To change one task type, write only the keys to change.

To use one more model, add it to `routing.models` and put it at the front of the chains that should try it first. A chain array replaces the default one, so write the whole order. When the new model is denied or out of quota, the chain falls back to the next model. The example below adds a model ranked above opus for design and review, and keeps haiku out.

```json
{
  "version": 1,
  "models": { "fable": { "agent_param": "fable", "rank": 4 } },
  "tasks": {
    "design": { "chain": ["fable", "opus"] },
    "review": { "chain": ["fable", "opus"] }
  },
  "denied": ["haiku"],
  "denied_note": { "haiku": "personal choice; delete this line to lift it" }
}
```

### 4.2 Machine (`machine`)

Kept in the personal file `~/.lanekeeper/machine.json`. Port numbers live only in this file.

| Key | Default | Meaning | Example |
|---|---|---|---|
| `machine.version` | `1` | File format version | `1` |
| `machine.lanes.max` | `3` | Lanes that may be alive at the same time. Cap rule | `6` |
| `machine.load.max` | `"auto"` | Slot runs wait at or above this 1-minute load. `auto` is logical cores × 2. Cap rule | `16` |
| `machine.load.auto_rule` | `"logical_cores * 2"` | Description of the `auto` formula (reserved) | keep the default |
| `machine.load.sample` | `"1min"` | Load average to compare: `1min` · `5min` · `15min` | `"5min"` |
| `machine.load.tiers.light_only` | `"auto"` | At or above this 1-minute load, new lanes are refused for task types with heavy runs (any `weight` other than `light`). Light types such as design, review, adversarial review, docs and mockups can still start. `auto` is logical cores × 1.5 (rounded). Lowered to the hold-new-lanes threshold when larger | `15` |
| `machine.load.tiers.hold_new_lanes` | `"auto"` | New lanes (Agent dispatches) are refused at or above this 1-minute load. A dispatch to an existing lane is not held. `auto` is logical cores × 2 | `20` |
| `machine.load.tiers.stop_heavy` | `"auto"` | A verifier lane's heavy run is refused at once at or above this 1-minute load. Slots already held are left alone. `auto` is logical cores × 2.8 (rounded). Raised to the hold-new-lanes threshold when smaller | `28` |
| `machine.load.check_every_min` | `30` | Minutes between load checks when a prompt is sent. One line is added only when a threshold is reached. `0` turns it off | `0` |
| `machine.slots.heavy.count` | `2` | Heavy run slots. Cap rule | `3` |
| `machine.slots.heavy.patterns` | `["full-test","e2e","typecheck-all","build","install","codegraph-index"]` | Pattern group names treated as heavy runs (`defaults/heavy-patterns.json`) | `["full-test","e2e"]` |
| `machine.slots.browser.count` | `2` | Browser slots. Cap rule | `1` |
| `machine.slots.browser.patterns` | `["chrome-headless","playwright","cdp"]` | Pattern group names treated as browser runs | `["playwright"]` |
| `machine.slots.lease_dir` | `"~/.lanekeeper/run/slots"` | Folder of slot lease files | keep the default |
| `machine.slots.stale_after_min` | `90` | Leases not renewed for this many minutes are reclaimed | `120` |
| `machine.slots.guard` | `"warn"` | Heavy commands run without a slot: `warn` shows a hint, `deny` blocks | `"deny"` |
| `machine.ports.protected` | `[]` | Ports whose processes must not be stopped. Entries have `name`, `port`, `project`, `note`. Protected list rule | `[{"name":"my-api","port":8080,"project":"*"}]` |
| `machine.ports.lane_range.base` | `41000` | First port of the lane range | `42000` |
| `machine.ports.lane_range.step` | `20` | Ports taken by one lane | `10` |
| `machine.ports.lane_range.per_lane` | `["web","web2","api","db","aux"]` | Port names lent to each lane | `["web","api"]` |
| `machine.ports.lane_range.max_lanes` | `9` | Most lanes in the range | `6` |
| `machine.ports.leases` | `"{git_common_dir}/lanekeeper/ports.json"` | Port lease ledger | keep the default |
| `machine.servers` | `[]` | Servers to restart after integration. Entries have `name`, `port_ref`, `restart`, `verify_url_path` (skill reference) | `[{"name":"my-web","port_ref":"my-api","restart":"manual"}]` |

### 4.3 Personal (`personal`)

Kept in the personal file `~/.lanekeeper/personal.json`. `language` and `report.chat_detail` can also be chosen on the plugin settings screen; the value in this file wins.

| Key | Default | Meaning | Example |
|---|---|---|---|
| `personal.version` | `1` | File format version | `1` |
| `personal.language` | `"auto"` | Message language. `auto` follows the system locale | `"en"` |
| `personal.report.chat_detail` | `"summary"` | Chat report detail. `summary` gives a summary and the artifact link; `detailed` also puts tables, evidence and figures in the chat | `"detailed"` |
| `personal.report.viewer` | `"local"` | Where reports are read. `remote` builds them to open on a remote device (skill reference) | `"remote"` |
| `personal.report.artifact_fallback` | `"html-file"` | What to use without the Artifact tool: `html-file` · `none` | `"none"` |
| `personal.report.artifact_check` | `true` | Block once when the report stage ends without an artifact | `false` |
| `personal.auto_retry.enabled` | `false` | Automatic resume after a usage limit. Off until you turn it on (`/lanekeeper:auto-retry on`) | `true` |
| `personal.auto_retry.permission_mode` | `"default"` | Permission mode of the resumed session: `default` · `acceptEdits` · `plan` · `bypassPermissions` | `"acceptEdits"` |
| `personal.auto_retry.bypass_ack` | `false` | Record that the `bypassPermissions` risk was confirmed. Written by `/lanekeeper:approve retry-bypass`, and read only from `~/.lanekeeper/personal.json` | do not write by hand |
| `personal.handoff.enabled` | `true` | `progress.md` handoff hooks | `false` |
| `personal.handoff.inject` | `"summary"` | How much of `progress.md` goes in at session start. `summary` puts in the first section (at most 40 lines, 2,500 characters) and has the agent read the file; `full` the whole current state | `"full"` |
| `personal.handoff.file` | `"progress.md"` | Handoff file path (relative to the repository) | `"docs/progress.md"` |
| `personal.handoff.throttle_min` | `20` | Minutes before the same session is blocked again | `30` |
| `personal.handoff.max_lines` | `300` | Line target of the handoff file (20 or more) | `200` |
| `personal.handoff.archive_dir` | `"docs/progress-archive"` | Archive folder | `"docs/history"` |
| `personal.checkpoint.enabled` | `true` | `wip(lanekeeper)` commits at a limit, a subagent stop or a compaction | `false` |
| `personal.paths.scratch_root` | `"~/.lanekeeper-scratch/{project}"` | Scratch folder that is never committed. `{project}` is the repository folder name | `"~/scratch/{project}"` |
| `personal.token_guard.enabled` | `true` | Token guard | `false` |
| `personal.token_guard.stages` | `[90,95,99]` | Stage thresholds (%) | `[85,95,99]` |
| `personal.token_guard.budget` | `0` | Fallback budget (weighted tokens) used when there is no official usage. At 0 the 100% derived from the account's calibration is used; without one the guard is silent. Written by `lanekeeper-token calibrate <n>` | `250000000` |
| `personal.token_guard.window_hours` | `5` | Recent hours whose usage is added up for the fallback budget | `5` |
| `personal.token_guard.fresh_min` | `10` | Minutes the official usage is used as it is. Older than that, an estimate of the local use since then is added | `5` |
| `personal.token_guard.source` | `"auto"` | Usage source. `auto`: official value plus estimate, `official`: official value only, `local`: fallback budget only. When the official value has no five-hour entry (`five_hour: null`), only the seven-day figure is used | `"official"` |
| `personal.terse` | `false` | Terse mode in every repository without its own switch | `true` |
| `personal.global_hooks` | `"defer"` | When the Claude Code settings (`CLAUDE_CONFIG_DIR/settings.json`, `~/.claude/settings.json`) already hook the same kind (handoff, token guard, auto resume, terse), Lanekeeper's hook of that kind stays off. `ignore` keeps it on | `"ignore"` |
| `personal.search.rg_hint` | `true` | `rg` note on a recursive `grep -r` search (once per session, never blocks) | `false` |
| `personal.session_rules.language` | `true` | With `personal.language` set to `ko` or `en`, add the output language rule at session start | `false` |
| `personal.session_rules.remote` | `true` | With `personal.report.viewer` set to `remote`, add the remote viewer rule (artifacts, base64 images, 2x captures) at session start | `false` |
| `personal.session_rules.conduct` | `true` | Add the reporting, communication and fixing rules at session start | `false` |
| `personal.design_plugin` | `""` | Name of a separate plugin to point to for large design requests | `"my-design-plugin"` |

### 4.4 Project (`project`)

Kept at the top level of `.lanekeeper/config.json` in the repository. The path inside the file is the key name without `project.`.

**Basics and git**

| Key | Default | Meaning | Example |
|---|---|---|---|
| `project.version` | `1` | File format version | `1` |
| `project.project_kind` | `"other"` | `web-ui` · `service` · `library` · `other`. With `web-ui`, changes to screen files count as screen changes | `"web-ui"` |
| `project.git.protected_branches` | `["main","master","release/*"]` | Protected branches. Protected list rule | `["develop"]` |
| `project.git.integration_branch_pattern` | `"lanekeeper/*/int"` | Name rule of integration branches | `"team/*/int"` |
| `project.git.lane_branch_pattern` | `"lanekeeper/*/l*"` | Name rule of lane branches | `"team/*/l*"` |
| `project.git.worktree_root` | `"{repo}/../wt-{task}"` | Lane worktree path. `{repo}` is the main checkout, `{task}` the lane name | `"{repo}/../lanes/{task}"` |
| `project.git.main_checkout` | `"auto"` | Location of the main checkout (reserved) | keep the default |
| `project.git.feature_push` | `"ask"` | Feature branch pushes from the main session: `ask` · `allow` · `deny` | `"allow"` |
| `project.git.gate_stamp` | `"lanekeeper-gate-pass"` | File name of the gate pass stamp (`<git common dir>/lanekeeper/<name>.json`) | keep the default |
| `project.git.owner_grant_ttl_min` | `15` | Minutes an owner grant stays valid | `30` |

**Storage paths (`project.paths`)**

Placeholders are `{lane}`, `{date}`, `{slug}`, `{name}`, `{HHMM}`, `{stamp}` and `{scratch_root}`.

| Key | Default | Meaning | Example |
|---|---|---|---|
| `project.paths.briefs` | `".lanekeeper/briefs/{lane}.md"` | Briefs | `".lanekeeper/briefs/{lane}.md"` |
| `project.paths.lane_reports` | `"{scratch_root}/reports/{lane}.md"` | Lane report files (not committed) | keep the default |
| `project.paths.reports_final` | `"docs/reports/{date}/{slug}.md"` | Final report text (committed) | `"docs/reports/{slug}.md"` |
| `project.paths.artifacts_temp` | `"{scratch_root}/art/{slug}/"` | Throw-away captures and report HTML | keep the default |
| `project.paths.artifacts_keep` | `"docs/reports/artifacts/{slug}/"` | Captures worth seeing again (committed) | `"docs/img/{slug}/"` |
| `project.paths.artifacts_keep_webp` | `{"over_kb":300,"quality":80}` | PNGs over this size (KB) become WebP at this quality | `{"over_kb":500,"quality":85}` |
| `project.paths.decisions` | `"docs/decisions/{date}-{slug}.md"` | Decision records (committed) | keep the default |
| `project.paths.test_results` | `"docs/test-results/{date}/{name}-{HHMM}.xlsx"` | Test result workbooks (committed). A `.json` of the same name comes with each | keep the default |
| `project.paths.test_runs_raw` | `"test-results/runs/{name}-{stamp}/"` | Raw logs (not committed) | keep the default |
| `project.paths.metrics` | `".lanekeeper/metrics/"` | codegraph response log | keep the default |
| `project.paths.e2e_ledger` | `"docs/e2e/"` | Test case ledger and defect register | `"tests/ledger/"` |

**Verification and documents**

| Key | Default | Meaning | Example |
|---|---|---|---|
| `project.gate.command` | `""` | Full verification command run before merging. When set, merges and pushes to a protected branch also need a gate pass stamp | `"npm test"` |
| `project.gate.verify_all` | `""` | Reserved | leave empty |
| `project.gate.append_checks` | `[]` | Reserved | leave empty |
| `project.glossary.terms_dict` | `"docs/glossary/terms.yaml"` | Glossary. When it exists, review item 9 runs | keep the default |
| `project.glossary.terms_scan` | `"docs/glossary/config.json"` | Reserved | keep the default |
| `project.glossary.copy_globs` | `[]` | Reserved | leave empty |
| `project.style.map` | `[{"glob":"docs/**/*.md","style":"report"}]` | Voice per file. The first matching entry wins. Voices are `haeyo` · `report` · `plain` | `[{"glob":"src/**/*.tsx","style":"haeyo"}]` |
| `project.mockup.ui_globs` | `[]` | Screen files. When empty, the mockup-first hook is off | `["src/**/*.tsx"]` |
| `project.mockup.tokens_css` | `""` | Design token CSS used to draw mockups (skill reference) | `"src/styles/tokens.css"` |
| `project.mockup.decision_required` | `true` | Require a mockup decision for screen structure changes | `false` |
| `project.ui_stability.enabled` | `false` | Reserved | keep the default |
| `project.ui_stability.adapter` | `"uistab.adapter.ts"` | Reserved | keep the default |

**Quality results and the ship precheck (`project.quality`)**

| Key | Default | Meaning | Example |
|---|---|---|---|
| `project.quality.categories` | `[]` | Result categories the project adds to the eight built-in ones (`unit` · `integration` · `gate` · `e2e` · `uistab` · `usability` · `ux-adversarial` · `ship`). A suite `category` in neither list is a settings error | `["dsverify","rehearsal"]` |
| `project.quality.results_root` | `"docs/test-results"` | Folder of the results per kind (`<version>/<date>/<kind>-<HHMM>.json` and `.xlsx`), the index and the version roll-ups (committed) | keep the default |
| `project.quality.raw_root` | `"test-results/runs"` | Folder of raw files such as run logs (not committed) | keep the default |
| `project.quality.version_file` | `"VERSION"` | File whose first line is the version. Without it, the version in `package.json` | `"version.txt"` |
| `project.quality.suites` | `{}` | Run settings per kind name. Fields in the table below | see the settings example |
| `project.quality.ship.requires` | `[]` | Kinds that must pass before ship verification. Empty turns the precheck off | `["unit","e2e","gate"]` |
| `project.quality.ship.advisory` | `["ux-adversarial"]` | Kinds checked the same way that only warn when they do not pass. A kind also in `requires` blocks | `[]` |
| `project.quality.ship.enforce` | `"deny"` | What the gate hook does: `deny` (block) · `warn` (note only) · `off` | `"warn"` |
| `project.quality.ship.agents` | `["readiness-auditor"]` | Subagent types that need the precheck (the name part of `plugin:name` also matches) | keep the default |
| `project.quality.ship.skills` | `["verifying-production-readiness"]` | Skills that need the precheck. A subagent prompt that names one also needs it | keep the default |
| `project.release.gates` | `[]` | Gates to pass before shipping: `[{ "name", "command", "required" }]`. `name` is lower case letters, digits, `.`, `_` and `-`. `required` defaults to `true`. Ship verification, landings on a protected branch and pushes of a release tag need a pass stamp of every required gate on that commit, written by `lanekeeper-test-report gates-pass [--name <name>]`. A gate that already passed on the commit is not run again. A gate with `required: false` only warns. With no gate at all, ship verification warns that release gates are not configured | see the release gates example |
| `project.release.security_check` | `""` | Older single setting. When set, it is read as the required gate `security` with this command (a `security` entry in `gates` takes precedence) | `"pnpm security:release-check"` |
| `project.release.security_required` | `false` | Older single setting. `true` adds the required gate `security` even when the command is empty, so it blocks until a command is set | `true` |
| `project.release.security_stamp` | `"lanekeeper-security-pass"` | File name of the stamp of the gate `security` (`<git common dir>/lanekeeper/<name>.json`). Other gates use `lanekeeper-release-<name>-pass.json` | keep the default |
| `project.release.tag_patterns` | `["v*"]` | Tag names that count as release tags. Pushing one checks the required gates on the tagged commit | `["v*","studio-v*"]` |
| `project.final_verify.guard` | `"deny"` | While a ship final verification lock exists (`lanekeeper-final-verify start`), what happens to a heavy run (full tests, build, install, e2e, browser, test stack start or stop) from a lane that is not on the allowed list. `deny` blocks, `warn` only notes, `off` turns it off | `"warn"` |
| `project.final_verify.product_paths` | `[]` | Paths that count as product code. A change under them after the freeze commit gets a note with what to run again and blocks step 5. When empty, `start` warns and every file except docs and version files (files under `docs/`, and `*.md`, `CHANGELOG` and `VERSION` in the top folder) counts. The check goes by path, so `src/changelog.ts` and `packages/a/VERSION` are product code. A change to `.lanekeeper/config.json` always counts, whatever this value is | `["apps/","packages/"]` |
| `project.final_verify.server_paths` | `[]` | Server code paths. A change under them after the freeze adds `rerun.server` to what to run again | `["apps/server/"]` |
| `project.final_verify.stack_patterns` | `[]` | Regular expressions (case-insensitive) for commands that start or stop a test stack, added to the built-in group `stack` (`docker compose up/down` and so on) | `["\\be2e/harness/cli\\.ts (start\|stop)\\b"]` |
| `project.final_verify.heavy_patterns` | `[]` | Regular expressions (case-insensitive) for project commands that count as heavy only while the lock exists. They are not added to the run slot rules | `["^pnpm( \\S+)* (test:pg\|verify:all)\\b"]` |
| `project.final_verify.run_timeout_minutes` | `0` | Time limit in minutes for a step command that `run` starts. 0 means no limit. A command over the limit is stopped and not recorded | `240` |
| `project.final_verify.rerun.unit` | `""` | Unit test command to run again for each package changed after the freeze. `{package}` becomes the package folder (product path plus the next folder) | `"pnpm --filter ./{package} test"` |
| `project.final_verify.rerun.server` | `""` | DB integration test command to run again when server code changed | `"pnpm test:pg"` |
| `project.final_verify.steps.precheck` | `""` | Step 1 command (precheck report only), run by `lanekeeper-final-verify run 1`. When empty, run it yourself and record it with `done 1` | `"pnpm ship:precheck --no-run"` |
| `project.final_verify.steps.e2e` | `""` | Step 2 command (full e2e) | `"npx playwright test"` |
| `project.final_verify.steps.verify` | `""` | Step 5 command (gate, unit and DB tests on the freeze commit). It does not run when product code changed after the freeze or product files have uncommitted changes. The step is recorded when the command rewrites result files or indexes outside the product paths, and not when HEAD moved or product files changed while it ran | `"pnpm verify:all --skip=e2e,remote"` |
| `project.final_verify.steps.docs` | `""` | Step 6 command (docs and version bump check). The step is not recorded when product code changed after the freeze | `"pnpm docs:check"` |

Fields of each `quality.suites` entry:

| Field | Meaning |
|---|---|
| `category` | `unit` · `integration` · `gate` · `e2e` · `uistab` · `usability` · `ux-adversarial` · `ship`. The quality skills pick suites by category. Without it: the kind name when that is a category, otherwise `unit` |
| `command` | Shell command to run. `{file}` becomes the result file, `{dir}` the raw folder, `{root}` the repository. Without it and without `steps`, the skill tests and records the kind with `lanekeeper-quality record` |
| `steps` | `[{ "name": "docs", "cmd": "…" }]`. Each step runs on its own and counts as one test |
| `parser` | Result format: `vitest` · `jest` · `playwright` · `pytest` (JUnit XML) · `vitest-log` (sum of the `Tests` lines in the log) · `json` (a file with `counts`) · `exit` (exit code only) · `steps`. Default `steps` when steps are set, otherwise `exit` |
| `result` | Result file path. Default `{dir}/result.json` (`result.xml` for pytest). A `*` in the last path part merges several files |
| `slot` | `heavy` (default) · `browser` · `heavy,browser` · `none` |
| `thresholds` | Threshold files: `"path"` or `{ "file": "path", "rule": "max" }`. `max` counts a larger number as looser, `min` a smaller one, and a longer array is looser. Without a rule any change of the content is a weakening |
| `stale_paths` | A result is stale only when these paths (globs) changed. Without it, any change outside the results folder |
| `timeout_min` | Stop the command after this many minutes. 0 means no limit |
| `env` | Extra environment variables for the command. Values may use `{file}` and `{dir}` |
| `note` | Description |

**Docs sync (`project.docs_sync`)**

| Key | Default | Meaning | Example |
|---|---|---|---|
| `project.docs_sync.base` | `"main"` | Base branch. The change runs from the merge-base with it to the working tree (uncommitted and new files included) | `"develop"` |
| `project.docs_sync.release_tag` | `"v*"` | Pattern of the newest tag `--base release` picks | `"release-*"` |
| `project.docs_sync.quality_base` | `"release"` | Base of the quality kind `docs`. `release` is the newest release tag (or `base` without one) | `"main"` |
| `project.docs_sync.screen_sources` | `[]` | Screen code paths (glob). Phrases and test ids are read from their changes | `["apps/web/src/screens/**"]` |
| `project.docs_sync.screen_exclude` | `[]` | Paths left out of the screen code (screens that hold documents, …) | `["apps/web/src/screens/manual/**"]` |
| `project.docs_sync.ignore` | `["**/*.test.*","**/*.spec.*"]` | Paths left out of every decision | keep the default |
| `project.docs_sync.text_pattern` | `""` | Regular expression (Unicode) a phrase must match. Empty: at least two words | `"\\p{Script=Hangul}"` |
| `project.docs_sync.min_phrase_length` | `4` | Shortest phrase in characters | `3` |
| `project.docs_sync.max_files_per_phrase` | `12` | A phrase found in more documents than this is too common and left out of the reverse index | `20` |
| `project.docs_sync.targets` | `[]` | Documents to keep current `[{ "id", "name", "kind", "paths" }]`. One target is one test in the quality result | see the example file |
| `project.docs_sync.rules` | `[]` | `[{ "when", "unless", "require", "review", "why" }]`. Changed paths (`when`) make targets required or review | see the example file |
| `project.docs_sync.mirrors` | `[]` | `[{ "from", "to", "target" }]`. When only a file matching `from` changed, the `to` file is required | see the example file |
| `project.docs_sync.groups` | `[]` | `[{ "name", "target", "files" }]`. When part changed, the rest is required | see the example file |
| `project.docs_sync.reverse_index.targets` | `[]` | Target ids searched for phrases that left or surround the change | `["manual","help"]` |
| `project.docs_sync.reverse_index.exclude` | `[]` | Paths left out of the reverse index (generated files, …) | `["docs/generated/**"]` |
| `project.docs_sync.shots.scripts` | `[]` | Capture scripts `[{ "file", "call_pattern", "key_pattern", "key_scope", "entry_functions", "image", "ref", "command" }]` | see the example file |
| `project.docs_sync.shots.command` | `""` | Recapture command; `{keys}` becomes the scene keys | `"SCENES={keys} node scripts/capture.mjs"` |
| `project.docs_sync.screen_registry` | `{}` | Screen list file `{ "file", "list", "sources", "id", "title" }`; shows the screens whose sources changed | `{"file":"e2e/screens.json","list":"screens"}` |
| `project.docs_sync.autofix` | `[]` | `[{ "name", "when", "command" }]`. `lanekeeper-docs apply` runs the ones that apply | see the example file |
| `project.docs_sync.checks` | `[]` | `[{ "name", "when", "command" }]`. `lanekeeper-docs verify` runs them; an empty `when` always applies | see the example file |
| `project.docs_sync.manual_items` | `[]` | `[{ "when", "text" }]`. Shown at the end of the map as work left by hand | see the example file |
| `project.docs_sync.ack_file` | `".lanekeeper/docs-sync-acks.json"` | Acknowledgements of required items left alone on purpose (`{ "acks": [ … ] }`) | keep the default |
| `project.docs_sync.style` | `""` | Writing-style note appended to the drafts | `"Short sentences; quote screen text exactly"` |
| `project.docs_sync.fail_on` | `"required"` | What fails the gate: `required` · `review` (review items fail too) | `"review"` |

A full example is in [examples/docs-sync-config.json](../../examples/docs-sync-config.json) of the plugin.

**Code index, runs and lanes**

| Key | Default | Meaning | Example |
|---|---|---|---|
| `project.codegraph.nudge` | `"warn"` | codegraph hint on an identifier grep: `warn` · `off` | `"off"` |
| `project.codegraph.auto_index` | `true` | Queue indexing automatically on worktree creation, on grep and on a "no index" response | `false` |
| `project.codegraph.index_on_worktree` | none | Old name of `auto_index`, read as an alias for one release | do not use |
| `project.slots.heavy` | `[]` | Extra regular expressions treated as heavy runs | `["^make all$"]` |
| `project.slots.browser` | `[]` | Extra regular expressions treated as browser runs | `["^npm run shots$"]` |
| `project.worktree.setup` | `""` | Setup command run inside a slot in a new lane worktree. It receives `LANEKEEPER_LANE` and `LANEKEEPER_PORT_<name>` | `"npm ci"` |
| `project.worktree.hook` | `false` | Let Lanekeeper also create the worktrees Claude Code makes | `true` |
| `project.protected_paths` | `[]` | Paths (globs) agents must not write. Protected list rule | `["db/prod/**"]` |
| `project.protected_data.paths` | `[]` | Database files or folders tests must not write (globs, relative to the project or absolute, `~` allowed). Protected list rule | `["data/owner.db"]` |
| `project.protected_data.ports` | `[]` | Database server ports tests must not write to. A psql or mysql write to one is blocked for a lane and needs confirmation in the main session | `[5432]` |
| `project.protected_data.containers` | `[]` | Container names tests must not write to. Writing `docker exec` commands and `docker cp` are judged | `["owner-pg"]` |
| `project.lanes.commit` | `"allowed"` | Lane commit policy. `allowed` lets a lane commit to its own branch; `on-instruction` allows it only when the brief marker has `commit=allowed` (or a "commit allowed" line) and otherwise asks. Checkpoint commits follow it too | `"on-instruction"` |
| `project.code_standards.doc` | `""` | Path and anchor of the code standards document. When set, implementation, fix and return briefs get the line "follow the standards in this document" | `"CONTRIBUTING.md#code-standards"` |
| `project.code_standards.checks` | `[]` | Commands that check the standards. When set, the gate kind `code-standards` appears and runs one step per command | `["npm run -s lint:structure"]` |
| `project.code_standards.helpers` | `[]` | Names of the error logging helpers. They go into briefs and warnings, and drive the `.catch(<name>)` warning | `["ignoreError","warnError"]` |
| `project.code_standards.protected_paths` | `[]` | Paths (globs) that may import the protected modules. They go into briefs and are checked at review | `["server/src/billing/**"]` |
| `project.code_standards.exempt_paths` | `[]` | Paths (globs) the warning hook skips. Test files are skipped without being listed | `["cli/**"]` |
| `project.code_standards.warn_hook` | `false` | Warns about an empty catch, `.catch(() => value)` or `console` in newly written code, and, with the readable code rules on, about history markers in comments, a new file without a header comment and long parameter lists. Never blocks | `true` |
| `project.code_standards.readability.enabled` | `true` | The readable code rules. `false` removes the brief line, the review items and the readability warnings of the hook | `false` |
| `project.code_standards.readability.doc` | `""` | Path and anchor of the project's readability document. Briefs and warnings name it | `"AGENTS.md#readable-code"` |
| `project.code_standards.readability.max_params` | `7` | Upper limit for parameters and for the fields of one input object. Used by briefs, review and the warning hook | `5` |
| `project.code_standards.readability.max_props` | `12` | Upper limit for the props of a screen component (React function component, Vue `defineProps`). Used by briefs, review and the warning hook | `15` |
| `project.code_standards.readability.review_tasks` | `3` | Upper limit of tasks in the fresh-eyes check (1 to this value) | `2` |
| `project.code_standards.readability.fresh_eyes_review` | `true` | The check of a large change is done adversarially in a separate context (`lanekeeper:design-adversary`) | `false` |
| `project.docs_search.search` | `""` | Command that searches the project's document index; `{query}` is replaced by the question. `{wiki_index}` becomes the path of the wiki skill's indexer installed on this machine. The feature is on only when this is set: implementation, fix and return briefs then get the line "search first with this command for questions about documents, design and operations", and the session start context gets one line | `"pnpm -s wiki:search \"{query}\" --limit 5"` |
| `project.docs_search.read` | `""` | Command that reads one document from the index; `{id}` is replaced by the index ID | `"pnpm -s wiki:read {id}"` |
| `project.docs_search.backlinks` | `""` | Command that lists the documents pointing to one document; `{id}` is replaced by the index ID | `"pnpm -s wiki:backlinks {id}"` |
| `project.docs_search.build` | `""` | Command that builds the document index again. The index is not committed | `"node {wiki_index} build"` |
| `project.docs_search.rebuild` | `"gate"` | When to rebuild the index. With `gate` and a `build` command, the gate kind `docs-index` appears and runs before the gate; with `manual` it is run by hand | `"manual"` |
| `project.docs_search.mcp_server` | `""` | Name of an MCP server that opens the same index (its key in `.mcp.json`) | `"wiki"` |
| `project.docs_search.sources` | `""` | What the index covers, quoted as written in briefs and the session start context | `"design docs, runbooks, the e2e ledger"` |
| `project.docs_search.stale_marker` | `""` | Marker on a result that may be out of date. Briefs say to check such a result against the source and the code | `"[stale-candidate]"` |
| `project.docs_search.skill` | `"wook-skills:project-wiki"` | Name of a skill with the full search steps. Briefs and the session start context name it; an empty value leaves it out | `""` |
| `project.dispatch.brief` | `"deny"` | Brief check: `deny` blocks, `warn` only shows a hint, `off` skips it | `"warn"` |
| `project.dispatch.exempt_agents` | `["fork","claude-code-guide","statusline-setup"]` | Agent types that skip the brief check | `["fork"]` |
| `project.waves.stale_min` | `20` | A running lane with no activity for this many minutes counts as stopped | `40` |
| `project.numbers` | `{}` | Number reservation series. Each has `dir`, `pattern`, `width`, `start` | see below |

```json
"numbers": { "migration": { "dir": "db/migrations", "pattern": "^(\\d+)_", "width": 3, "start": 1 } }
```

`lanekeeper-number reserve migration --lane l3` returns a number above the files in the folder and the live reservations.

**Review, integration and explanations**

| Key | Default | Meaning | Example |
|---|---|---|---|
| `project.review.guards` | `[]` | Commands run by review item 3. Entries have `name`, `command` | `[{"name":"lint","command":"npm run lint"}]` |
| `project.review.report_fields` | `["head","tests","remaining"]` | Items a lane report must have | `["head","tests"]` |
| `project.dsverify.verdict_command` | `""` | Verdict command run in the lane worktree by review item 10 (UI result). It prints one JSON object `{ uiChanged, status, reasons, command }` on stdout. Empty skips item 10 | `"pnpm -s dsverify:verdict --json"` |
| `project.integrate.rules` | see below | Conflict classes. Entries have `glob` and `kind` (`ledger` · `union` · `generated` · `code`). The first matching rule wins | `[{"glob":"**/*.snap","kind":"generated"}]` |
| `project.integrate.regenerate` | `[]` | Commands that rebuild generated files after a conflict. Entries have `name`, `command`, `glob` | `[{"name":"lock","command":"npm install","glob":"**/package-lock.json"}]` |
| `project.integrate.guards` | `[]` | Commands run on the merged tree. Any failure rolls the merge back | `[{"name":"typecheck","command":"npm run typecheck"}]` |
| `project.explain.links` | `[]` | Training material shown by `lanekeeper-explain links`. Entries have `title`, `href` | `[{"title":"Team guide","href":"docs/guide.md"}]` |

The default `project.integrate.rules` are seven rules. `**/*.cases.json` and `**/defect-register.json` are ledgers (`ledger`), `**/hooks/hooks.json` is a registration file (`union`), and `**/*.xlsx`, `**/package-lock.json`, `**/pnpm-lock.yaml` and `**/yarn.lock` are generated (`generated`). A file no rule matches counts as code.

## 5. Examples

**Project (`.lanekeeper/config.json`)**

```json
{
  "version": 1,
  "project_kind": "web-ui",
  "gate": { "command": "npm test", "verify_all": "", "append_checks": [] },
  "git": { "protected_branches": ["develop"] },
  "style": { "map": [
    { "glob": "src/**/*.{tsx,vue}", "style": "haeyo" },
    { "glob": "docs/**/*.md", "style": "report" }
  ] },
  "worktree": { "setup": "npm ci" },
  "slots": { "heavy": ["^make all$"] },
  "machine": { "lanes": { "max": 2 } }
}
```

**Quality suites (`quality` in `.lanekeeper/config.json`)**

An example for a pnpm monorepo with unit tests, a test database, gate steps, e2e, UI stability and usability. The full file is [examples/quality-config.json](../../examples/quality-config.json) in the plugin.

```json
"quality": {
  "suites": {
    "unit": { "command": "pnpm -r --workspace-concurrency=1 test", "parser": "vitest-log" },
    "gate": { "category": "gate", "steps": [{ "name": "docs", "cmd": "pnpm docs:check" }, { "name": "lint", "cmd": "pnpm -r lint" }] },
    "e2e": { "category": "e2e", "command": "pnpm e2e --reporter=list,json", "parser": "playwright", "slot": "heavy,browser", "env": { "PLAYWRIGHT_JSON_OUTPUT_NAME": "{file}" } },
    "usability": { "category": "usability", "stale_paths": ["apps/**"] }
  },
  "ship": { "requires": ["unit", "gate", "e2e", "usability"] }
}
```

**Release gates (`release` in `.lanekeeper/config.json`)**

A security check and static analysis as gates to pass before shipping. The SonarQube gate asks the server for the project's quality gate status, and the Semgrep gate fails on any finding. When the project has one command that runs all its checks, one gate is enough: a project `acme-studio` sets only `security` = `pnpm security:release-check`, and that command also judges the SonarQube and Semgrep results ([examples/acme-config.json](../../examples/acme-config.json)). Two tools can also share one gate, for example `"name": "static-analysis"` with both commands joined by `&&`. The full file is [examples/static-analysis-gates.json](../../examples/static-analysis-gates.json) in the plugin.

```json
"release": {
  "gates": [
    { "name": "security", "command": "pnpm security:release-check", "required": true },
    { "name": "sonarqube", "command": "curl -fsS -u \"$SONAR_TOKEN:\" \"$SONAR_HOST_URL/api/qualitygates/project_status?projectKey=<key>\" | jq -e '.projectStatus.status==\"OK\"'", "required": true },
    { "name": "semgrep", "command": "semgrep scan --config p/owasp-top-ten --error --metrics=off", "required": true }
  ],
  "tag_patterns": ["v*"]
}
```

`lanekeeper-test-report gates-pass` runs every gate that has not passed on the current commit and writes a stamp for each pass. `--name semgrep` runs only that gate. When a gate blocks, the message names it and gives this command.

**Machine (`~/.lanekeeper/machine.json`)**

```json
{
  "version": 1,
  "lanes": { "max": 6 },
  "load": { "max": 16 },
  "slots": { "guard": "deny" },
  "ports": {
    "protected": [
      { "name": "my-api", "port": 8080, "project": "*", "note": "dev server I keep running" }
    ]
  }
}
```

With both files in place, `machine.lanes.max` is 2 by the cap rule, because the project's 2 is smaller than the machine file's 6.

**Personal (`~/.lanekeeper/personal.json`)**

```json
{
  "version": 1,
  "language": "en",
  "report": { "chat_detail": "detailed", "viewer": "remote" },
  "auto_retry": { "enabled": false, "permission_mode": "default" },
  "paths": { "scratch_root": "~/.lanekeeper-scratch/{project}" }
}
```

## 6. Environment variables

| Variable | Meaning |
|---|---|
| `LANEKEEPER_HOME` | Folder of the personal and machine settings (default `~/.lanekeeper`) |
| `LANEKEEPER_PROJECT_DIR` | Sets the project root directly |
| `LANEKEEPER_CODEGRAPH` | `off` turns off every codegraph feature. A path selects that executable |
| `LANEKEEPER_SLOT_HELD` | Set by `lanekeeper-slot` for the command it runs. Do not set it yourself |
| `LANEKEEPER_LOAD_FAKE` | A number used in place of the load average. For tests; leave it unset |
| `LANEKEEPER_LANE`, `LANEKEEPER_PORT_<name>` | Lane name and ports passed to the `project.worktree.setup` command |
