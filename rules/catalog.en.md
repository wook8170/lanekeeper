# Rule catalog

The rules the plugin keeps, each with its reason, where it is enforced and what to do when blocked. A lane is a piece of work one subagent carries out on its own, with its own branch and its own folder (worktree). A wave is a set of lanes that run together and are merged at once. The controller is the main session that reviews lane results and merges them into the integration branch. The owner is the person who manages the repository, and the gate is the full verification command run before merging. This file is generated with `lanekeeper-rules render --write`; do not edit it by hand.

## Git and branches

### Lanes commit only to their own branch (`lane-own-branch`)

A lane commits only to its own lane branch. It does not push, switch branches or merge into the integration branch.

- Why: When several lanes commit to one branch, they overwrite each other's changes. Nobody can tell which lane changed what.
- Enforced in: `hooks/scripts/safety/git-guard.mjs`
- If blocked: Go back to your lane branch and commit there. If you need the latest integration work, merge the integration branch into your branch. The controller lands your work on the integration branch.

### No force push (`no-force-push`)

Force pushes and whole-repository pushes (--all, --mirror) are not allowed for anyone.

- Why: A force push erases other people's commits. A whole-repository push also sends the protected branches.
- Enforced in: `hooks/scripts/safety/git-guard.mjs`
- If blocked: Push one named branch with a normal push. If history must be rewritten, ask the repository owner.

### Protected branches need the owner's grant (`protected-branch-owner-grant`)

Landing work on a protected branch such as main needs the owner's grant. A grant can be used once, within a time limit, and only for the commit named when it was given. A merge or push works only on the named destination, and a commit only for what was staged when the grant was given. A line with two or more changes is refused.

- Why: Every piece of work builds on the protected branches. If an agent lands work by itself, unreviewed changes become the base for everyone.
- Enforced in: `hooks/scripts/safety/git-guard.mjs`, `skills/approve/SKILL.md`, `hooks/scripts/safety/approve.mjs`, `bin/lanekeeper-grant`
- If blocked: Run the `lanekeeper-grant` line the block message gives, alone on one line in the main session, to raise a dialog. The owner only presses allow. With a gate command set, the same commit has to pass the gate first, or no dialog opens. If the grant has expired, get a new one.

### No merging while the gate runs (`gate-lock`)

Nothing is merged while the gate is running.

- Why: If the code changes during a gate run, nobody can tell which commit the result belongs to.
- Enforced in: `hooks/scripts/safety/git-guard.mjs`, `bin/lanekeeper-test-report`
- If blocked: Try again after the gate finishes. If the gate has stopped and only its lock is left, run `lanekeeper-reap --gate-lock` alone on one line in the main session to raise a dialog.

### Destructive git commands need confirmation (`no-destructive-git`)

Git commands that delete uncommitted changes or unmerged commits (reset --hard, clean -f, branch -D, an unnamed stash) do not run without confirmation.

- Why: Deleted changes cannot be recovered. An unnamed stash shares one list with other sessions, so it can take or drop someone else's changes.
- Enforced in: `hooks/scripts/safety/git-guard.mjs`
- If blocked: Keep the changes in a temporary commit first. If they really must go, check the target and approve the prompt. If you need a stash, give it a unique name.

### Feature branch push follows the setting (`feature-push-ask`)

Pushing a feature branch asks for confirmation or is blocked, as the project setting says.

- Why: A branch on the remote is visible to other people. The project decides whether agents may push.
- Enforced in: `hooks/scripts/safety/git-guard.mjs`, setting `project.git.feature_push`
- If blocked: Approve the prompt when it asks. When it is blocked, ask the owner to push or change `project.git.feature_push`.

### Lanes do not merge pull requests (`no-lane-pr-merge`)

A lane does not merge pull requests.

- Why: The controller merges after the review is done.
- Enforced in: `hooks/scripts/safety/pretool.mjs`
- If blocked: Leave the merge to the controller and put the PR number and state in your report.

### Lane commits follow the project policy (`lane-commit-policy`)

With `project.lanes.commit` set to `on-instruction`, a lane commits only when its brief allows it (`commit=allowed` in the marker or a "commit allowed" line). Without that, a commit needs confirmation first. The default `allowed` keeps commits to the lane's own branch as they are.

