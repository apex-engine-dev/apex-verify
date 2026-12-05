# Status

What is tested and what is not, use case by use case: [USE-CASES.md](USE-CASES.md).

Honest state of the project. Updated with every release.

| Part | State |
|---|---|
| `apex verify` (the product) | Built and tested (unit tests with a fake model, real temporary git repositories). Measured on 308 AI-written changes (108 to 17 small projects, 200 to 23 real open-source libraries) with hidden-test labels; numbers and caveats in the README. Preliminary: Gemini models wrote every change. Since 0.3.13 also measured on 246 real merged pull requests from 112 repositories, each with a broken copy: 107 both judged right, no broken copy passed, 25 correct fixes blocked (docs/RESULTS.md). |
| Claude Code plugin | Stop hook, skill and MCP tool; the manifests pass `claude plugin validate`. The hook was run in a real Claude Code session and is tested with real hook input; not yet used by many people. |
| Gemini CLI | `AfterAgent` hook run in real sessions (120 in one experiment). Until 0.2.8 a retry after a block was not checked; fixed, and covered by a test with the retry input Gemini sends. |
| Codex / Cursor | Hook configuration written to their documented formats and tested with synthetic input; not run inside the apps (docs/INTEGRATIONS.md). |
| GitHub Action | Tested on real pull requests and runs on this repository's own; fork pull requests run without a model by design. Needs trials on pull requests from other people. |
| Engine (`apex-verify-engine`) | The verification engine `apex verify` uses, extracted from a larger project; the code `verify` cannot reach is removed before publishing. Tests green on Node 20 and 22. |
| Languages | Checks are written for node:test, pytest, Jest, Vitest, `cargo test` and `go test`; your own `--test` command for anything else. |
| Sandbox | macOS Seatbelt, Linux bubblewrap and Windows AppContainer, all tested in CI on real runners (best effort, not a security boundary); a container recipe tested in CI. |
| Checker without a key | Claude Code and Gemini CLI as the checker, through the CLI the person is signed in to. Run live by the maintainer on a small project (right change READY, wrong change NOT READY with both); not yet measured on the benchmark. |
| Install | A about 60 KB file attached to every release (`npx --yes https://github.com/apex-engine-dev/apex-verify/releases/download/v0.3.13/apex-verify-0.3.13.tgz verify ...`), or clone and build. Not published to npm, and does not need to be. |
| Licence | Apache-2.0; trademark policy in TRADEMARKS.md. |
| Maintainers | One. A second is the most useful contribution of all. |
