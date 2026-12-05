<p align="center"><img src="docs/assets/logo.svg" alt="Apex logo" width="96" height="96"></p>
<h1 align="center">Apex verify</h1>
<h3 align="center">Your tests passed. The AI's change was still wrong.</h3>
<p align="center"><b>1 in 5</b> wrong AI changes pass the project's own tests.<br><b>Apex verify caught every one.</b> No API key needed.</p>
<p align="center">
  <a href="https://github.com/apex-engine-dev/apex-verify/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/apex-engine-dev/apex-verify/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/apex-engine-dev/apex-verify/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/apex-engine-dev/apex-verify"></a>
  <a href="https://github.com/marketplace/actions/apex-verify-ai-change-checker"><img alt="GitHub Marketplace" src="https://img.shields.io/badge/marketplace-apex--verify-blue?logo=github"></a>
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue.svg"></a>
  <a href="https://github.com/apex-engine-dev/apex-verify/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/apex-engine-dev/apex-verify?style=social"></a>
  <a href="https://glama.ai/mcp/servers/apex-engine-dev/apex-verify"><img alt="apex-verify MCP server on Glama" src="https://glama.ai/mcp/servers/apex-engine-dev/apex-verify/badges/score.svg"></a>
  <a href="https://buymeacoffee.com/amitspitzer"><img alt="Buy Me a Coffee" src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-support-FFDD00?logo=buymeacoffee&logoColor=black"></a>
</p>

<p align="center"><img src="docs/assets/catch.gif" alt="A real AI change to the cookie library: npm test passes 37 of 37; apex verify, with no API key, says NOT READY because double-quoted cookie values the task allows now throw" width="820"></p>
<p align="center"><sub>A real AI change to a real library: all 37 tests pass, and Apex verify finds the bug in 6 seconds.</sub></p>

<p align="center"><b>See it on real pull requests:</b> <a href="https://github.com/apex-engine-dev/apex-verify-demo/pull/1">a wrong AI change → ❌ NOT READY</a> · <a href="https://github.com/apex-engine-dev/apex-verify-demo/pull/2">a right one → ✅ READY</a><br><sub>Same task, both pass the project's tests, under a minute each, with the 11-line workflow below.</sub></p>

**Try it in 5 seconds** (no key, no project):

```sh
npx --yes https://github.com/apex-engine-dev/apex-verify/releases/download/v0.3.13/apex-verify-0.3.13.tgz verify --demo
```

## The proof

<p align="center"><img src="docs/assets/results.svg" alt="1 in 5 wrong AI changes pass the project's own tests (22 of 107). Apex verify caught 107 of 107. 66 of 66 ready verdicts were right." width="820"></p>

| On 200 AI-written changes to 23 real libraries | The project's tests | **Apex verify** |
|---|---|---|
| Wrong changes caught | 85 of 107 | **107 of 107** |
| "Ready" verdicts that were right | (never says ready) | **66 of 66** |
| Good changes blocked | 10 of 93 | 17 of 93 (12 were real bugs the hidden tests missed) |

<sub>Right and wrong were decided by hidden tests Apex verify never sees. [How we measured, and every miss](docs/RESULTS.md).</sub>

## Run it on your project

```sh
cd your-project
npx --yes https://github.com/apex-engine-dev/apex-verify/releases/download/v0.3.13/apex-verify-0.3.13.tgz verify "what you asked the AI to do"
```