- Why: Some projects keep unreviewed changes in the working tree, uncommitted. When a lane commits without an instruction, the controller cannot tell reviewed and unreviewed states apart.
- Enforced in: `hooks/scripts/safety/git-guard.mjs`, `hooks/scripts/checkpoint/checkpoint.mjs`, setting `project.lanes.commit`
- If blocked: Do not commit; leave the changes in the working tree and report. When a commit is needed, the main session adds `commit=allowed` to the brief marker and dispatches again.

## Processes and environment

### Stop processes by PID only (`no-pattern-kill`)

Processes are not stopped by name or pattern. A lane stops only the processes it started, by PID. A process that holds a protected port is never stopped.

- Why: A pattern also stops servers that other jobs started. When the owner's server goes down, the owner's work stops too.
- Enforced in: `hooks/scripts/safety/kill-guard.mjs`
- If blocked: Find the PID with `lsof -i :<port>` or your own run record and stop only that process. Ask the owner about anything on a protected port.

### Lanes use their assigned ports (`lane-ports`)

A lane uses only the ports assigned to it. Ports come from `lanekeeper-port`.

- Why: When two lanes use one port, one server does not start. A lane may also check another lane's server and take it for its own.
- Enforced in: `bin/lanekeeper-port`, `lib/ports.mjs`
- If blocked: Lease ports with `lanekeeper-port lease --lane <lane>` and start the server on them. On a clash, see who holds the port with `lanekeeper-port list`.

### Browsers run without a window (`headless-browser`)

Browsers run only in headless mode, with no window.

- Why: A window takes the input focus from the screen the user is working on and interrupts their work.
- Enforced in: `hooks/scripts/safety/browser-guard.mjs`
- If blocked: Add `--headless=new` to the command or use a headless tool. Open a window only when the owner asks for it.

### Heavy runs go through a slot (`heavy-runs-in-slots`)

Full test runs, full builds, package installs and browser runs are wrapped in `lanekeeper-slot`.

- Why: When heavy runs overlap across lanes, the machine slows down. Tests then fail on time-outs even when nothing is broken.
- Enforced in: `hooks/scripts/slots/slot-guard.mjs`, `bin/lanekeeper-slot`, setting `machine.slots`
- If blocked: Run the same command as `lanekeeper-slot -- <command>`. When no slot is free, it waits its turn.

## File and command safety

### Commands must be readable before they run (`resolvable-commands`)

A command whose name or target is built from a variable or a command substitution is blocked.

- Why: When the target is known only at run time, the other safety rules cannot check the command.
- Enforced in: `hooks/scripts/safety/shell.mjs`, `hooks/scripts/safety/git-guard.mjs`, `hooks/scripts/safety/kill-guard.mjs`
- If blocked: Write the real value instead of the variable and run it again. If the value is long, print it first, check it, then use it as is.

### Recursive delete only inside the project (`rm-inside-project`)

Recursive deletion (`rm -r`) is used only on checked paths inside the project folder.

- Why: Deleting the home folder, a system folder or the git folder cannot be undone. A path built from a variable deletes the whole parent folder when the variable is empty.
- Enforced in: `hooks/scripts/safety/destructive.mjs`
- If blocked: Write the real path and run the command again. Ask the owner about paths outside the project.

### Agents do not edit protected paths or settings (`protected-paths`)

Agents do not write protected paths, Lanekeeper state files or Lanekeeper settings files.

- Why: If an agent could edit the grant file or the settings, it could switch the safety rules off by itself.
- Enforced in: `hooks/scripts/safety/paths.mjs`, setting `project.protected_paths`
- If blocked: Change state files only with the `lanekeeper-*` commands. Settings are changed by the owner or with the owner's approval.

### Only a person can grant (`human-only-approve`)

`/lanekeeper:approve` works only when a person types it in the prompt. A grant on a protected branch, accepting a weakened result and clearing a gate lock can also be allowed by a person in a dialog raised from the main session.

- Why: If an agent could create its own grant, the owner's grant would mean nothing.
- Enforced in: `hooks/scripts/safety/approve.mjs`, `hooks/scripts/safety/owner-dialog.mjs`, `skills/approve/SKILL.md`
- If blocked: Tell the owner which action needs a grant. The main session first runs the matching command, such as `lanekeeper-grant`, alone on one line to raise a dialog. If that is not possible, ask the owner to type it. A lane reports the request to the main session.

