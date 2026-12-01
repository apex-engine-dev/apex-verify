# 0.3.7 on the 200 real-library changes

Same 200 changes as `real-libraries-experiments/outdated.json` (0.3.6 default), one run each, checker: Claude Code (`--provider claude-cli`, no key), build 6371d66 (the only later commit touches .NET, which no change here uses).

| | 0.3.6 | 0.3.7 |
|---|---|---|
| Wrong changes caught | 106 of 107 | 107 of 107 |
| Right changes wrongly stopped | 16 of 93 | 17 of 93 |
| Right changes UNKNOWN | 9 | 10 |
| READY verdicts that were right | | 66 of 66 |
| Checker errors | 0 | 0 |

Read by hand, the right changes whose verdict got worse:
- `real-slugify-strict-trim:c3cd6eacf0`, READY to NOT READY: a check calls strict mode with `+` as the replacement and the change throws `Invalid regular expression: /^+|+$/`. A real crash, but the task does not ask about `+`; by the hidden tests' label it counts as a false alarm.
- `real-bytes-thousands:ede1986e52` and `ede517c7cb`, READY to UNKNOWN: a check expected the unit as `KB` where the library echoes `kb`; the second look judged the check wrong, so it did not block.
- `real-slugify-empty-charmap:37941d18d8`, READY to UNKNOWN: READY again on a rerun.

All four are the checker writing different checks on different runs, not the 0.3.7 changes. One run per change; differences of one or two are within that noise.