- **No key:** uses your signed-in **Claude Code** or **Gemini CLI**. Or any API key.
- **Languages:** JS/TS, Python, Go, Rust, C/C++, C#, plus docs and config.
- **Safe:** runs on a copy, in a sandbox. Exits `0` ready, `1` not ready, `3` unknown.
- **Everywhere:** Claude Code plugin, GitHub Action, Gemini CLI hook, MCP ([setup](#put-it-where-the-change-happens)).

## How it works

| | |
|---|---|
| 🧪 **A different AI writes the checks** | from your task text, never from the agent's code or tests. A model grading its own work shares its blind spots. |
| 🔍 **Every check must fail on the old code** | a check that cannot tell old from new proves nothing and is thrown away. |
| 🧱 **Nothing else may break** | your tests run before and after; a test that passed before and fails now is a regression. |
| 🕵️ **No gaming** | deleted, skipped or `.only` tests, weakened assertions, a test script that cannot fail, special-cased examples. |
| 🛡️ **Your project is never touched** | everything runs on a copy, in a sandbox (macOS Seatbelt, Linux bubblewrap, Windows AppContainer). |
| 🤷 **It says "unknown" when it cannot know** | never a silent pass. Every unknown says why. |

## Where it is wrong

- **False alarms:** stops 17 of 93 changes labelled right; 12 were real defects, so **3 to 5 in 93** are its own mistakes.
- **"Unknown" on about 4 in 10 real pull requests**, always with the reason (docs gaps, unsupported languages, projects that will not install).
- **Verdicts can change between runs:** checks are written fresh each time.

Found a wrong verdict? **[Send the case](https://github.com/apex-engine-dev/apex-verify/issues/new/choose)**: we add the good ones to the benchmark.

## Put it where the change happens

| Where | How | Tested |
|---|---|---|
| **Claude Code** | `/plugin marketplace add apex-engine-dev/apex-verify` then `/plugin install apex-verify@apex`: a Stop hook blocks "done" until the change is ready (at most 3 times) | in a real session |
| **GitHub pull requests** | the [Action](https://github.com/marketplace/actions/apex-verify-ai-change-checker): one verdict comment, kept up to date, and a check you can make required | on real pull requests |
| **Gemini CLI** | an `AfterAgent` hook | in real sessions |
| **Any MCP client** | the `verify_change` tool | with real MCP input |
| **Codex CLI, Cursor** | stop hooks in their documented formats | synthetic input only, **not yet in the apps** |

Copy-paste configs: [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md). What is tested, per use case: [docs/USE-CASES.md](docs/USE-CASES.md).

<details>
<summary><b>The GitHub Action, and what its comment looks like</b></summary>

```yaml
# .github/workflows/apex-verify.yml
name: Apex verify
on: pull_request
permissions: { contents: read, pull-requests: write }
jobs:
  apex-verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - uses: apex-engine-dev/apex-verify@v1
        with:
          api-key: ${{ secrets.GEMINI_API_KEY }}
```

The task is the pull request's title and description. In a monorepo, set `working-directory: packages/api` to check one package. It fails the job on `not ready` (or when it could not run). Real output on the demo change:

> ### ❌ Apex verify: **NOT READY**
> - **2 checks written from the task fail on the new code**
>   ```
>   check: slugify('Hello, World!') is 'hello-world'
>     expected: hello-world
>     actual:   hello-world!
>   ```
>   - fix: Make the change satisfy the behaviour in the task; the failing check output shows what is expected.
>
> tests: 2 passed, 0 failed · checks: 5 passed, 2 failed; written from the task by gemini-3.1-pro-preview; they fail on the old code

</details>

<details>
<summary><b>Options: checkers, shared settings, signing</b></summary>

- **Checker**: with no provider and no key, Gemini CLI (if signed in with a Google account) or Claude Code writes the checks: `--provider claude-cli` / `gemini-cli` to choose, `--model` optional. The CLI gets only the prompt, in a new empty folder, with its tools, settings and MCP servers off (Claude Code) or its agent prompt replaced and no extensions (Gemini CLI). With a key: `GEMINI_API_KEY` (default), or `--provider openai|anthropic|openrouter --model <id>`, or `--base-url` for any OpenAI-compatible endpoint. Pick a checker from a different company than the agent that made the change. `--no-model` runs only your tests and the cheating scan (the verdict is then at most `unknown`).
- **What gets checked**: the working tree an agent just edited, a branch (`--base`), or a diff from any tool or person (`--diff`).
- **Languages**: checks are written for node:test, pytest, Jest, Vitest, Rust (`cargo test`), Go (`go test`), C and C++ (a small check program compiled against your headers), and C# (`dotnet test`, when the .NET SDK is installed). A change with no code in it (docs, config, CI) gets file checks that read the changed files; they can confirm a change, never block it. Other stacks still get your tests and the scan.
- **Dependencies**: Go and Rust modules are fetched and .NET packages restored before the network-free sandbox runs. `--install` installs missing JavaScript dependencies from the lockfile with install scripts off (on by default in the GitHub Action); Python dependencies only with an explicit `--install`, since pip runs the project's build code outside the sandbox.
- **Team settings**: a committed `.apex-verify.json` (`provider`, `model`, `testCommand`, `timeout`, `lockTests`), read from the commit being compared with, so a change cannot rewrite its own rules. Flags win.
- **Evidence**: `--sign-key` signs the report, `--badge-out` writes a README badge, `--lock-tests` restores the original tests before they run.

</details>

## What it will not do

- **Prove correctness.** It raises the bar; a check can be wrong in both directions.
- **Replace review or CI.** It runs next to them (and *in* CI with the Action).
- **Send your code anywhere but the checker you choose**: your task and the relevant source files (about 24 KB at most) go to that model. No telemetry.

## Where to find it

- [GitHub Marketplace](https://github.com/marketplace/actions/apex-verify-ai-change-checker) (the Action)
- [Glama MCP directory](https://glama.ai/mcp/servers/apex-engine-dev/apex-verify) (the `verify_change` MCP tool)
- [mcpservers.org](https://mcpservers.org/servers/apex-engine-dev/apex-verify)
- [Awesome Testing](https://github.com/TheJambo/awesome-testing#ai--llm-testing), AI & LLM Testing
- [awesome-ai-agents](https://github.com/slavakurilyak/awesome-ai-agents), [awesome-ai-coding-tools](https://github.com/ai-for-developers/awesome-ai-coding-tools), [awesome-gemini-cli](https://github.com/Piebald-AI/awesome-gemini-cli)
- Write-up: [Are AI-written tests really tests?](https://dev.to/amit_spitzer/are-ai-written-tests-really-tests-what-the-research-says-and-what-happened-when-we-tested-it-4ph5)

## Questions

**Isn't this just CI?** CI runs the tests that exist. The pain is the change nobody wrote a test for, or the test the agent deleted or skipped. Apex verify writes the missing checks, proves they can fail, and flags tampering.

**What does it cost?** One model call per task to write the checks (reused while an agent retries), plus a short second look when a check fails: seconds, and cents or a little of your subscription. Your tests run locally.

**What if the checker is wrong?** "Where it is wrong" above says how often, and [docs/RESULTS.md](docs/RESULTS.md) has every case. A suspect check is turned into `unknown` by a second look, the hook never blocks more than 3 times, and `APEX_MODE=warn` never blocks.

## Contribute

If it catches something for you, a ⭐ helps others find it. If it gets something wrong, [open an issue](https://github.com/apex-engine-dev/apex-verify/issues/new/choose): we add your case to the benchmark and credit you.

| You can | Where |
|---|---|
| **Send a change Apex verify wrongly blocked** (real examples are what would help most) | [what was tried](benchmark/results/false-alarms-real-libraries), then an issue |
| **Try the OpenAI or Anthropic API checker once** and record what happened | [issue #30](https://github.com/apex-engine-dev/apex-verify/issues/30) |
| **Run the Codex or Cursor hook** inside the real app | a pull request or issue |
| **Add a language or test runner** | issues labelled `good first issue` |
| **Be a second maintainer** | [CONTRIBUTING.md](CONTRIBUTING.md#decisions-and-maintainers) |

There is currently **one maintainer**; expect replies in days, not hours.

<details>
<summary><b>What is in this repository</b></summary>

- **[`packages/cli`](packages/cli)**: `apex verify`, the stop hook, the MCP server, the output formats.
- **[`packages/engine`](packages/engine)**: the verification engine (writes and runs the checks, runs your tests, the sandboxes). See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
- **[`benchmark/`](benchmark)**: labelled AI-written changes, the 12 public projects and 23 real-library tasks, results, and the script that re-measures the gate.
- **`action.yml`, [`integrations/`](integrations), [`.claude-plugin/`](.claude-plugin), [`docker/`](docker)**: the GitHub Action, the Claude Code plugin, the container recipe.
- **[`docs/`](docs)**: [integrations](docs/INTEGRATIONS.md), [what works and how we know](docs/USE-CASES.md), [sandbox](docs/SANDBOX.md), [related work](docs/RELATED-WORK.md), [experiments including failures](docs/EXPERIMENTS.md).

[Contributing](CONTRIBUTING.md) · [Roadmap](ROADMAP.md) · [Security](SECURITY.md) · [Status](docs/STATUS.md) · [Changelog](CHANGELOG.md) · [Releases and versions](docs/RELEASES.md)

</details>

## Support Apex

Apex verify is free and open source, and it will stay that way. Running it on real bug fixes from real projects, to find where it is wrong and fix it, costs compute and model time. If Apex saves you a bad merge, you can [buy us a coffee](https://buymeacoffee.com/amitspitzer): every one goes into making it better.

## Licence

**Apache-2.0**: use it, modify it, ship it, at work or in your own products. The Apex verify name and logo are trademarks, not part of that grant ([TRADEMARKS.md](TRADEMARKS.md)). Contributions use a DCO sign-off (`git commit -s`) and you keep your copyright.