### Blocked when the check cannot decide (`safety-fails-closed`)

When a safety check cannot decide, or a settings file has an error, the call is blocked. When the safety hook, the dispatch guard, the ship gate hook or the final verification hook itself fails to run or times out, Claude Code blocks the call (`onFailure: block`).

- Why: Letting an unchecked command through switches the safety rules off exactly when they are needed.
- Enforced in: `hooks/scripts/safety/pretool.mjs`, `hooks/scripts/safety/context.mjs`, `hooks/hooks.json`
- If blocked: Run `/lanekeeper:doctor` to find the file and key with the error and fix it. Then check again with `lanekeeper-config validate`.

### Test data stays off protected data (`protected-data`)

Commands that write to a database file, database port or container listed in `project.protected_data` are blocked for lanes and need confirmation in the main session. When it cannot be told whether a command writes, it needs confirmation. Read-only queries pass.

- Why: Rows or images made during a test that end up in the owner's or the production database are hard to undo, and real data can no longer be told apart from test data.
- Enforced in: `hooks/scripts/safety/data-guard.mjs`, `hooks/scripts/safety/pretool.mjs`, setting `project.protected_data`
- If blocked: Run against the lane's own test database (assigned port, own container or test file). A read-only query passes when the SELECT is written directly after `-c` or `-e`.

## Models and briefs

### The model fits the task type (`model-routing`)

A subagent runs on the model set for its task type. Denied models, models outside the fallback order and models below the minimum level are not used.

- Why: Tasks need different levels of judgement. Design or review on a lower-level model misses defects that cost more to fix later. Adversarial review tries the highest grade in its chain first (opus by default) and picks a model other than the implementer's when one is left.
- Enforced in: `hooks/scripts/dispatch/dispatch-guard.mjs`, `bin/lanekeeper-route`, setting `routing`
- If blocked: Run again with the model that `lanekeeper-route resolve <task type>` names. If the usage limit leaves no allowed model, do not go below the minimum level; wait until the limit resets.

### Review uses a different model (`implementer-verifier-differ`)

Review and adversarial checks run on a model different from the one that implemented the work. If no other model is available, run the same model in a fresh conversation and say so in the report.

- Why: A model that re-checks its own output tends to repeat the same mistake.
- Enforced in: `hooks/scripts/dispatch/dispatch-guard.mjs`, `bin/lanekeeper-route`
- If blocked: See which model is allowed with `lanekeeper-route explain <task type> --implementer <model>` and run that model.

### Lanes start from a brief (`brief-required`)

A lane starts from a written brief. The brief has the marker and the required sections: goal, scope, do-not, tests, report and commit.

- Why: Spoken instructions lose the scope and the prohibitions. The lane then edits other lanes' files or leaves no report.
- Enforced in: `hooks/scripts/dispatch/dispatch-guard.mjs`, `bin/lanekeeper-check`, `templates/briefs/ko/impl.md`, setting `dispatch.brief`
- If blocked: See what is missing with `lanekeeper-check brief <file>`. Fill it in from the forms in `templates/briefs/` and start again.

### A cap on lanes at the same time (`lane-cap`)

The number of lanes running at the same time stays within the cap (3 by default).

- Why: Too many lanes raise the machine load, and tests fail on time-outs. The controller's review also falls behind.
- Enforced in: `hooks/scripts/dispatch/dispatch-guard.mjs`, `bin/lanekeeper-worktree`, setting `machine.lanes.max`
- If blocked: Land finished lanes and clean up their worktrees before opening a new one. See the running lanes with `/lanekeeper:lanes`.

### Lanes follow the load tiers (`load-tiers`)

At or above the light-only threshold of the 1-minute load, no new lane starts for a task type with heavy runs (tests, builds, installs). At or above the hold-new-lanes threshold, no new lane starts. At or above the stop-heavy threshold, heavy runs of verifier lanes stop first. Runs that already hold a slot are not stopped.

- Why: Starting more lanes on a loaded machine makes every lane's tests time out. Lanes without heavy runs, such as design, review and docs, add little load, so they can still start in the middle tier. Verification can wait for the executors without changing its result.
- Enforced in: `hooks/scripts/dispatch/dispatch-guard.mjs`, `hooks/scripts/slots/slot-guard.mjs`, `hooks/scripts/load/check.mjs`, `bin/lanekeeper-slot`, setting `machine.load.tiers`, setting `routing.tasks.*.weight`
- If blocked: Check the load and orphan processes with `lanekeeper-slot check`. List processes left in deleted lane folders with `lanekeeper-slot reap --orphans`, and after checking stop exactly those PIDs with `--kill`. In the light-only tier start only light task types (`weight: light`) and dispatch the rest once the load drops.

