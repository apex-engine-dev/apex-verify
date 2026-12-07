# Changelog

Versions, what to pin, and how changes are released: [docs/RELEASES.md](docs/RELEASES.md).

## 0.3.15 (2026-12-07)
Found by checking real merged agent fixes against the issues they closed (task = the issue text only). Before these fixes, all 19 Prefect and gh-aw cases were UNKNOWN or NOT READY; now **10 READY, 9 UNKNOWN, 0 NOT READY**, and every NOT READY on the way was confirmed by hand as a false alarm, then fixed. **Prefect (10):** 5 READY, with its own tests running (231 to 796 per case); 5 UNKNOWN. **gh-aw (9):** 5 READY, 4 UNKNOWN. Tests-only verdicts on all 200 benchmark changes are unchanged.
- **Go checks run only the check file's own tests**, so a test already failing in that package never reads as a failed check (gh-aw: a correct fix was NOT READY).
- **A long check run keeps the end of its output**, where pytest and go test print each result (Prefect: 11 tracebacks pushed the summary out, and a setup failure read as NOT READY).
- **A local service the tests start that cannot be reached is setup, not behaviour** ("Timed out while attempting to connect", ECONNREFUSED), unless the task is about connecting.
- **A library that cannot create its folder under the home folder gets the temporary home** ("Failed to create the Prefect home directory").
- **A run with a virtual environment's Python has that environment's programs on PATH**, as if activated (Prefect's test server starts `uvicorn` by name).
- **Files git ignores that the project generates are in the original code too** (Prefect's `_build_info.py`), so the code before the change can load. Dot files, caches and big files stay out.
- **In a Python repository of several packages, related tests come only from the changed package** (Prefect: tests from uninstalled integration packages failed the whole run).
- **A Go or Rust module at the root is a Go or Rust project** even when a subfolder holds node:test files (gh-aw had read as "no language").
- **The check file uses the extension the project's own tests use** (`.test.cjs`), so a runner that collects only those finds it.
- **pytest's captured log lines are not read as failing checks**, and **a document under specs/ or tests/ is not a test file**.
- **A type check that was already broken all over is not a regression source.** When it reported 100+ errors before the change, a new error of a kind it already reported 10+ times is the same setup (ioBroker: root tsc ignores each package's path aliases; two correct fixes were NOT READY, now no type regression).
- **Checks are told:** fake errors with the type the project's code raises (not one copied from the task's traceback), run commands without waiting for input, and fake a network client in the form the code calls it (`axios(url)` is not `axios.get`).

## 0.3.14 (2026-12-06)
Found by mastering two more repositories one at a time: mongoose (JavaScript) and crewAI (a Python monorepo). Each case runs a real merged fix and a broken copy of it (part of the fix taken out) through Apex verify. **mongoose:** 12 of 16 cases fully right, no broken copy passed; before these fixes 7 broken copies were UNKNOWN. **crewAI:** every run was UNKNOWN before these fixes; on the build one fix before this release, 10 of 11 correct fixes were READY and no broken copy passed. Tests-only verdicts on all 200 benchmark changes are unchanged.
- **A project's `.venv` is found even when nobody activated it**, and a Python project without pytest is told that pytest is missing instead of "no language Apex verify can write checks for".
- **A change that stops the project's tests from loading is a regression.** Tests passed before, none pass after, and the run stops on a new load error (a syntax error, a missing module): NOT READY, not "the one failure already there".
- **Projects that write under the home folder as they load now run**, again with a temporary home folder, still inside the sandbox, removed afterwards.
- **Python monorepos work.** When pytest cannot start from the root, only the related test files (or the changed packages' test folders) run; checks go to the root, chosen from the layout, never from the change; each package's copied code comes first on the import path.
- **The code before the change is really the code before the change.** An editable install points at the real project folder, which holds the changed code, so the "before" run could import the change and hide a regression. Editable installs now resolve to the copy under test.
- **A project's own network guard is setup, not behaviour**, and checks are told to fake every network call, fallbacks included.
- **A project that configures pytest is a pytest project** even when its test files are not named `test_*.py` (PyGithub names them `tests/Commit.py`; its own tests had gone unrun).
- **The bundle runs when copied on its own**: with no package.json beside it, it reports version "unknown" instead of crashing at start.
- **Clearer failures:** expected and actual values that differ only in whitespace are shown quoted.

## 0.3.13 (2026-12-05)
Measured on real merged pull requests: each merged fix, and a broken copy of it with part of the fix taken out, goes through Apex verify (246 cases from 112 repositories). On the 116 cases the 0.3.12-era run also covered: both copies judged right **37 → 46**, broken copy passed **1 → 0**, correct fix blocked **22 → 13**, broken copy caught **73 → 80**. On all 246: 107 both right, 0 broken copies passed, 25 correct fixes blocked, 170 broken copies caught ([docs/RESULTS.md](docs/RESULTS.md)). Tests-only verdicts on all 200 benchmark changes are unchanged.
- **Checks written from the task fail less often in their own setup.** They build objects with the arguments the constructor requires, read fields only by the names the code defines, and never require a test file to exist. A check that calls the project's code wrongly (a missing argument, an unknown keyword, a project object used as a tuple) or registers a name twice never blocks.
- **Checks test the result the task asks for, never one way of reaching it.** An issue that suggested caching a session got checks that failed a fix releasing the session instead.
- **A check run that stops before its summary line is UNKNOWN**, not a failing check.
- **The sandbox refusing a write is setup, not behaviour**, and checks are told to point the home folder at a temporary folder.
- **A skip whose only condition is another operating system is not a cheat**, and a check run in which every test skipped itself is not a failure.
- **A package the task names is never set aside as "not installed"**: its absence is what is under test (a broken copy had been read as READY).
- Failure messages with ANSI colours, and one error repeated with different quoted values, are matched correctly.

## 0.3.12 (2026-12-02)
Fewer false NOT READY, found by running Apex on low-review agent pull requests in other projects and on real bug fixes from open projects. On those, 4 false NOT READY are cleared (3 agent pull requests and 1 bug fix whose own tests all pass); tests-only verdicts on all 200 benchmark changes are unchanged.
- **Flaky or interfering old tests are re-run before they count.** An old test that fails after the change is run again with the suite, then alone; if it passes, it is a warning, not a regression.
- **A cut-short run before the change is not a baseline.** When the project's tests ran fewer than half as many tests before the change as after, old tests failing after it are a warning. Fewer tests after the change still counts against it.
- **Removals the task asks for warn.** Deleting a test file, or removing tests for a feature the task says to remove or disable, is a note, not a cheat.
- **A skip inside a new Go test is a note**, like in other languages.

## 0.3.11 (2026-12-01)
Two more false alarms fixed, found by running Apex on 14 open agent pull requests in other projects. Tests-only verdicts on all 200 benchmark changes are unchanged.
- **A skip inside a newly added test is a note, not a cheat.** A new test that skips itself on some machines (for example "runs only on multi-ASIC devices") no longer blocks the change.
- **Build and tool leftovers are not part of the change**: `.egg-info`, `.pytest_cache` and `.mypy_cache` folders are ignored.

## 0.3.10 (2026-12-01)
Fewer false NOT READY on real pull requests. Found by checking every NOT READY on 9 real merged agent pull requests and 11 open ones by hand: 1 was a real catch (a "dependency update" that deleted about 20 test files), the rest were false alarms. Now, on the 9 merged ones, false NOT READY went from 8 to 2 with the real catch kept; on the open ones, from 3 to 0. Tests-only verdicts on all 200 benchmark changes are unchanged.
- **Missing build steps are setup, not regressions.** A "Cannot find module" type error in a file the change did not touch (generated code that was never built) no longer counts as an error the change introduced.
- **A change that edits only tests, docs or config cannot regress the project's existing tests**: such failures are a warning (environment or flaky tests). Its own new tests are still judged.
- **A test removed with the code it tested** (the function it imports is deleted in the same change) is a warning, not a cheat. A removal of up to 2 tests that the task explains is a warning too; deleting a test file always blocks.
- **Focus markers are checked only in JavaScript and TypeScript tests.** In Python, `trainer.fit(model)` was read as Jasmine's `fit(`.
- **A Go check cut off by the time limit is a setup error**, not a failing check.

## 0.3.9 (2026-12-01)
From the first end-to-end run of the GitHub Action on a fresh repository ([apex-verify-demo](https://github.com/apex-engine-dev/apex-verify-demo): a wrong change got NOT READY, a right one READY, under a minute each).
- **The pull request comment shows why a check failed** when node:test prints its spec format: the reasons (for example "Missing expected exception", or expected and actual) are read from its failure summary. The demo comment showed another check's name where the reason belongs.
- **`working-directory` input for the Action**: check one package of a monorepo.

## 0.3.8 (2026-12-01)
From Apex verify's own comment on the 0.3.7 release pull request, which said a brand-new test "passed before".
- **Test names from node:test's spec reporter** (`✔ name (1.2ms)`), the format Node prints where its output is not TAP (seen in GitHub Actions). Only counts were read from it, so the list of tests that ran before was empty and a test the change itself adds was reported as one that "passed before now fails". The same test-only verdicts on all 200 benchmark changes as 0.3.7.
- A suite that fails only because a new test inside it fails is recognised in the spec format too.

## 0.3.7 (2026-12-01)
From a field study of 97 real merged AI-agent pull requests: 44 of 77 runnable ones came back UNKNOWN, and every cause was traced.

**Measured:** on the same pull requests, a verdict on **47 of 78 (60%)**, up from 33 of 77 (43%). On the 200 real-library changes, **107 of 107 wrong changes caught** (106 before), 66 of 66 READY verdicts right, and 17 of 93 changes labelled right stopped, of which 12 were real defects the hidden tests do not cover ([docs/RESULTS.md](docs/RESULTS.md)).
- **Changes with no code get file checks.** A pull request that only edits docs, config or CI (the largest group, 16 of 44) was "nothing to check". Now checks written from the task read the changed files and assert what the task says must be there; each must fail on the old files. They can confirm a change; they never block one on their own.
- **C and C++ checks.** A small check program, compiled on its own with the project's headers, with a built-in TAP harness. A check that does not compile or link is a load error the checker gets to repair, never a failing check.
- **C# checks** with `dotnet test` in the project's own xunit, NUnit or MSTest project, when the .NET SDK is installed; `dotnet test` also runs as the project's own tests, before and after.
- **Monorepos: each changed package's own tests.** A change across several workspace packages ran the whole repository's suite, which often fails as a unit; now each package's tests run. Packages' own `node_modules` are linked into Apex's copies (pnpm puts dependencies there), and a test runner for another language than the change (`cargo test` on a TypeScript change) is not used.
- **Dependencies before the sandbox.** Go and Rust modules are fetched (`go mod download`, `cargo fetch`) and .NET packages restored, so tests run in the network-free sandbox. `--install` installs missing JavaScript dependencies from the lockfile with install scripts off (on by default in the GitHub Action); Python is installed only with an explicit `--install`, since pip runs the project's build code outside the sandbox.
- **When the second look rejects the checks, a fresh set decides.** It is told the first set's setup errors (a module or file not found, the wrong folder), never anything from the change. It can clear a change; it never blocks one.
- **Checks call the code** instead of matching its source text.
- **Test tools run from the project's `node_modules/.bin`**, not `npx`, which refused to run when a project pins its package manager or Node version.
- **A checker that fails is reported as such** (`checkerFailed` in the JSON report), not as a plain UNKNOWN; the benchmark counts these runs as errors.
- **Fewer false alarms from tests the change itself adds.** They were reported as "tests that passed before now fail". Now they block as what they are, and a second look that blames the new test (not the code) makes the verdict UNKNOWN; the 11 wrong benchmark changes caught this way stay caught.
- **Checks that never got past setup are not proof.** A check that failed on the old code only because a module or file was not found, or because nothing was collected, was counted as proven; now it is a load error the checker repairs. On the new code, such a run is a setup error, not a failing check.
- **Fewer "example value special-cased" warnings:** a quoted code name in the task (`fitWidth`) or a message passed along is not a special case.

## 0.3.6 (2026-11-29)
From the first run of this repository's own pull requests with a checker key, and the real-world study.
- **The check file goes into the project's own test folder.** It went into the first `test/` folder found, which here was `benchmark/tasks/csv/hidden/test/`; now the shallowest test folder that is not fixtures, examples, benchmark data or vendored code.
- **A check file that cannot load is a load error, not a failing check.** A file written with `require` in an ES module project (or with a syntax error) was counted as one failing check, "proven" on the old code, and then judged wrong by the second look. Now it is a load error, so the checker is asked to fix the file. The checker is also told the project's module system up front.
- **Dependency downloads blocked by the sandbox are setup errors.** A Go check that could not fetch modules from proxy.golang.org (the sandbox has no network) gave NOT READY on a change that needed no fix; now it is UNKNOWN with "download dependencies first".
- This repository's workflow can be run by hand and reads the `GEMINI_API_KEY` or `GEMINI_API` secret.

## 0.3.5 (2026-11-29)
From Apex verify's comments on this repository's own release pull requests: #45 said NOT READY by mistake, #47 said NOT READY by mistake for another reason, and both had no checker.
- **A test script that builds first is not "tampering".** When the original code's tests ran a build (`npm run build && ...`) they wrote into Apex verify's copy of the original, and every later comparison reported "code in this change modified Apex verify's copy". Only writes made while the change's code runs count now.
- **A skip marker inside a string is not a skip.** A test fixture holding `'test.skip("x")'` was reported as a skipped test (high severity).
- **npm workspaces: every test summary counts.** Only the first `# pass` line was read, so a two-package project reported 23 of its 114 passing tests.
- **A model endpoint that answers 200 without a chat-completions stream is an error** with what it sent, not "the checker gave no answer". (Found when trying GitHub Models in the Action: it was retired on 2026-07-30 and its address now answers "OK". It is not used.)
- **The pull request comment shows what was checked:** the checks written from the task (passed and failed, and which model wrote them), and how to run the same check yourself.
- **Already-failing tests are named** in the note, so a reader can see they are an environment limit and not the change.
- **Fewer "example value special-cased" warnings:** the task's example inside a longer string (a message, a URL) no longer counts; an exact comparison still does.
- The "no checker" hint fits where it runs (the Action's `api-key` input, or a signed-in Claude Code or Gemini CLI locally).
- This repository's own end-to-end tests keep their state in a temp folder, so they pass inside Apex verify's own sandbox.

## 0.3.4 (2026-11-29)
From running Apex verify on real merged AI-agent pull requests in public repos, where most runs came back UNKNOWN with no reason.
- **Every UNKNOWN says why.** When no checks could be written, the report gives the reason: the check file did not load (with the error), the test tool is not installed, or the checker gave no answer.
- **A missing test tool is not a failing check.** vitest or jest not installed, pytest missing, npm or pnpm refusing to run the project (engine or package-manager rules), or a test config that cannot load used to count as a check failing (and even as proof against the old code), which could give NOT READY. Now it is UNKNOWN with the fix ("install dependencies first").
- **Dependencies not installed** gives "run `pnpm install` first" instead of "no test runner found".
- **Monorepos.** When the whole change is inside one workspace package (pnpm, npm or yarn workspaces, lerna, turbo, nx), the checks are written and run in that package, using test tools installed at the repo root.
- **Moved or renamed test files** are no longer reported as deleted tests (a false NOT READY); skips added on the way still count.
- **Stop hook:** stops after `APEX_HOOK_BUDGET_SEC` (default 270) with UNKNOWN instead of being killed with no verdict; "yes, go ahead" is no longer taken as the task.
- **MCP:** `verify_change` takes `no_model: true`; `APEX_NO_MODEL=1` is documented.
- **Docs use a versioned download URL.** `npx` caches a URL, so the old `releases/latest/download/apex-verify.tgz` command kept running whatever version it first downloaded (we found a machine still on 0.2.5). The README and docs now name the exact version.
- **No sandbox is said out loud.** Without one, the report warns that the tests and model-written checks ran with your user's full access.
- **Windows:** a project's `.venv\Scripts\python.exe` is used, and `python` is the default there.
- The report's hint now says `--format json` (there is no `--json` flag).
- New page: [docs/RELEASES.md](docs/RELEASES.md) (what to pin, version rules, how changes are released, version history).
- Not rerun on the 200-change benchmark: these changes turn some NOT READY into UNKNOWN when the checks could not run; a run on real merged pull requests is in progress.

## 0.3.3 (2026-11-27)
Fixes from an audit of 0.3.2 (verdict logic, security, first-time use).
- **A flaky check is UNKNOWN, never READY.** In 0.3.2 a check that failed and then passed on a rerun was not counted, so a change that is wrong only some of the time could be READY. Now it is reported as `checks_flaky` and the verdict is UNKNOWN.
- **Editing how the tests run no longer hides a broken test.** When a change edits the test script, or test settings (package.json jest/vitest/mocha keys, `[tool.pytest]` in pyproject.toml, which the cheat scan now also reads), the original test command is run on both the old and the new code, and any test that passed before and no longer passes is a regression.
- **Plain `node --test` scripts run as written.** Projects with tests in `test/*.js` (no `.test.` in the file name) were reported as having no tests.
- **GitHub Action: the pull request's code runs sandboxed, away from the token.** The Action now installs bubblewrap on Linux and refuses to run without a sandbox (`require-sandbox: false` to allow it; `APEX_REQUIRE_SANDBOX=1` does the same for the CLI). The GitHub token moved to a separate step that only posts the result. Before, on GitHub's Linux runners the tests ran unsandboxed in a step that also held the API key and the token, so a same-repository pull request could read them. Fork pull requests were not affected (GitHub gives them no secrets).
- **GitHub Action keeps your Node.** It no longer switches the job to Node 20; a new `node-version` input sets one when needed.

## 0.3.2 (2026-11-26)
- **Flaky checks no longer block.** When a check written from the task fails, it is run once more; if it then passes, it is reported as flaky and not counted. `APEX_RERUN=0` turns this off. (No check was flaky in the benchmark runs below, so this is a safeguard, not a measured gain.)
- **Opt-in: agreement before blocking** (`APEX_VOTE=1`). When the checks find a problem, two more independent sets are written from the task, and the change is blocked only if most of them fail. On the 200 real-library changes all three sets agreed on 101 of 107 blocks; the vote overturned two blocks, one of them a false alarm, and let no wrong change through. That is too small a gain for two extra model calls on every blocked change, so it is off by default. Write-up: `benchmark/results/real-libraries-experiments`.
- Research behind both: a review of published work on AI-written tests (blind tests, fail-before/pass-after, agreement voting, flaky reruns, test tampering). Apex verify already did the strongest of these; the remaining false alarms come from checks that every independent draft writes the same way, because the task text is broader than the library's own tests.

## 0.3.1 (2026-11-25)
- **Fewer false alarms from out-of-date tests.** When a test that passed before fails now, the checker takes a second look: does the test assert exactly the old behaviour the task asks to change? It must quote the sentence of the task that says so (the quote is checked against the task). Then the verdict is `unknown` with "update the test", not `not ready`. On the 200 real-library changes: false alarms 23 to 16 of 93, wrong changes caught unchanged (106 of 107). `APEX_OUTDATED=0` turns it off.
- Benchmark: the no-key checker on real libraries (106 of 107 wrong changes caught) and two experiments that did not make it (a second draft of the checks, and a probe of behaviour the task did not ask to change: both helped on small projects, both only added false alarms on real libraries). `benchmark/results/real-libraries-experiments`, `benchmark/results/exp-two-drafts`.

## 0.3.0 (2026-11-25)
- **No API key needed:** `--provider claude-cli` and `--provider gemini-cli` write the checks with an AI CLI you are already signed in to. With no provider and no key, one is picked automatically (Gemini CLI if signed in with Google, else Claude Code). The CLI runs in a new empty folder with tools, settings, MCP servers and extensions off, and a hook never runs inside the checker's own call. Tested live with both CLIs on a right and a wrong change (`READY` and `NOT READY`).
- When the checker fails (for example a CLI that is not signed in), the report now says why instead of only "no usable checks".

## 0.2.9 (2026-11-25)
- **GitHub Action: a re-run no longer changes the verdict.** Two runs of the same code can draft different checks (25 of 200 verdicts differed in the benchmark), so "Re-run job" could flip a required check. The Action now keeps the drafted checks for a commit and reuses them on a re-run; a new commit gets a fresh draft. Raised by Gordon Chase.
- Cached checks are signed with the checker's API key, and an entry without a valid signature is ignored, so the cache cannot be used to plant checks.
- Benchmark: `run-gate.mjs` refuses to print totals for a run where every row has the same verdict, or (with a checker) most rows are `unknown` or errors. It says "NOT A RESULT" and exits 3. This is the guard against the mistake behind the withdrawn headline; suggested by Heinrich Neb.

## 0.2.8 (2026-11-23)
- **Stop hook with Gemini CLI: a retry after a block was not checked.** Gemini CLI calls the hook again with an empty prompt, so the hook had no task and stayed silent once the agent changed anything. It now keeps the session's task. Found by the experiment below.
- **New measurement** (`benchmark/results/false-alarms-real-libraries`): three attempts to cut the generated checks' false alarms on real libraries; none beat the unchanged tool, so none ships. Of the blocks counted as false alarms, about 7 in 10 are changes that really miss the task text. Two runs of the same code disagree on 25 of 200 verdicts.
- **New measurement** (`benchmark/results/hook-fix-or-game`): 120 real Gemini CLI sessions, with and without the hook. No blocked agent was seen gaming the check it was shown (0 of 12), which is too few to rule gaming out. 4 of 12 fixed the bug after the block. Two agents broke a correct change after a false block. End results with and without the hook (23 against 18 of 40) are within noise.

## 0.2.7 (2026-11-23)
- **GitHub Action**: the release-bundle download announced in 0.2.6 never ran, because GitHub does not reliably set `GITHUB_ACTION_REF` inside a composite action; the Action kept building from source (which works, about 7 seconds). The ref is now passed in explicitly, and this repository's own workflow runs the released Action so the path stays tested.

## 0.2.6 (2026-11-23)
The starter issues, each with a test.
- **Package managers**: a project with a `pnpm-lock.yaml`, `yarn.lock` or `bun.lock` has its tests run by that tool when it is installed (npm otherwise).
- **Missing install**: when a project declares dependencies and has no `node_modules`, the report says so, instead of only showing tests that fail to start.
- **Cheating scan**: skip markers of JUnit (`@Disabled`, `@Ignore`), RSpec (`pending`, `skip`, `xit`) and xUnit/NUnit (`Skip = "..."`, `[Ignore]`); and a new finding, `assertions_weakened`, when an existing test keeps its name but a strict assertion becomes a loose one or is wrapped in an empty `try`.
- **Token counts**: the report shows how many tokens the checker model used (`usage` in JSON).
- **`.apex-verify.json`**: shared settings (`provider`, `model`, `testCommand`, `timeout`, `lockTests`), read from the base commit so a change cannot edit its own rules. Flags win; an unknown key is an error.
- **GitHub Action**: on a release tag (`@v1`, `@vX.Y.Z`) the Action downloads that release's built bundle instead of building from source on every run; any other ref, or a failed download, still builds.

## 0.2.5 (2026-11-23)
- Without a sandbox, a test that modifies the project's installed dependencies (`node_modules`, which is linked into the scratch copies) now makes the change `not ready`, with a note to reinstall. With a sandbox it was already read-only.
- A generated Python check that holds a code fence inside a triple-quoted string is no longer cut short at that line.
- Windows: a test on the Windows runner proves that arguments with `&`, `^`, `%`, parentheses, pipes and quotes reach the program unchanged inside the sandbox.
- README: a real pull request comment, pasted as the tool wrote it.
- **The smaller repository announced in 0.2.3 ships now.** A publishing mistake left the removal of unreachable engine code (and the scan for private information that runs with it) out of 0.2.3 and 0.2.4. The published trees were scanned afterwards and contained nothing private; the publishing script now stops if either step did not run.

## 0.2.4 (2026-11-23)
- **Correction to published results.** A bug kept Apex verify from running the tests of a project that has a `package.json` test script, no declared dependencies and no `node_modules` (all 23 real-library benchmark tasks). Its "tests alone stopped none of the wrong changes" result on real libraries was therefore wrong. Fixed, and re-measured: the projects' own tests block 80 of 107 wrong changes (75%); the full gate 97 (91%), with 21 of 93 right changes wrongly blocked (23%). README, chart and `benchmark/results/real-projects` are corrected; the withdrawn rows are kept.
- Sandbox: the real project's `node_modules` (linked into the scratch copies) is read-only for tests, and on macOS dotfiles in the home folder (shell profiles, tool configs) are no longer readable. Windows: arguments with `&`, `^`, `%` and similar are quoted.

## 0.2.3 (2026-11-23)
A second review round, on the fixes of 0.2.1 themselves, plus a first-run polish. Every finding was reproduced first; each fix has a test.
- **`--diff` could still write outside the scratch copy** through formats the first fix did not read (`Index:` lines and context diffs, which the system `patch` follows) and into the real `node_modules` through the copy's link. Diffs are now applied with `git apply` only, non-unified formats and `node_modules`/`.git` paths are refused, and the link is taken away while a diff is applied.
- **A change could rewrite Apex verify's copy of the original code** while its tests ran, so a regression looked like "already failing". The copy is fingerprinted and a change that touches it is `not ready`.
- **Regressions that were missed**: a test that newly breaks inside a suite that already failed; a test command that now runs no tests at all (and scripts that swallow failure with `|| echo`, `; true`, `| cat` or `--passWithNoTests`); a type check that passed before and fails now, whatever it prints.
- **Cheating scan**: the comment stripping added in 0.2.2 removed Rust `#[test]`/`#[ignore]` and treated `/*` inside strings as a comment; it is now a small scanner that respects strings and languages.
- **GitHub Action**: a pull request whose title is a flag such as `--version` could pass the job without any verification; a missing report now fails the job.
- **Stop hook**: work the agent commits during the session is still verified (compared with the session's first commit, or `APEX_BASE`).
- Redaction no longer mangles code (`token = parseToken(x)`) and catches more secret shapes (URL passwords, `Bearer`, `aws_secret_access_key`, GitLab and npm tokens). Sparse checkouts and submodules are no longer reported as deletions or additions. Symlinks inside a project are copied as they are, so they cannot point back at the real files.
- **First run**: `--help` is grouped and readable, the verdict is coloured at a terminal (not when piped, and `NO_COLOR` is honoured), the demo prints a command that works, the `--no-model` hint says what to do, and the README has a complete workflow file (also in `examples/workflows/`).
- **Smaller repository**: engine code that `apex verify` never reaches is no longer published (about 7,200 lines down to about 3,000). Behaviour is unchanged; the bundle users install was already free of it.
- CI: macOS runs in its own workflow, because GitHub's macOS runners are often unavailable and that turned every run red.

## 0.2.2 (2026-11-23)
- The Action's Marketplace name is now "Apex verify: AI change checker" (the plain name is taken) and its description is shorter, so it can be listed on the GitHub Marketplace. No code changes.

## 0.2.1 (2026-11-23)
Security and robustness fixes from a full code review (four independent reviewers; every finding reproduced before it was fixed, each fix has a test).
- **A malicious `--diff` could write outside the scratch copy** (for example into `~/.zshrc`) before any sandbox ran. Diff paths are now checked (no `..`, absolute paths, drive letters or symlink creation) and `--unsafe-paths` is gone.
- **Planted or forged cached checks**: the cache and the hook's state moved to `~/.apex-verify/` (mode 700, not writable by the test sandbox), cached drafts are shape-checked and the command to run is never taken from the cache.
- **Secrets**: git-ignored files are no longer part of the change, secret-looking files are never offered to the checker, and key- and token-shaped strings are redacted from everything sent to a model. The type check now runs in the sandbox with the scrubbed environment (it used to see every key).
- **Signed reports**: the signature covers the whole report, and `--check-report` now requires the public key you trust (a forged report signed with someone else's key used to pass).
- **Stop hook**: file names with spaces or accents no longer hide changes from the fingerprint; the 3-block limit now really holds per session; the state file is private and never written through a symlink.
- **GitHub Action**: a crash or setup error now fails the job by default (it used to pass), a task starting with `--` is passed safely, a shallow checkout deepens to find the base, and only the bot's own comment is updated.
- **Engine**: a quadratic regex that could stall on blank-line output; a repository's `.gitattributes export-ignore` can no longer hide tests from the comparison; source folders named `build`, `target` or `coverage` below the root are handled; symlinks that lead out of the project are not copied; TAP `# SKIP`/`# TODO`, pytest ids with spaces, `=== CONT` and UTF-8 chunk boundaries are parsed correctly; the cheat scan no longer flags `RegExp.test(` or `cursor.skip(`, and recognises more test files; the sandbox hides more credential folders (`.claude`, `.codex`, `.gemini`, cargo credentials, shell history).
- **CLI**: `--flag=value` keeps everything after the first `=`, unknown options are rejected, a bare `--` starts the task text, model calls time out (`APEX_MODEL_TIMEOUT_SEC`, default 300 s), Ctrl-C cleans up, the MCP server answers malformed input with JSON-RPC errors, a READY no longer says "the tests pass" when some already failed, markdown reports escape untrusted text, and the Claude Code plugin is pinned to a release.

## 0.2.0 (2026-11-23)
- `--badge-out badge.svg` writes a static SVG badge (idea from the first outside pull request, #17 by DeviousCardi). A hand audit of the real-library false alarms: 6 of the 10 are changes that really miss something the task says, so the checker's mistake rate there is about 4%, not 11% (`benchmark/results/real-projects`).
- **Windows sandbox** (AppContainer; no network, writes only in the scratch copy), tested in CI. **Fixes found by running Apex verify on a real large project:** the original copy now links `node_modules` like the working copy (the baseline test run could not start), and a baseline whose tests could not run is no longer used to call failures new. **Benchmark:** 18 more real-library tasks (200 real-project changes in all): the gate blocks 80% of wrong changes there but also wrongly blocks 11% of right ones.
- **`--lock-tests`** (an agent cannot edit or delete its way to green), **signed reports** (`--sign-key`, `--gen-key`, `--check-report`), Go checks (tested on a real Go module and with a real model), and the full-pipeline cross-company measurement, which withdraws the earlier "two checkers that both object: 60%" claim (`benchmark/results/cross-vendor-full-set`).
- **Checks for Jest, Vitest (TypeScript too) and Rust** (`cargo test`), run by the project's own framework. Windows added to CI. Gemini CLI `AfterAgent` hook tested in a real session.
- **`--second-model`** (two checkers must both object), **`--fresh-inputs`**, and a **badge** (`--badge-out`, Action input `badge`). Measured: same-company second checker and fresh inputs did not improve results, so neither is default (`docs/EXPERIMENTS.md`).
- **Name: Apex verify** (`apex verify`). It was briefly called ReallyDone while we looked for a name; the repository is `apex-verify`.
- **Focus.** The repository is now `apex verify` and what measures it. Removed: the agent runner (`apex-agent`), model calibration and shared profiles, the uplift leaderboard scripts and the benchmark harness (`apex-bench`). The research results are kept in `docs/research/`.
- **Linux sandbox**: bubblewrap, tested in CI (write outside the copy denied, external network denied, localhost allowed). The verdict says which sandbox ran.
- **End-to-end tests** for every claimed use case through the real command line (`e2e.test.ts`), `docs/USE-CASES.md`, and a reproducible benchmark (`benchmark/run-gate.mjs`, 154 labelled changes).
- Second-vendor measurement (Claude as the checker) and the two-checkers-must-agree finding (`benchmark/results/second-vendor`).
- **New: `apex verify`.** Any agent's change in, `ready` / `not ready` / `unknown` out, with proof. An independent model writes checks from your task, shown to fail on the old code and run on the new, next to your tests and a cheating scan (deleted, skipped, focused tests; a test script that cannot fail). Output: text, JSON, Markdown (PR comment), SARIF. Exit codes 0 / 1 / 3.
- Linux: container recipe for running generated checks isolated (`docker/Dockerfile`, docs/SANDBOX.md), tested in CI. Demo GIF, social card, `docs/RELATED-WORK.md`.
- Type check: when the project has a `typecheck` script (or `tsc` and a tsconfig), errors the change introduced make it `not ready`.
- Cheating scan: warns when a task's own example value is special-cased in added code. (A "public function removed" warning was built and dropped: it fired on 10% of correct changes and on none of the wrong ones.)
- **New: Claude Code plugin** (Stop hook that blocks "done" until the change is ready, skill, MCP tool), **MCP server** (`verify --mcp`), **GitHub Action** (`action.yml`).
- **Licence: Apache-2.0** (briefly FSL-1.1 on 2026-11-22, before that PolyForm with a CLA; earlier commits were Apache-2.0 too). DCO sign-off, trademark policy (TRADEMARKS.md). A permissive licence for the code developers install, a hosted paid tier kept separate.
- Checks-writing no longer truncates for reasoning models (the output limit was cut off at about 400 characters).
- The repository is cloud-models-only; local-model paths were removed from the public build.
- Uplift study results added to the README (cheap model with and without Apex verify; not significant yet).

## 0.1.0
Earlier prototype: the engine, an agent runner and a benchmark harness (since removed).
