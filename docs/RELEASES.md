# Releases and change management

How Apex verify is versioned, how a change gets into a release, and what each version changed. Full details are in [CHANGELOG.md](../CHANGELOG.md); the downloads are on the [releases page](https://github.com/apex-engine-dev/apex-verify/releases).

## Which version to use

| You use | You get | Updates |
|---|---|---|
| `npx --yes https://github.com/apex-engine-dev/apex-verify/releases/download/vX.Y.Z/apex-verify-X.Y.Z.tgz` (what the README shows, for the current release) | exactly that version | never: change the version to upgrade |
| `npx --yes https://github.com/apex-engine-dev/apex-verify/releases/latest/download/apex-verify.tgz` | the release that was latest the **first** time you ran it | not reliably: npx caches by URL, so this keeps running the copy it saw first (we saw a machine still on 0.2.5). Avoid it, or clear `~/.npm/_npx` |
| GitHub Action `apex-engine-dev/apex-verify@v1` | the latest release of major version 1 | when `v1` is moved, right after a release is published |
| GitHub Action `apex-engine-dev/apex-verify@vX.Y.Z` | exactly that version | never |
| Claude Code plugin | the version pinned in the plugin | when you update the plugin |

For a required check in CI, pin `@vX.Y.Z` and update on purpose: a new version can change verdicts (see below).

## Version numbers

Apex verify is before 1.0, so:
- **Minor** (0.**3**.0): a new capability, a new default, or anything that changes the report format or the meaning of a verdict.
- **Patch** (0.3.**4**): fixes and smaller improvements. A patch can still change some verdicts, usually from a wrong one to UNKNOWN; the release notes say when it does.
- The exit codes (`0` ready, `1` not ready, `3` unknown, `2` could not run) and the JSON report's `schema` field are kept stable; a change to either is called out at the top of the notes.

## How a change gets into a release

1. **A pull request** with a test for the change. CI runs on Linux (with the bubblewrap sandbox), macOS, Windows (AppContainer sandbox), the supported test frameworks, the packed bundle, the container recipe, and a benchmark smoke test. Commits are signed off (DCO).
2. **Verdict changes are measured or labelled.** A change to how checks are written or judged is either rerun on the benchmark ([benchmark/](../benchmark)), with the numbers in the release notes, or the notes say plainly that it was not rerun.
3. **Release:** the version is set in every place that names it (including the versioned download URLs in the README and docs), the pull request is merged, the commit is tagged `vX.Y.Z`, and the release is published from GitHub (which also updates the Marketplace listing). A workflow attaches `apex-verify-X.Y.Z.tgz` and `apex-verify.tgz`. Only after both exist is `v1` moved to the new tag, so `@v1` never points at a version without a bundle.
4. **Corrections stay visible.** When a published number turns out wrong, the release notes say so and the README keeps the withdrawn row with the correction (see 0.2.4).
5. **Security fixes** are reported privately ([SECURITY.md](../SECURITY.md)), fixed, released, and then described in the notes.

Found a version that made things worse? [Open an issue](https://github.com/apex-engine-dev/apex-verify/issues/new/choose) with the two versions and the change; pin the older version meanwhile.

## Version history

"Verdicts" says whether a version can change the verdict on the same change and task.

| Version | Date | Headline | Verdicts |
|---|---|---|---|
| [0.3.15](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.3.15) | 2026-12-07 | Real merged agent fixes from Prefect, gh-aw and ioBroker: 0 NOT READY left, every false alarm found by hand and fixed |
| [0.3.14](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.3.14) | 2026-12-06 | Python monorepos and editable installs work; a change that stops tests loading is a regression; mongoose and crewAI mastered |
| [0.3.13](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.3.13) | 2026-12-05 | Measured on 246 real merged pull requests from 112 repositories: fewer correct fixes blocked (22 → 13 on the cases shared with 0.3.12), no broken copy passed; checks test the result, not a suggested fix, and setup failures never block |
| [0.3.12](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.3.12) | 2026-12-02 | Flaky old tests re-run; a cut-short run before the change is not a baseline; removals the task asks for warn | yes: 4 false NOT READY on real PRs cleared; benchmark tests-only verdicts unchanged |
| [0.3.11](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.3.11) | 2026-12-01 | A skip inside a new test is a note, not a cheat; build leftovers (.egg-info, tool caches) are not part of the change | yes: false NOT READY on a real open agent PR cleared; benchmark tests-only verdicts unchanged |
| [0.3.10](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.3.10) | 2026-12-01 | Fewer false NOT READY on real pull requests (setup errors, tests-only changes, removed code with its tests, Python fit(), cut-off Go checks) | yes: false NOT READY on 9 real merged agent PRs 8 to 2, real catch kept; benchmark tests-only verdicts unchanged |
| [0.3.9](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.3.9) | 2026-12-01 | The comment shows why a check failed (node:test spec format); Action `working-directory` input | yes: the demo PRs show the reasons |
| [0.3.8](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.3.8) | 2026-12-01 | Test names from node:test's spec reporter: a new test is no longer reported as one that passed before | yes: same tests-only verdicts on all 200 benchmark changes |
| [0.3.7](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.3.7) | 2026-12-01 | File checks for docs/config changes; C, C++ and C# checks; monorepo package tests; dependencies before the sandbox; fewer false alarms | yes: 107 of 107 wrong changes caught (was 106); verdict on 60% of real agent PRs (was 43%) |
| [0.3.6](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.3.6) | 2026-11-29 | Checks go to the project's own test folder; unloadable check files are load errors; sandbox network errors are setup errors | yes: fewer false NOT READY and false 'check looks wrong' |
| [0.3.5](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.3.5) | 2026-11-29 | Build-first test scripts are not tampering; no false skip from strings; workspace test counts; comment lists the checks | yes: fewer false NOT READY |
| [0.3.4](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.3.4) | 2026-11-29 | Every UNKNOWN says why; a missing test tool is never a failing check; monorepos; moved tests; hook time limit | yes: some NOT READY become UNKNOWN (setup errors, moved tests). Not rerun on the benchmark yet |
| [0.3.3](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.3.3) | 2026-11-27 | Flaky checks are UNKNOWN; test-command edits caught; Action runs PR code sandboxed | yes: flaky READY → UNKNOWN; test-script edits can become NOT READY |
| [0.3.2](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.3.2) | 2026-11-26 | Flaky checks no longer block; opt-in agreement vote (`APEX_VOTE=1`) | yes (flaky) |
| [0.3.1](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.3.1) | 2026-11-25 | Second look at out-of-date tests | yes: false alarms 23 → 16 of 93, catches unchanged (106 of 107) |
| [0.3.0](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.3.0) | 2026-11-25 | No API key needed (signed-in Claude Code or Gemini CLI) | new checker option |
| [0.2.9](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.2.9) | 2026-11-25 | Action re-runs reuse the same checks; signed check cache | yes (re-runs are stable) |
| [0.2.8](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.2.8) | 2026-11-23 | Gemini CLI hook retry fix; false-alarm and hook studies | hook only |
| [0.2.7](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.2.7) | 2026-11-23 | Action downloads the release bundle | no |
| [0.2.6](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.2.6) | 2026-11-23 | pnpm/yarn/bun, more skip markers, weakened assertions, `.apex-verify.json` | yes (cheat scan) |
| [0.2.5](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.2.5) | 2026-11-23 | Tests that modify `node_modules` are NOT READY | yes |
| [0.2.4](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.2.4) | 2026-11-23 | Correction to published results; sandbox hardening | yes (tests now run on more projects) |
| [0.2.3](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.2.3) | 2026-11-23 | Second review round: diff safety, missed regressions | yes |
| [0.2.2](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.2.2) | 2026-11-23 | Marketplace name | no |
| [0.2.1](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.2.1) | 2026-11-23 | Security and robustness fixes from a full review | yes |
| [0.2.0](https://github.com/apex-engine-dev/apex-verify/releases/tag/v0.2.0) | 2026-11-23 | First release of `apex verify` | — |
| 0.1.0 | — | Prototype (engine, agent runner, benchmark harness) | — |