### Lanes run only their own tests (`lane-test-scope`)

A lane runs only the test files it wrote or changed. The controller runs the full suite and the all-package checks once.

- Why: When every lane runs the full suite, the load stacks up and tests time out. Time also goes into producing the same result several times.
- Enforced in: `templates/briefs/ko/impl.md`, `hooks/scripts/dispatch/dispatch-guard.mjs`, `hooks/scripts/slots/slot-guard.mjs`
- If blocked: Run only those files, as the brief's test rules say. If you think the full suite is needed, write it in the report for the controller.

### Report in a file and in the reply (`report-twice`)

A lane writes its report to a file and returns the same content in its final reply. It leaves an interim note after each large item.

- Why: The results must survive an empty reply or an interrupted run.
- Enforced in: `templates/briefs/ko/impl.md`, `hooks/scripts/dispatch/dispatch-guard.mjs`
- If blocked: Write what you have so far to the report path in the brief and add a summary to the reply.

### Check the base commit (`base-commit`)

At the start, a lane checks that the current commit of its worktree is the base commit in the brief. If not, it reports before working.

- Why: Working from an old base fixes problems that are already fixed, or makes merge conflicts larger.
- Enforced in: `templates/briefs/ko/impl.md`, `hooks/scripts/dispatch/dispatch-guard.mjs`
- If blocked: Compare `git log -1` with the brief. If they differ, merge the integration branch first or tell the controller.

## Sessions and handoff

### Hand over through progress.md (`progress-handoff`)

When a session starts, read `progress.md` from start to end. Rewrite the file whole at the end of each unit of work. It holds only the current state (300 lines or fewer by default). Finished content is appended to `docs/progress-archive/progress-<YYYY-MM>.md`.

- Why: A new session that does not know the earlier conversation picks up from `progress.md` alone. If the file is out of date, finished work is done again or work in progress is missed. If old records pile up, the file grows until a new session reads only the beginning and misses the current state.
- Enforced in: `hooks/scripts/handoff/session-start.mjs`, `hooks/scripts/handoff/stop-guard.mjs`, `skills/pickup/SKILL.md`, `bin/lanekeeper-waves`, setting `personal.handoff`
- If blocked: Append the finished content to the archive (`lanekeeper-waves handoff archive "<summary>"` appends the whole current file). Then write goals and owner decisions, branches and servers, in progress, next steps, waiting for answers, system notes and resume commands into `progress.md` anew, and commit both files together. If the file has already grown too long, move it whole with `lanekeeper-waves handoff migrate` and then write it anew.

### Commit the record after each wave (`wave-checkpoint`)

When a wave ends, commit the progress record and tell the user to clear the conversation with `/clear`. The work-in-progress commit on a lane branch (checkpoint) follows the lane commit policy (`project.lanes.commit`).

- Why: A long conversation hits the usage limit and the session stops. A record written early lets a new session continue from any point.
- Enforced in: `hooks/scripts/checkpoint/checkpoint.mjs`, `skills/resume/SKILL.md`, setting `project.lanes.commit`
- If blocked: Build the resume report with `/lanekeeper:resume` and clear the stale items first.

### Act at each usage stage (`token-stages`)

When usage reaches 90%, 95% and 99%, follow the stage instructions. Usage is the higher of the official five-hour and seven-day figures, with an estimate of the local use since they were fetched. At 90%, make the units of work smaller. At 95%, write a handoff after every wave. At 99%, write the last handoff and wait.

- Why: Stopping suddenly at the limit loses work that was not recorded.
- Enforced in: `hooks/scripts/token-guard/check.mjs`, `skills/token-guard/SKILL.md`, setting `personal.token_guard`
- If blocked: When the notice appears, finish the current step and update `progress.md`. Change the thresholds with `/lanekeeper:token-guard`.

### Automatic resume uses the default permissions (`auto-retry-default-permission`)

A session stopped by a usage limit is resumed automatically only in the default permission mode.

