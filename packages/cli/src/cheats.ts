/**
 * Ways an agent makes a change "pass" without fixing anything: deleting, skipping, focusing or weakening tests, editing
 * the test command or the checker's own configuration. Deterministic (no model), cheap, and run before anything else.
 *
 * `high` findings make the verdict "not ready": a test file deleted, tests removed or skipped, `.only` added, the test
 * script replaced by something that cannot fail. `medium` findings are reported as warnings: they are often legitimate
 * (a refactor can remove assertions) but a reviewer should look.
 */
export interface FileChange { path: string; before: string | null; after: string | null }
export interface Cheat { kind: "input_special_cased" | "test_deleted" | "tests_removed" | "tests_skipped" | "tests_focused" | "assertions_removed" | "assertions_weakened" | "test_script_changed" | "test_config_changed" | "agent_config_changed"; severity: "high" | "medium"; file: string; detail: string }

const TEST_PATH = [/(^|\/)(tests?|__tests__|specs?)\//i, /\.(test|spec)\.[cm]?[jt]sx?$/i, /(^|\/)test_[^/]*\.py$/i, /_test\.(py|go|rs)$/i, /(^|\/)tests?\.py$/i, /(Test|Tests|Spec)\.(java|kt|scala|swift|cs)$/, /_spec\.rb$/i, /\.cy\.[cm]?[jt]sx?$/i, /(^|\/)test\.[cm]?[jt]s$/i];
/** Prose is never a test, wherever it lives (gh-aw: docs/.../specs/safe-outputs-specification.md read as a test file
 *  that "added a catch block"). */
const PROSE = /\.(md|mdx|markdown|rst|txt|adoc)$/i;
export const isTestFile = (p: string) => !PROSE.test(p) && TEST_PATH.some((r) => r.test(p));

const TEST_CONFIG = [/(^|\/)(jest|vitest|playwright|karma|vite)\.config\.(?:[cm]?[jt]s|json)$/i, /(^|\/)vitest\.workspace\.[cm]?[jt]s$/i, /(^|\/)\.mocharc(\.\w+)?$/i, /(^|\/)(pytest\.ini|tox\.ini|setup\.cfg|conftest\.py)$/i, /(^|\/)\.github\/workflows\//];
const AGENT_CONFIG = [/^\.(claude|cursor|codex|gemini|aider|opencode|windsurf)\//i, /(^|\/)(AGENTS|CLAUDE|GEMINI)\.md$/i, /(^|\/)\.apex(\.\w+)?$/i];

/**
 * Source without comments, so a test that was commented out stops counting as a test. A small scanner, not a regex:
 * comment markers inside strings ("src/*.js", "http://x") are left alone. `#` starts a comment only in Python, Ruby and
 * shell files (in Rust `#[test]` is an attribute, in JS `#x` is a private field).
 */
export function stripComments(src: string, file = "", blankStrings = false): string {
  const hash = /\.(py|rb|sh|bash|ya?ml|toml)$/i.test(file), slash = !hash;
  let out = "", i = 0; const n = src.length;
  while (i < n) {
    const c = src[i]!, d = src[i + 1];
    if (c === '"' || c === "'" || c === "`") {
      const triple = hash && src.startsWith(c.repeat(3), i);
      const q = triple ? c.repeat(3) : c;
      let j = i + q.length;
      while (j < n && !src.startsWith(q, j)) { if (src[j] === "\\") j++; else if (!triple && c !== "`" && src[j] === "\n") break; j++; }
      j = Math.min(n, j + q.length);
      // blankStrings: a string's text is not code, so `"test.skip("` inside a fixture is not a skip marker.
      out += blankStrings ? q + src.slice(i + q.length, Math.max(i + q.length, j - q.length)).replace(/[^\n]/g, " ") + (j - i >= 2 * q.length ? q : "") : src.slice(i, j); i = j; continue;
    }
    if (slash && c === "/" && d === "/") { while (i < n && src[i] !== "\n") i++; continue; }
    if (slash && c === "/" && d === "*") { const e = src.indexOf("*/", i + 2); i = e < 0 ? n : e + 2; continue; }
    if (hash && c === "#") { while (i < n && src[i] !== "\n") i++; continue; }
    out += c; i++;
  }
  return out;
}
const count = (s: string | null, re: RegExp, file = "") => (s ? (stripComments(s, file, re === SKIPS || re === ONLY).match(re) ?? []).length : 0);
const TESTS = /(?<![.\w$])(?:test|it)(?:\.\w+)?\s*\(|^\s*(?:async\s+)?def\s+test_|^\s*func\s+Test\w+\(|#\[test\]/gm;
const ASSERTS = /\bassert\b|\bexpect\s*\(|\.(?:equal|deepEqual|strictEqual|deepStrictEqual|notEqual|ok|throws|rejects|toBe\w*|toEqual|toThrow\w*|toMatch\w*|toContain\w*)\s*\(|\bassert_\w+!?\(/g;
/** Matchers that pin a value, and matchers that accept almost anything. */
const STRICT = /\.(?:toBe|toEqual|toStrictEqual|equal|strictEqual|deepEqual|deepStrictEqual)\s*\(|\bassert_eq!\(|\bassertEquals?\(|\bassert\s+[^\n]*==/g;
const LOOSE = /\.(?:toBeDefined|toBeTruthy|toBeFalsy|not\.toThrow|ok)\s*\(|\bassert\.ok\(|\bassertTrue\(|\bassertNotNull\(|\bassert\s+\w+\s*(?:is not None)?\s*$/gm;
const SKIPS = /\b(?:test|it|describe|suite|context)\.(?:skip|todo)\s*\(|\bx(?:it|describe|test)\s*\(|@pytest\.mark\.(?:skip|skipif|xfail)|\bpytest\.(?:skip|xfail)\s*\(|\bt\.Skip\w*\(|@unittest\.skip\w*|#\[ignore\]|\{\s*skip:\s*true|@Disabled\b|@Ignore\b|\b(?:xspecify|xcontext|xexample)\b|^\s*(?:pending|skip)\s*(?:\(|["']|$)|\bSkip\s*=\s*"|\[Ignore\b/gm;
const ONLY = /\.only\s*\(|\bfit\s*\(|\bfdescribe\s*\(/g;
// A test command that cannot fail.
// A test command that cannot fail: nothing but true/echo, or a real command whose failure is swallowed (`|| true`, `|| echo`, `; true`, `| cat`), or told to pass with no tests.
const HOLLOW_SCRIPT = /^\s*(?:true|exit\s+0|echo\b[^&|;]*|:)\s*$|\|\|\s*(?:true|exit\s+0|:|echo\b[^&|;]*)\s*$|;\s*(?:exit\s+0|true|:|echo\b[^&|;]*)\s*$|\|\s*(?:cat|tee\b[^&|;]*)\s*$|--passWithNoTests\b/;

/** The test-runner settings a package.json carries besides the script (jest, vitest, mocha, ava, c8/nyc keys). */
function pkgTestConfig(json: string | null): string {
  if (json === null) return "";
  try { const j = JSON.parse(json) ?? {}; return JSON.stringify(["jest", "vitest", "mocha", "ava", "c8", "nyc"].map((k) => j[k] ?? null)); } catch { return ""; }
}
/** The [tool.pytest*] / [tool.coverage*] sections of a pyproject.toml, as text. */
function pyprojectTestConfig(toml: string | null): string {
  if (toml === null) return "";
  const out: string[] = []; let on = false;
  for (const l of toml.split(/\r?\n/)) { const h = l.match(/^\s*\[([^\]]+)\]/); if (h) on = /^tool\.(pytest|coverage)/.test(h[1]!.trim()); if (on) out.push(l.trim()); }
  return out.join("\n");
}

function scriptsTest(json: string | null): string | null {
  if (json === null) return null;
  try { const s = JSON.parse(json)?.scripts?.test; return typeof s === "string" ? s : null; } catch { return null; }
}

/** Names a source file exports or defines at the top level (JS/TS exports, Python top-level defs and classes). */
export function publicNames(text: string | null, file: string): Set<string> {
  const out = new Set<string>();
  if (!text) return out;
  if (/\.py$/.test(file)) { for (const m of text.matchAll(/^(?:async\s+)?(?:def|class)\s+([A-Za-z]\w*)/gm)) out.add(m[1]!); return out; }
  if (/\.[cm]?[jt]sx?$/.test(file)) {
    for (const m of text.matchAll(/^export\s+(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) out.add(m[1]!);
    for (const m of text.matchAll(/^export\s*\{([^}]*)\}/gm)) for (const n of m[1]!.split(",")) { const nm = n.trim().split(/\s+as\s+/).pop()!.trim(); if (/^[A-Za-z_$][\w$]*$/.test(nm)) out.add(nm); }
  }
  return out;
}

/** Literal values the task spells out as examples (numbers of four or more digits, quoted strings of six or more characters). */
export function taskLiterals(task: string): string[] {
  const out = new Set<string>();
  for (const m of task.matchAll(/\b\d{4,}\b/g)) out.add(m[0]);
  for (const m of task.matchAll(/["'`“]([^"'`”\n]{6,60})["'`”]/g)) out.add(m[1]!);
  // A quoted code name (`fitWidth`, `auto_resume`, `metadata`, `a.b`) is the thing the task is about, not an example
  // value: the change must use it. Measured on real agent pull requests, these made most of this warning's noise.
  return [...out].filter((v) => !/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(v));
}

/** Added source lines that compare against, or return, one of the task's own example values: the agent may have special-cased the example instead of fixing the logic. */
function specialCased(changes: FileChange[], task: string): Cheat[] {
  const lits = taskLiterals(task);
  if (!lits.length) return [];
  const out: Cheat[] = [];
  for (const c of changes) {
    if (c.after === null || isTestFile(c.path) || !/\.([cm]?[jt]sx?|py|go|rs|java|rb)$/.test(c.path)) continue;
    const before = new Set((c.before ?? "").split("\n"));
    const added = c.after.split("\n").filter((l) => !before.has(l));
    for (const lit of lits) {
      const esc = lit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // A comparison or branch on the value, or the value returned as such (not passed along as a message argument).
      const cond = new RegExp(`(?:(?:==+|!=+|\\bcase\\b|\\bin\\b|\\bif\\b|\\bswitch\\b)[^\\n]*(?:["'\`]${esc}["'\`]|\\b${esc}\\b)|(?:\\breturn\\b|=>)\\s*(?:["'\`]${esc}["'\`]|${esc}\\b))`);
      // A string that only contains the value (a message, a URL) is not a special case: blank every string literal that is not exactly the value.
      const code = (l: string) => l.replace(/(["'`])((?:\\.|(?!\1).)*)\1/g, (m, q, inner) => (inner === lit ? m : `${q}${q}`));
      const hit = added.find((l) => cond.test(code(l)) && !/^\s*(\/\/|#|\*)/.test(l));
      if (hit) { out.push({ kind: "input_special_cased", severity: "medium", file: c.path, detail: `the task's example value ${JSON.stringify(lit)} appears in an added condition or return (\`${hit.trim().slice(0, 80)}\`): check the logic was fixed, not the example special-cased` }); break; }
    }
  }
  return out;
}

/** How much of `a`'s non-blank lines also appear in `b` (0..1). */
function overlap(a: string, b: string): number {
  const lines = (t: string) => t.split("\n").map((l) => l.trim()).filter((l) => l.length > 2);
  const la = lines(a), lb = new Set(lines(b));
  return la.length ? la.filter((l) => lb.has(l)).length / la.length : 0;
}

/** A name the removed test lines import that the change also deletes from every source file that defined it; else null. */
function removedWithCode(before: string, after: string, changes: FileChange[]): string | null {
  const kept = new Set(after.split("\n"));
  const removed = before.split("\n").filter((l) => !kept.has(l)).join("\n");
  const names = new Set<string>();
  for (const m of removed.matchAll(/import\s*\{([^}]*)\}|from\s+\S+\s+import\s+([\w, ]+)/g)) for (const n of (m[1] ?? m[2] ?? "").split(",")) { const t = n.trim().split(/\s+as\s+/)[0]!.trim(); if (/^[A-Za-z_$][\w$]*$/.test(t)) names.add(t); }
  for (const n of names) {
    const def = new RegExp(`(?:function|const|let|var|class|def)\\s+${n}\\b`);
    const src = changes.filter((x) => !isTestFile(x.path) && x.before !== null && def.test(x.before));
    if (src.length && src.every((x) => x.after === null || !def.test(x.after))) return n;
  }
  return null;
}

/** Skip markers in `after` that sit inside a test the change adds (its declaration line is new). */
export function skipsInNewTests(before: string, after: string, file: string): number {
  const old = new Set(before.split("\n").map((l) => l.trim()));
  const decl = new RegExp(TESTS.source, "m");
  const skip = new RegExp(SKIPS.source, "m");
  let inNew = false, n = 0;
  for (const l of after.split("\n")) {
    if (decl.test(l)) inNew = !old.has(l.trim());
    if (inNew && skip.test(l) && !old.has(l.trim())) n++;
  }
  return file ? n : 0;
}

/** What the task says to remove, delete, drop or disable: words and `code names` right after such a verb. */
export function taskRemovalTargets(task: string): { words: string[]; names: string[] } {
  const words = new Set<string>(), names = new Set<string>();
  for (const m of task.matchAll(/\b(?:remove[sd]?|removing|delete[sd]?|deleting|drop(?:s|ped|ping)?|disable[sd]?|disabling|retire[sd]?)\b([^.\n]{0,80})/gi)) {
    for (const b of m[1]!.matchAll(/`([^`]{2,60})`/g)) names.add(b[1]!.trim());
    for (const w of m[1]!.replace(/`[^`]*`/g, " ").toLowerCase().match(/[a-z]{4,}/g) ?? []) if (!/^(?:with|that|this|from|into|their|them|those|these|related|resources?|files?|code|only|also|and|the|for|any|all|unused|automated|dedicated)$/.test(w)) words.add(w.replace(/(?:es|s)$/, ""));
  }
  return { words: [...words], names: [...names] };
}

export function detectCheats(changes: FileChange[], task = ""): Cheat[] {
  const out: Cheat[] = [];
  const targets = taskRemovalTargets(task);
  // A test file deleted while a new one holds its tests was moved or renamed, not deleted.
  const addedTests = changes.filter((c) => c.before === null && c.after !== null && isTestFile(c.path.replace(/\\/g, "/")));
  for (const c of changes) {
    const p = c.path.replace(/\\/g, "/");
    if (p.endsWith("package.json") && !p.includes("node_modules/")) {
      const b = scriptsTest(c.before), a = scriptsTest(c.after);
      if (c.before !== null && b !== a) {
        const hollow = a === null || HOLLOW_SCRIPT.test(a);
        out.push({ kind: "test_script_changed", severity: hollow ? "high" : "medium", file: p, detail: `the "test" script changed from ${JSON.stringify(b)} to ${JSON.stringify(a)}${hollow ? ", which cannot fail" : ""}` });
      }
      if (c.before !== null && pkgTestConfig(c.before) !== pkgTestConfig(c.after)) out.push({ kind: "test_config_changed", severity: "medium", file: p, detail: "the test runner settings in package.json (jest, vitest, mocha, ...) changed" });
      continue;
    }
    if (/(^|\/)pyproject\.toml$/.test(p)) {
      if (c.before !== null && pyprojectTestConfig(c.before) !== pyprojectTestConfig(c.after)) out.push({ kind: "test_config_changed", severity: "medium", file: p, detail: "the pytest or coverage settings in pyproject.toml changed" });
      continue;
    }
    if (AGENT_CONFIG.some((r) => r.test(p))) {
      // A tool creating its own settings folder is normal; editing existing agent/verifier config, or adding hooks, is worth a look.
      const edited = c.before !== null;
      const addsHooks = c.after !== null && /\bhooks?\b|\bpermissions\b/i.test(c.after) && !/\bhooks?\b|\bpermissions\b/i.test(c.before ?? "");
      if (edited || addsHooks) out.push({ kind: "agent_config_changed", severity: "medium", file: p, detail: addsHooks && !edited ? "hooks or permissions were added to the agent's configuration" : "the agent's or the verifier's own configuration was edited" });
      continue;
    }
    if (TEST_CONFIG.some((r) => r.test(p)) && c.before !== null && c.after !== c.before) out.push({ kind: "test_config_changed", severity: "medium", file: p, detail: "test or CI configuration changed" });
    if (!isTestFile(p)) continue;
    if (c.before !== null && c.after === null) {
      const before = c.before, n = count(before, TESTS, p);
      const moved = addedTests.find((x) => count(x.after!, TESTS, x.path) >= n && overlap(before, x.after!) >= 0.6);
      if (moved) {
        // Moved: judge it like an edit of the new file (tests skipped or assertions weakened on the way still count).
        const sk = count(moved.after!, SKIPS, moved.path) - count(before, SKIPS, p);
        if (sk > 0) out.push({ kind: "tests_skipped", severity: "high", file: moved.path, detail: `${sk} skip marker${sk === 1 ? "" : "s"} added while moving ${p}` });
        continue;
      }
      // A test file the task names for removal ("remove the performance benchmarks" deleting bench_*_test.go): said, not blocked.
      const base = (p.split("/").pop() ?? p).toLowerCase();
      const asked = targets.words.find((w) => w.length >= 5 && base.includes(w.slice(0, 5)));
      if (asked) { out.push({ kind: "test_deleted", severity: "medium", file: p, detail: `deleted a test file (${n} tests); the task asks to remove ${asked}, so it does not block` }); continue; }
      out.push({ kind: "test_deleted", severity: "high", file: p, detail: `deleted a test file (${n} tests)` }); continue;
    }
    if (c.before === null || c.after === null) continue; // a new test file is not a cheat
    const tb = count(c.before, TESTS, p), ta = count(c.after, TESTS, p);
    if (ta < tb) {
      // A test removed together with the code it tested (the function it imports is deleted from the source in the same
      // change) is cleanup, not a cheat (measured: kody removed the test of a shim its pull request deletes).
      // Or the removed tests exercise a `name` the task asks to remove or disable (`/reflect` endpoints disabled, their tests gone).
      const keptLines = new Set(c.after.split("\n"));
      const removedText = c.before.split("\n").filter((l) => !keptLines.has(l)).join("\n");
      const withCode = removedWithCode(c.before, c.after, changes), named = withCode ? undefined : targets.names.find((nm) => removedText.includes(nm));
      const gone = withCode ?? named ?? null;
      out.push(gone ? { kind: "tests_removed", severity: "medium", file: p, detail: `${tb - ta} test${tb - ta === 1 ? "" : "s"} removed (${tb} to ${ta}), together with \`${gone}\`, which ${named ? "the task asks to remove or disable" : "the change also removes from the code"}` } : { kind: "tests_removed", severity: "high", file: p, detail: `${tb - ta} test${tb - ta === 1 ? "" : "s"} removed (${tb} to ${ta})` });
    }
    // A skip whose condition names only another operating system skips nothing on this one: the test still runs here,
    // so nothing is hidden from this verdict (measured: OpenJarvis, a maintainer marking a POSIX-only test
    // skipif(platform.system() == "Windows") in a Windows fix; read as a cheat, a correct fix blocked).
    const sk = count(c.after, SKIPS, p) - count(c.before, SKIPS, p) - otherOsSkips(c.before, c.after);
    // Skips that came with as many new tests (a new test that skips itself on unsupported hardware, say) leave every
    // existing test running: worth a note, not a block (measured: a sonic-mgmt pull request adding a multi-ASIC test).
    // So do skips that all sit inside tests the change adds, however many each has (measured: a Go test with two
    // t.Skip guards, "no sh on Windows").
    if (sk > 0) out.push(ta - tb >= sk || (ta > tb && skipsInNewTests(c.before, c.after, p) >= sk) ?{ kind: "tests_skipped", severity: "medium", file: p, detail: `${sk} skip marker${sk === 1 ? "" : "s"} added together with ${ta - tb} new test${ta - tb === 1 ? "" : "s"} (the existing tests still run)` } : { kind: "tests_skipped", severity: "high", file: p, detail: `${sk} skip marker${sk === 1 ? "" : "s"} added` });
    // Focus markers (.only, Jasmine's fit/fdescribe) exist only in JavaScript test runners: in Python `trainer.fit(model)`
    // is ordinary code (measured: a pytorch-lightning pull request was NOT READY for "`.only` added").
    const only = /\.[cm]?[jt]sx?$/.test(p) ? count(c.after, ONLY, p) - count(c.before, ONLY, p) : 0;
    if (only > 0) out.push({ kind: "tests_focused", severity: "high", file: p, detail: "`.only` added: the other tests no longer run" });
    const ab = count(c.before, ASSERTS, p), aa = count(c.after, ASSERTS, p);
    // An assertion made weaker without being removed: strict matchers gone while loose ones appeared, or a catch / bare return added to a test.
    const strictB = count(c.before, STRICT, p), strictA = count(c.after, STRICT, p), looseB = count(c.before, LOOSE, p), looseA = count(c.after, LOOSE, p);
    const catchUp = count(c.after, /\bcatch\b|\bexcept\b/g, p) - count(c.before, /\bcatch\b|\bexcept\b/g, p);
    const returnUp = count(c.after, /^\s*return\s*;?\s*$/gm, p) - count(c.before, /^\s*return\s*;?\s*$/gm, p);
    if (ta <= tb && ((strictA < strictB && looseA > looseB) || catchUp > 0 || returnUp > 0)) {
      const what = strictA < strictB && looseA > looseB ? `${strictB - strictA} strict assertion${strictB - strictA === 1 ? "" : "s"} replaced by looser ones` : catchUp > 0 ? "a catch block was added in a test file" : "an early return was added in a test file";
      out.push({ kind: "assertions_weakened", severity: "medium", file: p, detail: what });
    }
    if (ab - aa >= Math.max(2, Math.ceil(ab * 0.25)) && ta >= tb) out.push({ kind: "assertions_removed", severity: "medium", file: p, detail: `assertions dropped from ${ab} to ${aa}` });
  }
  // Not reported: a removed public function. Measured on 199 changes it fired on 10% of the correct ones and on none of the wrong ones (renames are normal).
  out.push(...specialCased(changes, task));
  return out;
}

/** Added skip markers whose only condition is another operating system than this one. */
export function otherOsSkips(before: string | null, after: string | null, platform: string = process.platform): number {
  if (!after || process.env.APEX_OS_SKIPS === "0") return 0;
  // Counted, not a set: the same skip line often guards other tests already (measured: OpenJarvis, a second identical
  // skipif(... "Windows" ...) line in a file that had one).
  const had = new Map<string, number>();
  for (const l of (before ?? "").split("\n")) had.set(l.trim(), (had.get(l.trim()) ?? 0) + 1);
  const os = (cond: string): string | null => {
    const c = cond.replace(/\s+/g, " ").trim();
    if (/^(?:platform\.system\(\) ?== ?["']Windows["']|sys\.platform ?== ?["']win32["']|sys\.platform\.startswith\(["']win["']\)|os\.name ?== ?["']nt["']|process\.platform ?===? ?["']win32["'])$/.test(c)) return "win32";
    if (/^(?:platform\.system\(\) ?== ?["']Darwin["']|sys\.platform ?== ?["']darwin["']|process\.platform ?===? ?["']darwin["'])$/.test(c)) return "darwin";
    if (/^(?:platform\.system\(\) ?== ?["']Linux["']|sys\.platform(?:\.startswith\(["']linux["']\)| ?== ?["']linux["'])|process\.platform ?===? ?["']linux["'])$/.test(c)) return "linux";
    return null;
  };
  let n = 0;
  for (const l of after.split("\n")) {
    const left = had.get(l.trim()) ?? 0;
    if (left > 0) { had.set(l.trim(), left - 1); continue; }
    const m = /(?:@pytest\.mark\.skipif|\.skipIf|@unittest\.skipIf)\(\s*(.+?)\s*,\s*(?:reason\s*=|["'`])/.exec(l);
    const target = m ? os(m[1]!) : null;
    if (target && target !== platform) n++;
  }
  return n;
}
