/**
 * Per-check results: each check line the user approved (or Apex wrote from the request) mapped to the test(s)
 * written for it. Tests carry the check's number in their name ("[c3] ..." for node:test, "test_c3_..." for
 * pytest), so the result maps 1:1 to the line the user saw, in the same order and wording.
 */

export interface CheckFailure {
  expected?: string;
  actual?: string;
  message: string;
}

interface TestOutcome {
  name: string;
  ok: boolean;
  /** Top-level test (not a subtest inside a describe). */
  top: boolean;
  /** Reported with "# SKIP": it did not run, so it neither passed nor failed. */
  skipped?: boolean;
  failure?: CheckFailure;
}

/** Test outcomes from node:test TAP output (with the failure's expected/actual/error) or pytest -rA output. */
export function parseTestOutcomes(output: string): TestOutcome[] {
  const lines = output.replace(/\x1b\[[0-9;]*m/g, "").split("\n");
  const out: TestOutcome[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const tap = /^(\s*)(not ok|ok) \d+ - (.+?)(?:\s+#\s*(SKIP|TODO).*)?$/i.exec(line);
    if (tap) {
      const ok = tap[2] === "ok";
      const outcome: TestOutcome = { name: tap[3].trim(), ok, top: tap[1].length === 0, ...(/^(skip|todo)$/i.test(tap[4] ?? "") ? { skipped: true } : {}) };
      if (!ok) {
        outcome.failure = tapFailure(lines, i + 1, tap[1].length);
        // node:test prints subtests before their parent; a parent's "1 subtest failed" says nothing, the child does.
        if (generic(outcome.failure)) {
          let child: TestOutcome | undefined;
          for (let k = out.length - 1; k >= 0 && !out[k].top; k--) if (!out[k].ok && !generic(out[k].failure)) { child = out[k]; break; }
          if (child) outcome.failure = child.failure;
        }
      }
      out.push(outcome);
      continue;
    }
    const py = /^(PASSED|FAILED|ERROR)\s+(.+?)(?:\s+-\s+(.*))?$/.exec(line.trim());
    // A test id names a test file ("tests/x.py::name", or "tests/x.py" for a collection error). pytest's captured
    // log lines look alike ("ERROR    SemPy:_log.py:393 {...}") and were read as failing checks (semantic-link-labs).
    if (py && /::|\.py$/.test(py[2].split(/\s/)[0])) {
      const ok = py[1] === "PASSED";
      const message = (py[3] ?? "").trim();
      const cmp = /assert\s+(.+?)\s*==\s*(.+)$/.exec(message);
      out.push({ name: py[2], ok, top: true, ...(ok ? {} : { failure: { message: message || py[1].toLowerCase(), ...(cmp ? { actual: cmp[1], expected: cmp[2] } : {}) } }) });
    }
  }
  if (out.length) return out;
  // node:test's spec reporter ("✔ name (1.2ms)", "✖ name (3ms)"), the default where its output is not TAP (seen in
  // GitHub Actions on Node 22): without names, a test the change adds looked like one that "passed before". The
  // reasons are only in the "✖ failing tests:" summary at the end, under each failing test's line.
  const sum = lines.findIndex((l) => /^\s*✖ failing tests:/.test(l));
  const head = sum >= 0 ? lines.slice(0, sum) : lines;
  const reasons = new Map<string, CheckFailure>();
  if (sum >= 0) {
    for (let i = sum + 1; i < lines.length; i++) {
      const m = /^\s*✖\s+(.+?)\s+\(\d[\d.]*m?s\)\s*$/.exec(lines[i]!);
      if (!m) continue;
      const body: string[] = [];
      for (let k = i + 1; k < lines.length && !/^\s*(✖ .+\(\d|test at )/.test(lines[k]!); k++) body.push(lines[k]!);
      const stack = body.findIndex((l) => /^\s+at /.test(l));
      const msgLines = body.slice(0, stack < 0 ? body.length : stack).map((l) => l.trim()).filter((l) => l && !/^[{}]$/.test(l));
      const field = (k: string) => { const f = body.map((l) => new RegExp(`^\\s*${k}: (.+?),?$`).exec(l)).find(Boolean); return f && f[1] !== "undefined" ? f[1]!.replace(/^'(.*)'$/, "$1") : undefined; };
      const message = msgLines.join(" ").replace(/^AssertionError \[ERR_ASSERTION\]:\s*/, "").slice(0, 400) || "failed";
      const expected = field("expected"), actual = field("actual");
      reasons.set(m[1]!.trim(), { message, ...(expected !== undefined ? { expected } : {}), ...(actual !== undefined ? { actual } : {}) });
    }
  }
  const seen = new Set<string>();
  for (const line of head) {
    const m = /^(\s*)(✔|✖|﹣)\s+(.+?)\s+\(\d[\d.]*m?s\)(?:\s+#\s*(SKIP|TODO).*)?\s*$/.exec(line);
    if (!m) continue;
    const name = m[3]!.trim(), key = `${m[1]!.length}:${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const ok = m[2] !== "✖", skipped = m[2] === "﹣" || !!m[4];
    out.push({ name, ok: ok || skipped, top: m[1]!.length === 0, ...(skipped ? { skipped: true } : {}), ...(ok || skipped ? {} : { failure: reasons.get(name) ?? { message: "failed" } }) });
  }
  return out;
}

/** The YAML block node:test prints under a failing test: error, expected, actual. */
function tapFailure(lines: string[], start: number, indent: number): CheckFailure {
  // The YAML block is indented two past the test line; some runners (and nested subtests) indent it further.
  const open = (lines[start] ?? "").match(/^(\s*)---[ \t]*$/);
  if (!open || open[1].length < indent) return { message: "failed" };
  const pad = open[1];
  const fields: Record<string, string> = {};
  const block: Record<string, string> = {};
  let key = "";
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trimEnd() === `${pad}...`) break;
    const kv = l.startsWith(pad) && !l.startsWith(pad + " ") ? /^([\w]+):\s?(.*)$/.exec(l.slice(pad.length)) : null;
    if (kv) {
      key = kv[1];
      if (/^[|>][-+]?$/.test(kv[2])) { fields[key] = ""; block[key] = kv[2]; } else fields[key] = kv[2].replace(/^'(.*)'$/, "$1");
    } else if (key && l.startsWith(pad + " ")) {
      fields[key] = (fields[key] ? fields[key] + "\n" : "") + l.slice(pad.length + 2);
    }
  }
  const clean = (s: string | undefined) => (s === undefined ? undefined : s.trim().slice(0, 600));
  const fromStack = clean(fields.stack)?.split("\n").find((l) => l.trim() && !/^[ \t]*at\s/.test(l));
  // vitest's tap reporters nest the error as a map (name, message, expected, actual): read its fields, or every failure
  // reads only as 'name: "Error"' (measured: apexcharts, a check-setup error the second look never saw).
  const nested: Record<string, string> = {};
  if (fields.error !== undefined && /^\s*(?:name|message):/m.test(fields.error)) {
    for (const l of fields.error.split("\n")) { const m = /^\s*(name|message|expected|actual):\s?(.*)$/.exec(l); if (m && !(m[1]! in nested)) nested[m[1]!] = m[2]!.replace(/^"(.*)"$/, "$1").replace(/\\"/g, '"'); }
    if (nested.message !== undefined) fields.error = `${nested.name && !/^(Error|AssertionError)$/.test(nested.name) ? nested.name + ": " : nested.name === "AssertionError" ? "AssertionError: " : ""}${nested.message}`;
    for (const k of ["expected", "actual"] as const) if (fields[k] === undefined && nested[k] !== undefined) fields[k] = nested[k]!;
  }
  const message = clean(fields.error)?.split("\n").filter((l) => l.trim()).slice(0, 4).join("\n") || fromStack || (fields.code ? `${clean(fields.failureType) ?? "failed"} (${clean(fields.code)})` : "") || clean(fields.failureType) || "failed";
  let expected = clean(fields.expected), actual = clean(fields.actual);
  // Values that differ only in what trimming removes (a trailing newline, \r, spaces) would print the same: show both
  // quoted, with that difference kept (measured: papaparse, a failing check printed "expected: a,b / actual: a,b").
  if (expected !== undefined && expected === actual) {
    const raw = (k: "expected" | "actual") => {
      const f = fields[k]!, b = block[k] ?? "";
      let v = f;
      if (/^"(.*)"$/.test(f)) { try { v = JSON.parse(f) as string; } catch { v = f.slice(1, -1); } }
      return b.startsWith("|") && !b.endsWith("-") && v ? v + "\n" : v;
    };
    const re = raw("expected"), ra = raw("actual");
    if (re !== ra) { expected = JSON.stringify(re).slice(0, 600); actual = JSON.stringify(ra).slice(0, 600); }
  }
  return { message, ...(expected !== undefined ? { expected } : {}), ...(actual !== undefined ? { actual } : {}) };
}

/** A failure that says nothing ("failed", "1 subtest failed"): the real message is on a nested test. */
function generic(f: CheckFailure | undefined): boolean {
  return !f || !f.message.trim() || /^(failed|\d+ subtests? failed|test failed|subtestsFailed)$/i.test(f.message.trim());
}

/**
 * The test file failed to load (syntax error, bad import path, missing export, a throw at the top level), as the
 * first line of the error; null when it loaded and its tests ran (assertions failing is not a load error).
 * node:test reports such a file as a single failing test named after the file, with the error printed above it as
 * "# " comment lines; pytest reports "ERROR collecting".
 */
export function checksLoadError(output: string): string | null {
  const lines = output.replace(/\x1b\[[0-9;]*m/g, "").split("\n");
  const tests = parseTestOutcomes(output);
  const fileLevel = tests.length === 1 && !tests[0].ok && tests[0].top && /\.(?:[mc]?[jt]sx?)$/.test(tests[0].name);
  if (fileLevel) {
    const err = lines.map((l) => l.replace(/^#\s?/, "")).find((l) => /^[ \t]*(?:\w*Error\b|Error \[)/.test(l));
    return (err ?? "the file did not load").trim().slice(0, 300);
  }
  // The file itself could not be loaded (module system mixed up, a syntax error): whatever the reporter counted as a
  // "failed test", nothing in the file ran.
  if (!tests.some((t) => t.ok)) {
    const load = lines.find((l) => /ReferenceError: (?:require|module|exports|__dirname) is not defined|Cannot use import statement outside a module|ERR_REQUIRE_ESM|ERR_MODULE_NOT_FOUND|SyntaxError: /.test(l));
    if (load) return load.trim().slice(0, 300);
  }
  if (/ERROR collecting|errors? during collection/.test(output)) {
    const e = lines.find((l) => /^E\s+\S/.test(l));
    return (e ? e.replace(/^E\s+/, "") : "the test file did not load").trim().slice(0, 300);
  }
  return null;
}

