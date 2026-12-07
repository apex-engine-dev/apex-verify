import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { detectTestRunner, readTestOutput, checksOnlyRunner } from "./index.js";
import { parseTestOutcomes } from "./check-results.js";
import { countTests, setupOnly, runAcceptance } from "./proof-gate.js";

const hasPytest = (() => { try { execFileSync("python3", ["-m", "pytest", "--version"], { stdio: "pipe" }); return true; } catch { return false; } })();

test("results are read from node:test, jest, vitest, mocha and pytest output", () => {
  assert.deepEqual(readTestOutput("ok 1 - a\nnot ok 2 - b\nok 3 - c\n", true), { passed: 2, failed: 1, failedNames: ["b"] });
  const jest = "FAIL src/cart.test.js\n  ● cart › adds tax\n\n    expect(received).toBe(expected)\n\nTests:       1 failed, 5 passed, 6 total\n";
  assert.deepEqual(readTestOutput(jest, true), { passed: 5, failed: 1, failedNames: ["cart › adds tax", "src/cart.test.js"] });
  const vitest = " ✓ src/a.test.ts (3)\n × src/b.test.ts > totals > rounds 12ms\n\n Test Files  1 failed | 1 passed (2)\n      Tests  1 failed | 5 passed (6)\n";
  const v = readTestOutput(vitest, true);
  assert.equal(v.passed, 5); assert.equal(v.failed, 1); assert.ok(v.failedNames.some((n) => /rounds/.test(n)));
  assert.deepEqual(readTestOutput("  5 passing (12ms)\n  2 failing\n", true), { passed: 5, failed: 2, failedNames: [] });
  const py = "..F.\nFAILED tests/test_cart.py::test_tax - assert 1 == 2\n1 failed, 3 passed in 0.04s\n";
  assert.deepEqual(readTestOutput(py, true), { passed: 3, failed: 1, failedNames: ["tests/test_cart.py::test_tax"] });
  assert.deepEqual(readTestOutput("4 passed in 0.02s\n", false), { passed: 4, failed: 0, failedNames: [] });
  // A run that crashed or timed out without naming a failure still fails.
  assert.equal(readTestOutput("Segmentation fault", true).failed, 1);
  assert.equal(readTestOutput("ok 1 - a\n", true).failed, 1);
});

test("the project's own test command is found: npm test with dependencies, node:test, pytest, or none", async () => {
  const mk = async (files: Record<string, string>) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "apex-runner-"));
    for (const [f, body] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(dir, f)), { recursive: true }); await fs.writeFile(path.join(dir, f), body); }
    return dir;
  };
  const jest = await mk({ "package.json": '{"scripts":{"test":"jest"}}', "node_modules/.keep": "", "src/a.test.ts": "" });
  assert.deepEqual((await detectTestRunner(jest))?.command, ["npm", "test", "--silent"]);
  const noDeps = await mk({ "package.json": '{"scripts":{"test":"vitest run"}}', "src/a.test.ts": "" });
  assert.equal(await detectTestRunner(noDeps), null, "dependencies not installed: the tests cannot run");
  const node = await mk({ "package.json": '{"scripts":{"test":"node --test"}}', "tests/a.test.js": 'import test from "node:test";' });
  assert.equal((await detectTestRunner(node))?.kind, "node");
  const py = await mk({ "cart.py": "", "tests/test_cart.py": "" });
  assert.equal((await detectTestRunner(py))?.kind, hasPytest ? "pytest" : undefined, "pytest only when it is installed");
  assert.equal(await detectTestRunner(await mk({ "README.md": "hi" })), null);
});

test("node:test spec reporter (Node 22 default when not TAP) is counted, not read as 0/0", () => {
  const spec = "✔ supports Pashto (0.02ms)\n✔ counter (0.19ms)\n✖ trailing dash (0.06ms)\nℹ tests 3\nℹ suites 0\nℹ pass 2\nℹ fail 1\n";
  const r = readTestOutput(spec, true);
  assert.equal(r.passed, 2);
  assert.equal(r.failed, 1);
  assert.deepEqual(r.failedNames, ["trailing dash"]);
  const cut = "✔ a (1ms)\n✔ b (1ms)\n✔ c (1ms)\n";
  assert.deepEqual([readTestOutput(cut, false).passed, readTestOutput(cut, false).failed], [3, 0]);
  const tap = "TAP version 13\nok 1 - main\n1..84\n# tests 84\n# pass 84\n# fail 0\n";
  assert.equal(readTestOutput(tap, false).passed, 84);
});