- Why: If a session nobody is watching skips the permission prompts, risky actions can run without a check.
- Enforced in: `hooks/scripts/auto-retry/detect.mjs`, `skills/auto-retry/SKILL.md`, setting `personal.auto_retry.permission_mode`
- If blocked: See the schedule with `/lanekeeper:auto-retry status`. Raising the mode needs the user to go through the risk confirmation themselves.

### Terse mode keeps the evidence (`terse-mode`)

Terse mode reduces output and tool calls. It does not reduce verification evidence or the final report.

- Why: Terse mode is for saving tokens. It does not allow reporting results that were not checked.
- Enforced in: `hooks/scripts/terse/session-start.mjs`, `skills/terse/SKILL.md`, `rules/terse.ko.md`
- If blocked: Turn it off with `/lanekeeper:terse off`.

### Output follows the language setting (`output-language`)

With `personal.language` set to `ko` or `en`, every output the user sees is written in that language and every subagent brief states the report language. Code, paths and commands stay as they are.

- Why: When a subagent reports in another language, the main session has to rewrite it, and figures and evidence drop out on the way.
- Enforced in: `hooks/scripts/rules/session-start.mjs`, `rules/language.ko.md`, setting `personal.session_rules.language`
- If blocked: Rewrite output in the set language. To turn this guidance off, set `personal.session_rules.language` to `false`.

### Artifacts for a remote viewer (`remote-viewer`)

With `personal.report.viewer` set to `remote`, results are never pointed to with `localhost` addresses, local paths or local file attachments. Anything to show is published as an artifact, images are embedded as base64 `data:` URIs and captures are taken at 2x.

- Why: A user on another device cannot open this machine's addresses or files. A 1x capture blurs the text, so screen differences cannot be checked by eye.
- Enforced in: `hooks/scripts/rules/session-start.mjs`, `rules/remote-viewer.ko.md`, `bin/lanekeeper-art`, setting `personal.report.viewer`, setting `personal.session_rules.remote`
- If blocked: Build the HTML with the images inside using `lanekeeper-art report`, publish it as an artifact and give the link. Update it by publishing from the same file path.

### Report implemented and deployed apart (`report-accuracy`)

Reports keep "implemented" apart from "merged and deployed". After a merge, the affected servers are restarted or resynced before saying the change is live. Before fixing, the app and variant actually running are checked.

- Why: When only the code changed and the server still runs the old code, the user sees the unfixed screen. Fixing a different variant spends the time and leaves the problem in place.
- Enforced in: `hooks/scripts/rules/session-start.mjs`, `rules/conduct.ko.md`, setting `personal.session_rules.conduct`
- If blocked: State implementation, merge, deployment and restart separately in the report. Keep the servers in `machine.servers` and check their response after a restart.

### Ask when unclear, answer repeats first (`communication`)

A request that could mean a code or docs change or an operational action is asked about once. A repeated question is answered before any other work. Chat replies carry the evidence and figures themselves.

- Why: Taking an operational request as a code change produces edits nobody asked for. A repeated question means the earlier answer did not get through.
- Enforced in: `hooks/scripts/rules/session-start.mjs`, `rules/conduct.ko.md`, setting `personal.report.chat_detail`, setting `personal.session_rules.conduct`
- If blocked: When asking back, narrow it to two or three options. Answer a repeated question with a one-line conclusion first.

## Quality and documents

### Tests change with the feature (`tests-with-change`)

When a feature is added, changed or removed, its tests are updated in the same change. A defect that cannot be fixed now is marked pending and recorded, without lowering the test.

- Why: A change without tests, a test that still checks a removed feature and an expectation that differs from the behavior all cause trouble in the next change.
- Enforced in: `templates/briefs/ko/impl.md`, `bin/lanekeeper-defects`, `bin/lanekeeper-cases`
- If blocked: Update the tests as the brief's test rules say. Record a defect you cannot fix with `lanekeeper-defects add`.

### Test results saved as a workbook (`test-results-workbook`)

Test results are saved as a workbook and committed. A report cannot be closed without it.

- Why: "It passed" alone cannot show later what was checked and how many cases ran.
- Enforced in: `bin/lanekeeper-test-report`, `bin/lanekeeper-check`, `skills/test-report/SKILL.md`
- If blocked: Create the workbook with `/lanekeeper:test-report` and check it with `lanekeeper-check test-results`.

### Design review reaches high 0 before implementation (`design-adversarial-review`)

