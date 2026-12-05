# Results: every number, how it was measured, and where it is weak

All runs are in [`benchmark/results`](../benchmark/results) with per-change rows; `node benchmark/run-gate.mjs` reruns them.

## 0. Real merged pull requests and a broken copy of each (0.3.13)

Each case is a merged bug-fix pull request from an open project, plus a copy of the same fix with part of it taken out. Apex verify gets the task text (the issue, or the pull request text when no issue is linked) and each copy. A right result is READY on the merged fix and NOT READY on the broken copy. 246 cases from 112 repositories ran; checks written by Claude Code (signed in, no key).

| | 0.3.12-era run (same 116 cases) | **0.3.13** (same 116) | 0.3.13, all 246 |
|---|---|---|---|
| Both copies judged right | 37 | **46** | 107 |
| Broken copy passed (READY) | 1 | **0** | 0 |
| Correct fix blocked (NOT READY) | 22 | **13** | 25 |
| Correct fix UNKNOWN | 47 | 47 | 90 |
| Broken copy caught | 73 | **80** | 170 |
| Broken copy UNKNOWN | 42 | **35** | 73 |

Hand review sets the ground truth where the copies' labels are wrong: a block is not counted as false when the merged fix does not do what its task asks (6 cases, for example a fix that deprecates a module the issue asks to make importable), and a READY on a broken copy is not counted as false when the copy still does everything the task asks (5 cases). Where it is weak: one checker; a broken copy removes part of a real fix, which is not the same as a wrong change an agent writes; the hand review is by the maintainer; and the case runner is not yet public. Most remaining blocks and UNKNOWNs are checks that break in their own setup or test one way of fixing a problem instead of the result.

## 1. 200 AI-written changes to 23 real libraries (0.3.7)

Each task is a real historical bug fix in a real open-source library. Gemini models wrote the changes; hidden tests that
Apex verify never sees label each one right (93) or wrong (107). One run per change, checker: a signed-in Claude Code,
no API key. [Rows and notes](../benchmark/results/real-libraries-0.3.7).

| | Wrong changes stopped (of 107) | Right changes stopped (of 93) | READY verdicts that were right |
|---|---|---|---|
| The project's tests + the cheating scan only (`--no-model`) | 85 | 10 | (never says READY) |
| **Apex verify 0.3.7** | **107** | **17** | **66 of 66** |
| Apex verify 0.3.6 (same changes, the run before) | 106 | 16 | |

The 107 wrong changes were run once more on the final 0.3.7 code: **107 of 107 caught** again.

**The 17 right-by-label changes it stopped, read one by one.** For each, the checks that blocked it were run again on
**the upstream fix itself**:
- **12: the change really does not do what the task says, and the hidden tests do not test that point.** The upstream fix
  passes the same checks. Examples: a cookie domain change that accepts `".example.com; Secure"` where the task says
  injected attributes must still be rejected; an `X-Forwarded-For` parser that returns an empty address where the task
  says to ignore empty entries; a cookie validator that rejects double-quoted values the task allows in so many words.
- **2: the change's own new test was wrong.** Fixed after this run: such tests still block, but a second look that blames
  the new test makes the verdict UNKNOWN (one of the two is now READY; 11 wrong changes caught this way stay caught).
- **2: run-to-run variation** (READY on a rerun), and **1 check that is wrong** (the upstream fix fails it too).

So: **17 of 93 by the labels; 3 to 5 of 93 counting only Apex verify's own mistakes.** The second figure rests on our
reading of the task texts; the first does not. Quote both.

## 2. 97 real merged pull requests opened by AI coding agents (field study)

Pull requests from public GitHub repositories, opened by agents (Codex, Copilot, Cursor, Claude Code, Devin, others) and
merged. No hidden labels exist here, so this measures **how often Apex verify can give a verdict at all**.

| | 0.3.6 | 0.3.7 |
|---|---|---|
| Got a verdict (READY or NOT READY) | 33 of 77 (43%) | **47 of 78 (60%)** |
| READY | 21 | 38 |
| NOT READY | 12 | 9 |
| UNKNOWN, always with the reason | 44 | 31 |

Where UNKNOWN remains: file checks that find part of a docs or config task missing (they never block), checks that a
second look rejects, languages without check support (Verilog, PowerShell), projects that would not install. The per-pull-request
results are available on request; a write-up is coming.

## 3. 108 changes to 17 small projects (earlier versions)

| | Wrong changes stopped | Good changes wrongly stopped |
|---|---|---|
| Tests + cheating scan | about 8 in 100 | not measured separately |
| Apex verify (0.2.x, Gemini API checker) | about 65 in 100 (52 on the 12 public projects you can rerun) | about 3 in 100 |
| Apex verify 0.3.0, no key (Claude Code) | 19 of 31 on the public projects | 0 of 48 |

Small projects have thin tests, so the checks do most of the work there.

## What was tried and did not work

Kept in [EXPERIMENTS.md](EXPERIMENTS.md): two checkers that must agree, a second independent draft, a probe of
unchanged behaviour, three attempts to cut false alarms, and a corrected headline (2026-11-23,
[here](../benchmark/results/real-projects/README.md)).

## Limits

- One run per change; verdicts vary between runs because the checks are written fresh each time (on one earlier rerun,
  25 of 200 differed). Differences of one or two between versions are within that.
- Gemini models wrote every benchmark change; Apex verify has not been measured on changes written by other agents
  with hidden labels.
- The field study has no ground truth: it shows coverage, not accuracy.