test("go test -v output: counted, and failing subtests become TAP with got and want", async () => {
  const { readTestOutput, goToTap } = await import("./test-runner.js");
  const out = [
    "=== RUN   TestSlug", "=== RUN   TestSlug/spaces", '    c_test.go:52: Slugify("A B") = "a_b", want "a-b"', "=== RUN   TestSlug/empty",
    "--- FAIL: TestSlug (0.00s)", "    --- FAIL: TestSlug/spaces (0.00s)", "    --- PASS: TestSlug/empty (0.00s)",
    "=== RUN   TestLower", "--- PASS: TestLower (0.00s)", "FAIL", "FAIL\texample.com/demo\t0.35s", ""].join("\n");
  const r = readTestOutput(out, true);
  assert.equal(r.passed, 1); assert.equal(r.failed, 1);
  const tap = goToTap(out);
  assert.match(tap, /not ok 1 - TestSlug\/spaces/);
  assert.doesNotMatch(tap, /not ok \d+ - TestSlug\n/, "the parent is left out");
  assert.match(tap, /actual: "a_b"/);
  assert.match(tap, /expected: "a-b"/);
  assert.match(tap, /ok 3 - TestLower/);
});

test("go: the check file goes beside the code, in its package", async () => {
  const { goPackageOf } = await import("./test-runner.js");
  assert.deepEqual(goPackageOf(["main.go", "util/a.go", "util/b.go", "go.mod"], () => "package main\n"), { dir: "", pkg: "main" });
  assert.deepEqual(goPackageOf(["util/a.go", "util/b.go", "util/b_test.go", "other/c.go"], () => "package util\n"), { dir: "util", pkg: "util" });
});

test("test runs never see API keys or tokens from the environment (every platform, Windows included)", async () => {
  const { runTests } = await import("./surgical.js");
  process.env.APEX_SECRET_PROBE_TOKEN = "s3cret"; process.env.APEX_SECRET_PROBE_KEY = "s3cret";
  try {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "apex-env-"));
    await fs.writeFile(path.join(dir, "probe.cjs"), 'const leaked = Object.keys(process.env).filter((k) => k.startsWith("APEX_SECRET_PROBE"));\nconsole.log(leaked.length ? "LEAKED " + leaked : "# pass 1\\n# fail 0");\nprocess.exit(leaked.length ? 1 : 0);\n');
    const r = await runTests(dir, ["node", "probe.cjs"], undefined, 30, { sandbox: false });
    assert.equal(r.exitCode, 0, r.output);
    assert.doesNotMatch(r.output, /LEAKED/);
  } finally { delete process.env.APEX_SECRET_PROBE_TOKEN; delete process.env.APEX_SECRET_PROBE_KEY; }
});

test("output made of blank lines does not stall the parsers (no quadratic regex)", async () => {
  const { readTestOutput, goToTap, jestToTap, cargoToTap } = await import("./test-runner.js");
  const big = "\n".repeat(80_000);
  const t0 = Date.now();
  readTestOutput(big, false); goToTap(big); jestToTap(big); cargoToTap(big);
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
});

test("TAP skip/todo are not counted, a pytest id with a space is one test, goToTap follows === CONT", async () => {
  const { readTestOutput, goToTap } = await import("./test-runner.js");
  const { parseTestOutcomes } = await import("./check-results.js");
  const r = readTestOutput("ok 1 - a # SKIP later\nok 2 - b\nnot ok 3 - c # TODO not yet\n", false);
  assert.equal(r.passed, 1); assert.equal(r.failed, 0);
  const py = parseTestOutcomes("FAILED t.py::test_c1_x[hello world] - assert 1 == 2\nPASSED t.py::test_c1_x[abc]\n");
  assert.equal(py.length, 2); assert.equal(py[0]!.ok, false); assert.equal(py[0]!.name, "t.py::test_c1_x[hello world]");
  const out = ["=== RUN   TestA", "=== PAUSE TestA", "=== RUN   TestB", "=== CONT  TestA", "    a_test.go:5: got 1, want 2", "=== CONT  TestB", "--- FAIL: TestA (0.00s)", "--- PASS: TestB (0.00s)", "FAIL", ""].join("\n");
  const tap = goToTap(out);
  assert.match(tap, /not ok 1 - TestA[\s\S]*actual: 1/);
});