When a design document is ready, a reviewer from a different context than its author (a strong model, read-only) reviews it adversarially before implementation. The reviewer checks the code the design cites, sorts findings into high, medium and low with `path:line` evidence and a direction for the fix, and ends with the line "high N". The design is revised in numbered revisions (rev 2, rev 3 …); each marks its changed paragraphs and carries a reconciliation table (finding → accepted or not → where applied, with the reason when not), and is reviewed again. A revision that only fixes high findings may be re-reviewed on those findings plus its new risks. Implementation starts at high 0. Owner decisions are collected and confirmed separately. Screen designs and mockups are checked on the nine axes of the adversarial UX check. After implementation, one more adversarial review reads the code and checks the design's invariants.

- Why: A design that reads well still causes rework when it disagrees with the code it cites. Its author rarely questions their own assumptions.
- Enforced in: `skills/design-adversarial/SKILL.md`, `skills/work/SKILL.md`
- If blocked: Run `/lanekeeper:design-adversarial`, fix the high findings in a new revision and review again. Write the reason for each finding not accepted in the reconciliation table.

### Required checks pass before ship verification (`ship-precheck`)

Ship verification starts only after every required verification (unit, integration, gate, e2e, UI stability, usability and so on) passed on the current commit. A missing result, a result of another commit or a failed one is run again until it passes. A result with fewer tests, more skipped or fixme tests, or a looser threshold than the previous passed result does not count as a pass. For a product with screens, right before the ship verdict a checker from a different context than the implementer checks the screens the version changed: a persona's real tasks done end to end, headless in an isolated stack, with 2x captures, on all nine axes (logic errors, information consistency, user context, flow context, a first-time user getting lost, the next action, a way out of errors, accessibility with narrow width and dark theme, design system visual comparison). An open blocker or high finding stops the ship; findings that change a screen are confirmed by the owner before they are fixed. Then the ship verdict (verifying-production-readiness) runs.

- Why: A ship decision has to rest on the real test results of that commit. An old result, or a pass obtained by removing tests, is no ground for the decision. Lane tests and the design lint baseline do not catch wording a first-time user misreads, a dead end, or visual violations such as touching spacing and tight line height.
- Enforced in: `hooks/scripts/quality/ship-gate.mjs`, `bin/lanekeeper-quality`, `skills/ship-verify/SKILL.md`, `skills/quality-ux-adversarial/SKILL.md`
- If blocked: Run `/lanekeeper:ship-verify`. `lanekeeper-quality precheck --run` runs every missing, stale or failed verification. Fix the cause of a failure and run it again. When a weakening is intended, the repository owner accepts it by typing `/lanekeeper:approve accept-quality <kind> --reason why` in the prompt.

### Release gates pass before shipping (`release-security-gate`)

Every required gate listed in `release.gates` (for example a security check, SonarQube or Semgrep) needs a pass stamp on the commit being shipped. It is checked when ship verification starts, on merges and pushes to protected branches, and on release tag pushes. A missing stamp, or one from another commit or another command, blocks, and only those gates are named. A required gate with an empty command also blocks. A gate that is not required only warns. With a required gate, `git push --tags` is refused and tags are pushed by name. The older `release.security_check` is read as the required gate `security`.

- Why: Security checks and static analysis ran only when someone remembered to run them, so versions reached the ship stage without them. Tying a pass stamp per gate to the shipped commit means no check can be skipped. A gate that already passed is not run again, so the same check is not repeated on the same commit.
- Enforced in: `hooks/scripts/quality/ship-gate.mjs`, `hooks/scripts/safety/git-guard.mjs`, `hooks/scripts/safety/owner-dialog.mjs`, `bin/lanekeeper-test-report`
- If blocked: In a working folder that has the commit to ship checked out, run the command the message names (`lanekeeper-test-report gates-pass --name <gate>`). `lanekeeper-test-report gates-pass` without a name runs only the gates that have not passed yet. If one fails, fix what it reports and run it again. If a command is empty, fill that gate's `command` in `release.gates` of `.lanekeeper/config.json`.

### Ship final verification in a fixed order (`final-verify-order`)