test("a Python check file with a docstring before `from __future__` keeps the future import first", async () => {
  const { selfExcludingChecks } = await import("./check-screen.js");
  const code = '"""doc"""\nfrom __future__ import annotations\nimport os\n\ndef test_a():\n    assert True\n';
  const out = selfExcludingChecks(code, true);
  const futureAt = out.indexOf("from __future__"), preludeAt = out.indexOf("__apex_os");
  assert.ok(futureAt >= 0 && preludeAt > futureAt, "the prelude comes after the future import");
});

test("macOS sandbox: shell profiles in the home folder are unreadable, the real node_modules is read-only, and node still runs", { skip: process.platform !== "darwin" }, async () => {
  const { testSandboxProfile, inTestSandbox, runCommand, testSandboxAvailable } = await import("./test-runner.js");
  if (!(await testSandboxAvailable())) return;
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "apex-home-"));
  await fs.writeFile(path.join(home, ".zshrc"), "export SECRET_TOKEN=abc\n");
  await fs.writeFile(path.join(home, ".gitconfig"), "[user]\n\tname = t\n");
  const proj = await fs.mkdtemp(path.join(os.tmpdir(), "apex-proj-"));
  await fs.mkdir(path.join(proj, "node_modules/dep"), { recursive: true });
  await fs.writeFile(path.join(proj, "node_modules/dep/index.js"), "module.exports = 1;\n");
  const copy = await fs.mkdtemp(path.join(os.tmpdir(), "apex-copy-"));
  const js = `const fs=require("fs");const r=(f)=>{try{fs.readFileSync(f);return "read"}catch(e){return "denied"}};const w=(f)=>{try{fs.writeFileSync(f,"x");return "wrote"}catch(e){return "denied"}};console.log(JSON.stringify({zshrc:r(${JSON.stringify(path.join(home, ".zshrc"))}),gitconfig:r(${JSON.stringify(path.join(home, ".gitconfig"))}),nm:w(${JSON.stringify(path.join(proj, "node_modules/dep/index.js"))}),own:w("ok.txt")}))`;
  const profile = testSandboxProfile({ writable: [copy], readable: [proj], readOnly: [path.join(proj, "node_modules")], home });
  const { file, args } = inTestSandbox(profile, process.execPath, ["-e", js]);
  const r = await runCommand(file, args, { cwd: copy, timeoutMs: 30_000 });
  assert.deepEqual(JSON.parse(r.stdout.trim()), { zshrc: "denied", gitconfig: "read", nm: "denied", own: "wrote" }, r.stdout + r.stderr);
});

test("vitest tap: a nested error map gives its message, not 'name: \"Error\"'", () => {
  const out = [
    "TAP version 13", "1..1",
    "not ok 1 - a.spec.ts > draws three panels # time=1ms",
    "    ---", "    error:", "        name: \"Error\"",
    "        message: \"ApexCharts: chart type \\\"bar\\\" is not registered.\"",
    "    at: \"/x/src/ChartFactory.js:179:11\"", "    ...",
  ].join("\n");
  const [r] = parseTestOutcomes(out);
  assert.equal(r?.failure?.message, 'ApexCharts: chart type "bar" is not registered.');
});

test("a Python check file of async tests holds tests", () => {
  assert.equal(countTests("import pytest\n\n@pytest.mark.asyncio\nasync def test_a():\n    assert 1\n\nclass T:\n    async def test_b(self):\n        pass\n", true), 2);
});

test("a runner that found no tests is setup, not a failing check", () => {
  const jest = "No tests found, exiting with code 1\nRun with `--passWithNoTests` to exit with code 0\nNo files found in /tmp/p.\nMake sure Jest's configuration does not exclude this directory.";
  assert.match(setupOnly(jest) ?? "", /no test ran/);
  assert.equal(setupOnly("not ok 1 - adds\n  AssertionError: expected 2 to equal 3"), null);
});

test("checks for a workspace package run inside a copy of the whole repository, so ../../ files are there", async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), "apex-mono-"));
  await fs.mkdir(path.join(repo, "packages/a/test"), { recursive: true });
  await fs.mkdir(path.join(repo, "node_modules"), { recursive: true });
  await fs.writeFile(path.join(repo, "tsconfig.base.json"), "{}");
  await fs.writeFile(path.join(repo, "packages/a/package.json"), JSON.stringify({ name: "a", type: "module" }));
  const code = 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport fs from "node:fs";\nimport path from "node:path";\ntest("root config is there", () => { assert.ok(fs.existsSync(path.join(process.cwd(), "../../tsconfig.base.json"))); });\n';
  const r = await runAcceptance(path.join(repo, "packages/a"), { path: "test/apex-task-check.test.js", code, run: ["node", "--test", "test/apex-task-check.test.js"], py: false, hoist: path.join(repo, "node_modules"), pkg: "packages/a" });
  assert.equal(r.passed, 1, r.failures || r.loadError || "");
});

test("checks for a change made only of Python code run with pytest, even beside a package.json", async (t) => {
  if (process.platform === "win32") { t.skip("posix stand-in python"); return; }
  const d = await fs.mkdtemp(path.join(os.tmpdir(), "apex-pyonly-"));
  await fs.mkdir(path.join(d, ".venv/bin"), { recursive: true });
  await fs.writeFile(path.join(d, ".venv/bin/python"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  await fs.writeFile(path.join(d, "package.json"), "{}");
  await fs.mkdir(path.join(d, "pkg"));
  await fs.writeFile(path.join(d, "pkg/cli.py"), "x = 1\n");
  assert.equal((await checksOnlyRunner(d, ["pkg/cli.py"]))?.kind, "pytest");
  assert.equal((await checksOnlyRunner(d, ["web/app.js"]))?.kind, "node");
});

test("the check writer is told to cover every place the task names, including one named only in passing in the title", async () => {
  const { acceptancePrompt } = await import("./proof-gate.js");
  const p = acceptancePrompt("OpenRouter (and Atlas Cloud) tool_calls use nested shape", "tests/test_apex_task_check.py", true);
  assert.match(p, /its title included/);
  assert.match(p, /in parentheses/);
  assert.match(p, /list them all in a comment at the top of the file/);
});

test("a cache folder linked to another disk is writable in the sandbox through its target, never a folder in home", async () => {
  const { linkedCaches } = await import("./test-runner.js");
  const { mkdtempSync, mkdirSync, symlinkSync, realpathSync } = await import("node:fs");
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "apex-lc-")));
  const home = path.join(root, "home"), caches = path.join(home, "Library", "Caches"), ext = path.join(root, "ext", "go-build"), secret = path.join(home, ".ssh");
  mkdirSync(caches, { recursive: true }); mkdirSync(ext, { recursive: true }); mkdirSync(secret, { recursive: true });
  symlinkSync(ext, path.join(caches, "go-build")); symlinkSync(secret, path.join(caches, "sneaky"));
  assert.deepEqual(linkedCaches([caches], home), [ext]);
});

test("the check writer is told not to require private names a correct change may never touch", async () => {
  const { acceptancePrompt } = await import("./proof-gate.js");
  const p = acceptancePrompt("Allow two search calls, or make the pattern match both phrasings", "tests/test_apex_task_check.py", true);
  assert.match(p, /never require a private name/);
  assert.match(p, /unless the task names it as the thing to change/);
});

test("the check writer is told to read a value where it lives, not search an object's printed text", async () => {
  const { acceptancePrompt } = await import("./proof-gate.js");
  const p = acceptancePrompt("Forward the supplied tools to the generation config", "tests/test_apex_task_check.py", true);
  assert.match(p, /Read a value where it lives/);
  assert.match(p, /never search the printed text/);
});

test("the check writer is told not to swallow exceptions into a failed assertion", async () => {
  const { acceptancePrompt } = await import("./proof-gate.js");
  const p = acceptancePrompt("web_search should return content with every agent", "tests/test_apex_task_check.py", true);
  assert.match(p, /Never catch an exception inside a test/);
});

test("the check writer is told to build objects and call commands the way the project already does", async () => {
  const { acceptancePrompt } = await import("./proof-gate.js");
  const p = acceptancePrompt("Escape quotes in saved credentials", "tests/test_apex_task_check.py", true);
  assert.match(p, /pass every argument it requires/);
  assert.match(p, /pick one the original code already accepts/);
});

test("the check writer is told to compare paths only after resolving them", async () => {
  const { acceptancePrompt } = await import("./proof-gate.js");
  assert.match(acceptancePrompt("List every searched path on failure", "tests/test_apex_task_check.py", true), /Compare file paths only after resolving both sides/);
});

test("the check writer is told never to require a test file", async () => {
  const { acceptancePrompt } = await import("./proof-gate.js");
  assert.match(acceptancePrompt("tests: add tests/cli/test_preset_lookup.py", "tests/test_apex_task_check.py", true), /Never check that a test file exists/);
});

test("the check writer is told to read fields by the names their class defines", async () => {
  const { acceptancePrompt } = await import("./proof-gate.js");
  assert.match(acceptancePrompt("report the extension as ready", "tests/test_apex_task_check.py", true), /never probe a list of guessed field names/);
});