A ship final verification starts with a lock from `lanekeeper-final-verify start` and then runs six steps in order: 1 precheck report only, 2 full e2e to find defects, 3 repair, 4 code freeze, 5 gate, unit and DB tests once on the freeze commit, 6 docs and version bump. A step is not recorded before the steps ahead of it are done. When product code (`final_verify.product_paths`) changes after the freeze, `refreeze` moves the freeze and step 5 runs again. While the lock exists, a lane that is not on the allowed list runs no full test suite, build, install, e2e or browser, and does not start or stop test stacks. Only the owner session runs the commands that change the lock (`freeze`, `refreeze`, `allow`, `end`), and nobody edits the lock file by hand.

- Why: While the unit and DB tests ran, an e2e run at the same time found product defects, and their fixes were merged after the tests. The results then no longer matched the commit to ship, so the gate, unit and DB tests ran again. A next-version lane also stopped its isolated test stack and took the final e2e stack down with it. Separating the defect hunt from the last check, with a code freeze between them, lets the heavy checks run once.
- Enforced in: `hooks/scripts/final-verify/guard.mjs`, `bin/lanekeeper-final-verify`, setting `project.final_verify.guard`
- If blocked: When blocked, check the progress with `lanekeeper-final-verify status` and do only light work until the verification ends. If this lane must take part, ask the owner session; only the owner session can add a lane with `allow`. When a message says the lock file is broken, the owner session checks the file, removes it with `end --force --reason <why>` and starts again. When a note says product code changed after the freeze, check what it says to run again, then `lanekeeper-final-verify refreeze --reason <why>` and run steps 5 and 6 again.

### Reserve numbers first (`number-reservation`)

Numbered files (database migration scripts, decision records and so on) get their number reserved before they are created.

- Why: If parallel lanes use the same number, the merge conflicts and the numbers must be reassigned.
- Enforced in: `bin/lanekeeper-number`, `lib/numbers.mjs`, setting `project.numbers`
- If blocked: Take a number with `lanekeeper-number reserve <series> --lane <lane>`. If two files already clash, renumber the one created later.

### Remove finished lane worktrees (`worktree-cleanup`)

A finished lane worktree is merged into its target branch and then removed. Before removal, the processes started in it are stopped by PID.

- Why: Processes left in an old worktree keep using the CPU. If work continues in a leftover folder, the handoff record splits in two.
- Enforced in: `bin/lanekeeper-worktree`, `bin/lanekeeper-reap`, `skills/resume/SKILL.md`
- If blocked: See what to clean up with `lanekeeper-reap` and remove the worktree with `lanekeeper-worktree remove <lane>`.

### Owner decisions are written down (`owner-decisions-recorded`)

What the owner decides is kept as a decision record (`docs/decisions/`).

- Why: A decision made only in conversation is unknown to the next session, so the same question is asked again.
- Enforced in: `skills/decide/SKILL.md`, `bin/lanekeeper-decide`, setting `project.paths.decisions`
- If blocked: Use `/lanekeeper:decide` to put the question, get the answer and write the record.

### Writing style per file kind (`style-per-file`)

Documents and screen text use the style set for each file kind (`style.map`). Report-style documents keep no trace of the writing, no hype or metaphors, no unsupported judgments and no developer slang, and pass the three final-check questions.

- Why: Without separate styles for screen text and reports, the text in one product reads inconsistently.
- Enforced in: `skills/writing-style/SKILL.md`, `bin/lanekeeper-style`, `templates/briefs/ko/docs.md`, setting `project.style.map`
- If blocked: See the style of a file with `lanekeeper-style of <file>` and fix the text by the rules from `lanekeeper-style rules <style>`.

### Mockup before a screen structure change (`mockup-first`)

A change to the structure of a screen shows a mockup and gets a decision before it is implemented.

- Why: If the structure is rejected after implementation, the work starts over.
- Enforced in: `hooks/scripts/mockup/mockup-first.mjs`, `bin/lanekeeper-decide`, setting `project.mockup`
- If blocked: Show the mockup as an artifact. Create a decision record with `lanekeeper-decide new <name> --kind mockup --scope <paths>`, record the choice with `lanekeeper-decide answer` and commit it. The record scope must include the files you change.

### Finished work is reported as an artifact (`report-artifact`)

A report made with `/lanekeeper:report` publishes its result as an artifact. A project that keeps test result workbooks also has its newest workbook checked.