test("checks assert the result a task asks for, not the fix it suggests", async () => {
  const { acceptancePrompt } = await import("./proof-gate.js");
  const p = acceptancePrompt("js(target_id=...) leaks a session per call. Suggested fix: cache the session per target.", "tests/test_apex_task_check.py", true);
  assert.match(p, /Check the result the task asks for, never one way of reaching it/);
  assert.match(p, /caching a session or releasing it after each use/);
});

test("checks are told to keep writes inside a temporary folder", async () => {
  const { acceptancePrompt } = await import("./proof-gate.js");
  assert.match(acceptancePrompt("init writes ~/.app/config.toml", "tests/test_apex_task_check.py", true), /Write files only inside a temporary folder/);
});

test("expected and actual that differ only in a trailing newline are shown apart", async () => {
  const { parseTestOutcomes } = await import("./check-results.js");
  const tap = [
    "not ok 1 - nl",
    "  ---",
    "  error: |-",
    "    Expected values to be strictly equal:",
    "  expected: 'a,b'",
    "  actual: |-",
    "    a,b",
    "    ",
    "  ...",
    "not ok 2 - same",
    "  ---",
    "  expected: 'x'",
    "  actual: 'y'",
    "  ...",
  ].join("\n");
  const [a, b] = parseTestOutcomes(tap);
  assert.equal(a!.failure!.expected, '"a,b"');
  assert.equal(a!.failure!.actual, '"a,b\\n"');
  assert.equal(b!.failure!.expected, "x");
  assert.equal(b!.failure!.actual, "y");
});

test("a project that configures pytest is detected even when its test files are not named test_*.py", { skip: !hasPytest }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "apex-pyconf-"));
  await fs.mkdir(path.join(root, "tests"));
  await fs.writeFile(path.join(root, "tests", "Commit.py"), "def test_a():\n    assert True\n");
  assert.equal(await detectTestRunner(root), null);
  await fs.writeFile(path.join(root, "pyproject.toml"), '[project]\nname = "x"\n\n[tool.pytest.ini_options]\npython_files = "tests/*.py"\n');
  assert.equal((await detectTestRunner(root))?.kind, "pytest");
});

test("pytest's captured log lines are not read as failing checks", () => {
  const out = [
    "------------------------------ Captured log call -------------------------------",
    "ERROR    SemPy:_log.py:393 {'func': 'pkg.f', 'total_seconds': 0.0002}",
    "=========================== short test summary info ============================",
    "FAILED tests/test_apex_task_check.py::test_skips_missing - Exception: not found",
    "ERROR tests/test_broken.py - ImportError: no module",
    "PASSED tests/test_apex_task_check.py::test_keeps_others",
  ].join("\n");
  const names = parseTestOutcomes(out).map((o) => `${o.name}:${o.ok}`);
  assert.deepEqual(names, ["tests/test_apex_task_check.py::test_skips_missing:false", "tests/test_broken.py:false", "tests/test_apex_task_check.py::test_keeps_others:true"]);
});

test("a Go module at the root is a Go project even when a subfolder holds node:test files", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "apex-gojs-"));
  await fs.writeFile(path.join(root, "go.mod"), "module example.com/x\n\ngo 1.22\n");
  await fs.mkdir(path.join(root, "actions", "js"), { recursive: true });
  await fs.writeFile(path.join(root, "actions", "js", "a.test.cjs"), "const test = require('node:test');\n");
  await fs.writeFile(path.join(root, "actions", "js", "b.test.js"), "import test from 'node:test';\n");
  assert.equal((await detectTestRunner(root))?.kind, "go");
});

test("a long check run keeps its summary at the end, where each check's result is read from", async () => {
  const { headTail } = await import("./proof-gate.js");
  const long = "header\n" + "traceback line\n".repeat(10_000) + "ERROR test_apex_task_check.py::test_a - RuntimeError: Timed out while attempting to connect\n";
  const kept = headTail(long, 60_000);
  assert.ok(kept.length <= 60_100);
  assert.deepEqual(parseTestOutcomes(kept).map((o) => o.name), ["test_apex_task_check.py::test_a"]);
  assert.ok(kept.startsWith("header"));
});

test("the checker is told to fake a network client in the form the code calls it", async () => {
  const { acceptancePrompt } = await import("./proof-gate.js");
  assert.match(acceptancePrompt("t", "c.test.js", false), /axios\(url\), is not replaced by faking its \.get method/);
});