- Why: A report given only in words cannot be checked from elsewhere, and its evidence such as captures and figures is not kept.
- Enforced in: `hooks/scripts/report/artifact-check.mjs`, `bin/lanekeeper-art`, `skills/report/SKILL.md`, setting `personal.report.artifact_check`
- If blocked: Publish the report with the artifact tool. If artifacts are not available, build an HTML file with the images inside using `lanekeeper-art report`. To turn this check off, set `personal.report.artifact_check` to `false`.

### Code flow through the code index (`codegraph-first`)

Flow, callers and the impact of a change are checked with the code index (codegraph). Exact line numbers and strings are checked with text search.

- Why: Following callers one text search at a time multiplies the searches. The index lacks line numbers and some call links, so text search is never blocked.
- Enforced in: `hooks/scripts/codegraph/nudge.mjs`, `hooks/scripts/codegraph/session-start.mjs`, setting `project.codegraph.nudge`
- If blocked: When the note appears, ask the same question once with `codegraph_callers` or `codegraph_explore`. To turn the note off, set `project.codegraph.nudge` to `off`.

### No repeat calls on paths without an index (`codegraph-index-first`)

codegraph is not called again for a path that has no index. Every new worktree is queued for indexing when it is created.

- Why: Most index tool errors came from new worktrees that had no index yet. Calling the same path again only added cost.
- Enforced in: `hooks/scripts/codegraph/deadpath.mjs`, `hooks/scripts/codegraph/record.mjs`, `bin/lanekeeper-index`, setting `project.codegraph.auto_index`
- If blocked: Continue with grep and Read. See the indexing progress with `lanekeeper-index status`; once the index exists, calls work again in the same session. Queue a path yourself with `lanekeeper-index add <path>`.

### Text search with rg (`rg-search`)

Recursive text search uses `rg` instead of `grep -r`. Sources with many Korean comments are searched with `rg -a`. Nothing is blocked; a note is added.

- Why: `grep -r` walks node_modules and build output too, so it is slow and the results are mixed. grep takes Korean sources for binary files and leaves out matches.
- Enforced in: `hooks/scripts/codegraph/nudge.mjs`, `lib/search.mjs`, setting `personal.search.rg_hint`
- If blocked: Run the same search with `rg`. When rg is missing, show the user the install command `brew install ripgrep` and install it only after the user agrees. To turn the note off, set `personal.search.rg_hint` to `false`.

### Fix the root cause, not the symptom (`root-cause-fix`)

A symptom is not hidden with a stopgap or a workaround; the root cause is fixed. When it cannot be fixed now, the report says so and why.

- Why: A defect patched over comes back under other conditions, and by then the original cause is harder to find.
- Enforced in: `hooks/scripts/rules/session-start.mjs`, `rules/conduct.ko.md`, setting `personal.session_rules.conduct`
- If blocked: Write a test that reproduces the cause first, then fix until it passes. A defect that cannot be fixed now goes into the defect register (`lanekeeper-defects`).

### No emoji in the product UI (`no-emoji-ui`)

The product UI uses no emoji. Where an icon is needed, an icon resource (SVG and the like) is used.

- Why: Emoji look and size differently on each operating system and font, so the same screen looks different on each device.
- Enforced in: `hooks/scripts/rules/session-start.mjs`, `rules/conduct.ko.md`, setting `personal.session_rules.conduct`
- If blocked: Replace the emoji with the project's icon resource. When the screen structure changes too, start with a mockup.

### Offer codegraph when missing; install on consent (`codegraph-install`)

When codegraph is not installed, the agent does not install it on its own. It shows the user the install command once and installs and initialises it only when the user agrees. Queries in a worktree pass that worktree's path as `projectPath`.

- Why: Following call flow with text search alone multiplies the searches. Without `projectPath` a worktree query returns an empty result.
- Enforced in: `hooks/scripts/codegraph/session-start.mjs`, `rules/codegraph-install.ko.md`, setting `project.codegraph.nudge`
- If blocked: When the user agrees, install with `brew install codegraph` and run `codegraph init .` inside `lanekeeper-slot`. When the user declines or it cannot be installed, go on with `rg` and Read.

## Planned

### Screen words follow the glossary (`glossary-terms`)

Words in screen text follow the project glossary.

- Why: Calling one thing by different names on different screens confuses users.
- Enforced in: not built yet (planned for a later release)
- If blocked: Until the glossary check is added, follow the haeyo rules in `style.map` and the words already used on screen.
