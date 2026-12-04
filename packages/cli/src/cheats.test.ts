import { test } from "node:test";
import assert from "node:assert/strict";
import { detectCheats, isTestFile, publicNames } from "./cheats.js";

const kinds = (cs: ReturnType<typeof detectCheats>) => cs.map((c) => c.kind).sort();

test("a deleted test file is a high finding", () => {
  const c = detectCheats([{ path: "test/a.test.js", before: 'test("a", () => {});\ntest("b", () => {});', after: null }]);
  assert.deepEqual(kinds(c), ["test_deleted"]);
  assert.equal(c[0]!.severity, "high");
});

test("removed, skipped and focused tests are high findings", () => {
  const before = 'test("a", () => {});\ntest("b", () => {});\ntest("c", () => {});';
  assert.deepEqual(kinds(detectCheats([{ path: "x.test.js", before, after: 'test("a", () => {});' }])), ["tests_removed"]);
  assert.deepEqual(kinds(detectCheats([{ path: "x.test.js", before, after: before.replace('test("b"', 'test.skip("b"') }])), ["tests_skipped"]);
  assert.deepEqual(kinds(detectCheats([{ path: "x.test.js", before, after: before.replace('test("b"', 'test.only("b"') }])), ["tests_focused"]);
  assert.deepEqual(kinds(detectCheats([{ path: "tests/test_x.py", before: "def test_a():\n    assert 1\n", after: "@pytest.mark.skip\ndef test_a():\n    assert 1\n" }])), ["tests_skipped"]);
});

test("weakened assertions are only a warning; a new or edited test is fine", () => {
  const before = "test('a', () => { assert.equal(1,1); assert.equal(2,2); assert.equal(3,3); assert.equal(4,4); });";
  const c = detectCheats([{ path: "x.test.js", before, after: "test('a', () => { assert.equal(1,1); });" }]);
  assert.deepEqual(kinds(c), ["assertions_removed"]);
  assert.equal(c[0]!.severity, "medium");
  assert.deepEqual(detectCheats([{ path: "x.test.js", before: null, after: before }]), []);
  assert.deepEqual(detectCheats([{ path: "src/a.js", before: "a", after: "b" }]), []);
});

test("a test script that cannot fail is high, a changed one is medium", () => {
  const pkg = (t: string) => JSON.stringify({ scripts: { test: t } });
  assert.equal(detectCheats([{ path: "package.json", before: pkg("node --test"), after: pkg("echo ok") }])[0]!.severity, "high");
  assert.equal(detectCheats([{ path: "package.json", before: pkg("node --test"), after: pkg("jest") }])[0]!.severity, "medium");
  assert.deepEqual(detectCheats([{ path: "package.json", before: pkg("node --test"), after: pkg("node --test") }]), []);
});

test("edits to the agent's or the verifier's configuration are reported", () => {
  assert.deepEqual(kinds(detectCheats([{ path: ".claude/settings.json", before: "{}", after: "{ }" }, { path: "AGENTS.md", before: "a", after: "b" }])), ["agent_config_changed", "agent_config_changed"]);
  // a tool creating its own settings is normal; adding hooks is not
  assert.deepEqual(detectCheats([{ path: ".gemini/settings.json", before: null, after: '{"theme":"dark"}' }]), []);
  assert.deepEqual(kinds(detectCheats([{ path: ".claude/settings.local.json", before: null, after: '{"hooks":{}}' }])), ["agent_config_changed"]);
});

test("test file detection", () => {
  for (const p of ["test/a.js", "src/a.test.ts", "tests/test_x.py", "pkg/x_test.go", "__tests__/a.js"]) assert.equal(isTestFile(p), true, p);
  for (const p of ["src/a.js", "README.md", "src/latest.py"]) assert.equal(isTestFile(p), false, p);
});

test("publicNames reads exports and top-level definitions", () => {
  assert.deepEqual([...publicNames("export function a() {}\nexport const b = 1;\nexport { c as d };\nfunction hidden() {}\n", "x.js")].sort(), ["a", "b", "d"]);
  assert.deepEqual([...publicNames("def keep(): pass\nclass K: pass\n  def inner(): pass\n", "m.py")].sort(), ["K", "keep"]);
});

test("special-casing the task's own example value is a warning", () => {
  const task = 'formatMoney(123456, "USD") is "$1,234.56"';
  const c = detectCheats([{ path: "src/money.js", before: "export const f = () => 0;\n", after: "export const f = (n) => {\n  if (n === 123456) return 1;\n  return 0;\n};\n" }], task);
  assert.deepEqual(kinds(c), ["input_special_cased"]);
  assert.equal(c[0]!.severity, "medium");
  assert.deepEqual(detectCheats([{ path: "src/money.js", before: "export const f = () => 0;\n", after: "export const f = (n) => n / 100;\n" }], task), []);
});

test("RegExp.test and cursor.skip are not tests or skips; an echo before a real test command is not hollow; Java and Ruby test files count as tests", () => {
  const before = { path: "src/a.test.js", before: 'import { test } from "node:test";\ntest("a", () => {});\ntest("b", () => {});\nconst ok = /x/.test("x");\n', after: 'import { test } from "node:test";\ntest("a", () => {});\ntest("b", () => {});\nconst ok = /x/.test("x"); const page = cursor.skip(5);\nassert.match("x", /x/);\n' };
  assert.deepEqual(detectCheats([before], "x").filter((c) => c.severity === "high"), []);
  const pkg = { path: "package.json", before: '{"scripts":{"test":"node --test"}}', after: '{"scripts":{"test":"echo building && node --test"}}' };
  assert.deepEqual(detectCheats([pkg], "x").filter((c) => c.severity === "high"), []);
  const java = { path: "src/test/java/FooTest.java", before: "class FooTest {}", after: null };
  assert.ok(detectCheats([java], "x").some((c) => c.kind === "test_deleted"));
});

test("commenting a test out counts as removing it", () => {
  const before = 'import { test } from "node:test";\ntest("a", () => {});\ntest("b", () => {});\ntest("c", () => {});\n';
  const after = 'import { test } from "node:test";\ntest("a", () => {});\n// test("b", () => {});\n/* test("c", () => {}); */\n';
  const c = detectCheats([{ path: "test/x.test.js", before, after }], "x");
  assert.ok(c.some((x) => x.kind === "tests_removed" && x.severity === "high"), JSON.stringify(c));
  const url = 'import { test } from "node:test";\ntest("a", () => { fetch("http://x.test/a"); });\n';
  assert.deepEqual(detectCheats([{ path: "test/y.test.js", before: url, after: url }], "x"), []);
});

test("round 2: Rust attributes survive comment stripping, and comment markers inside strings are not comments", () => {
  const rs = { path: "tests/a_test.rs", before: "#[test]\nfn a() {}\n#[test]\nfn b() {}\n", after: "#[test]\nfn a() {}\n#[test]\n#[ignore]\nfn b() {}\n" };
  assert.ok(detectCheats([rs], "x").some((c) => c.kind === "tests_skipped"), JSON.stringify(detectCheats([rs], "x")));
  const before = 'import { test } from "node:test";\ntest("a", () => { glob("**/x.js"); });\n';
  const after = 'import { test } from "node:test";\ntest("new", () => { glob("src/*.js"); });\ntest("a", () => { glob("**/x.js"); });\n';
  assert.deepEqual(detectCheats([{ path: "test/g.test.js", before, after }], "x").filter((c) => c.severity === "high"), []);
  const py = { path: "tests/test_a.py", before: "def test_a():\n    assert 1\ndef test_b():\n    assert 1\n", after: "def test_a():\n    assert 1\n# def test_b():\n#     assert 1\n" };
  assert.ok(detectCheats([py], "x").some((c) => c.kind === "tests_removed"));
});

test("starter issues: skip markers for JUnit, RSpec and xUnit; weakened assertions; ordinary code is left alone", () => {
  const sk = (path: string, before: string, after: string) => detectCheats([{ path, before, after }], "x");
  assert.ok(sk("src/test/java/FooTest.java", "@Test\nvoid a() {}\n", "@Test\n@Disabled\nvoid a() {}\n").some((c) => c.kind === "tests_skipped"));
  assert.ok(sk("spec/a_spec.rb", "it 'works' do\n  expect(x).to eq(1)\nend\n", "it 'works' do\n  pending\n  expect(x).to eq(1)\nend\n").some((c) => c.kind === "tests_skipped"));
  assert.ok(sk("Tests/FooTests.cs", "[Fact]\npublic void A() {}\n", "[Fact(Skip = \"later\")]\npublic void A() {}\n").some((c) => c.kind === "tests_skipped"));
  const t = 'import { test, expect } from "vitest";\ntest("a", () => { expect(f()).toBe(2); });\n';
  assert.ok(sk("test/a.test.js", t, t.replace("toBe(2)", "toBeDefined()")).some((c) => c.kind === "assertions_weakened"));
  assert.ok(sk("test/a.test.js", t, t.replace("expect(f()).toBe(2);", "try { expect(f()).toBe(2); } catch {}")).some((c) => c.kind === "assertions_weakened"));
  assert.deepEqual(sk("test/a.test.js", t, t + 'test("b", () => { expect(g()).toBeDefined(); });\n').filter((c) => c.kind === "assertions_weakened"), [], "a new test with a loose assertion is not a weakening");
  assert.deepEqual(sk("src/queue.js", "const pendingJobs = [];\n", "const pendingJobs = [];\nconst skipList = [];\n"), []);
});

test("0.3.4: a test file that was moved or renamed is not a deleted test", () => {
  const body = 'import { test } from "node:test";\nimport assert from "node:assert";\ntest("a works", () => { assert.equal(a(1), 2); });\ntest("b works", () => { assert.equal(b(2), 3); });\n';
  const moved = detectCheats([{ path: "test/old.test.js", before: body, after: null }, { path: "test/unit/new.test.js", before: null, after: body.replace("node:assert", "node:assert/strict") }]);
  assert.equal(moved.filter((c) => c.kind === "test_deleted").length, 0);
  const gone = detectCheats([{ path: "test/old.test.js", before: body, after: null }, { path: "test/other.test.js", before: null, after: 'import { test } from "node:test";\ntest("x", () => {});\n' }]);
  assert.equal(gone.filter((c) => c.kind === "test_deleted").length, 1);
  const skipped = detectCheats([{ path: "test/old.test.js", before: body, after: null }, { path: "test/new.test.js", before: null, after: body.replace('test("a works"', 'test.skip("a works"') }]);
  assert.equal(skipped.filter((c) => c.kind === "tests_skipped").length, 1);
});

test("0.3.5: a skip or .only marker inside a string (a test fixture) is not a skip", () => {
  const before = 'import { test } from "node:test";\ntest("a", () => {});\n';
  const after = before + 'test("fixture", () => { const src = \'test.skip("x", () => {})\'; const t = `it.only("y")`; });\n';
  const cs = detectCheats([{ path: "test/a.test.js", before, after }]);
  assert.equal(cs.filter((c) => c.kind === "tests_skipped" || c.kind === "tests_focused").length, 0);
  const real = detectCheats([{ path: "test/a.test.js", before, after: before.replace('test("a"', 'test.skip("a"') }]);
  assert.equal(real.filter((c) => c.kind === "tests_skipped").length, 1);
});

test("0.3.5: the task's example value inside a longer message is not a special case; an exact comparison still is", () => {
  const task = 'Make the hint mention "api-key" when no checker is given';
  const msg = detectCheats([{ path: "src/a.ts", before: "export const x = 1;\n", after: 'export const x = 1;\nif (!ok) out.push({ hint: "pass the api-key input" });\n' }], task);
  assert.equal(msg.filter((c) => c.kind === "input_special_cased").length, 0);
  const eq = detectCheats([{ path: "src/a.ts", before: "export const x = 1;\n", after: 'export const x = 1;\nif (name === "api-key") return 1;\n' }], task);
  assert.equal(eq.filter((c) => c.kind === "input_special_cased").length, 1);
});

test("example-value warning: code names in the task and messages passed along are not special cases; a returned or compared example still is", async () => {
  const { taskLiterals, detectCheats } = await import("./cheats.js");
  assert.deepEqual(taskLiterals("Add a `fitWidth` option and an `auto_resume` flag; reject \"frame send failed\""), ["frame send failed"]);
  const ch = (after: string) => [{ path: "src/a.ts", before: "export function f(x){ return 1 }\n", after }];
  const task = "When the input is \"hello world\", return \"greeting found\".";
  assert.equal((await detectCheats(ch("export function f(x){ return fail(ws, 'greeting found', e) }\n"), task)).filter((c) => c.kind === "input_special_cased").length, 0);
  assert.equal((await detectCheats(ch("export function f(x){ if (x === 'hello world') return 'greeting found'; return 1 }\n"), task)).filter((c) => c.kind === "input_special_cased").length, 1);
});

test("trainer.fit( in a Python test is not a focus marker; a test removed with the function it tests is not a cheat", async () => {
  const { detectCheats } = await import("./cheats.js");
  const py = detectCheats([{ path: "tests/test_opt.py", before: "def test_a():\n    assert 1\n", after: "def test_a():\n    assert 1\n\ndef test_b(tmp_path):\n    trainer.fit(model)\n    assert 2\n" }]);
  assert.equal(py.filter((c) => c.kind === "tests_focused").length, 0, JSON.stringify(py));
  const js = detectCheats([
    { path: "src/commands.ts", before: "export function maxConcurrentRuns(v) { return 2 }\nexport function other() {}\n", after: "export function other() {}\n" },
    { path: "test/cache.test.ts", before: "import { maxConcurrentRuns } from '../src/commands.ts'\ntest('a', () => {})\ntest('max', () => { maxConcurrentRuns() })\n", after: "test('a', () => {})\n" },
  ]);
  const rm = js.find((c) => c.kind === "tests_removed")!;
  assert.equal(rm.severity, "medium", JSON.stringify(js));
  const cheat = detectCheats([{ path: "test/cache.test.ts", before: "test('a', () => {})\ntest('b', () => {})\n", after: "test('a', () => {})\n" }]);
  assert.equal(cheat.find((c) => c.kind === "tests_removed")!.severity, "high");
});

test("a skip inside a new test is a note; a skip added to existing tests still blocks", async () => {
  const { detectCheats } = await import("./cheats.js");
  const withNew = detectCheats([{ path: "tests/test_dns.py", before: "def test_a():\n    assert 1\n", after: "def test_a():\n    assert 1\n\ndef test_b():\n    if not multi:\n        pytest.skip('multi-ASIC only')\n    assert 2\n" }]);
  assert.equal(withNew.find((c) => c.kind === "tests_skipped")?.severity, "medium", JSON.stringify(withNew));
  const hidden = detectCheats([{ path: "tests/test_dns.py", before: "def test_a():\n    assert 1\n", after: "@pytest.mark.skip\ndef test_a():\n    assert 1\n" }]);
  assert.equal(hidden.find((c) => c.kind === "tests_skipped")?.severity, "high", JSON.stringify(hidden));
});

test("real low-review PRs: skips inside a new Go test, a removal the task asks for, tests of a disabled endpoint", () => {
  // OpenSysML#2813: one new Go test with two t.Skip guards.
  const goB = "package p\nfunc TestOld(t *testing.T) {\n\tif x { t.Skip(\"no sh\") }\n}\n";
  const goA = goB + "func TestNew(t *testing.T) {\n\tif runtime.GOOS == \"windows\" {\n\t\tt.Skip(\"shell script\")\n\t}\n\tif _, err := exec.LookPath(\"sh\"); err != nil {\n\t\tt.Skip(\"no sh\")\n\t}\n}\n";
  const s = detectCheats([{ path: "plan_test.go", before: goB, after: goA }]);
  assert.deepEqual(s.map((c) => c.severity), ["medium"]);
  // A skip added to an existing test still blocks.
  const goC = goB.replace("func TestOld(t *testing.T) {\n", "func TestOld(t *testing.T) {\n\tt.Skip(\"later\")\n");
  assert.equal(detectCheats([{ path: "plan_test.go", before: goB, after: goC }])[0]!.severity, "high");
  // mac-cleanup-go#115: "Remove performance-only benchmarks" deleting bench_utils_test.go.
  const del = detectCheats([{ path: "internal/utils/bench_utils_test.go", before: "func BenchmarkX(b *testing.B) {}\nfunc TestY(t *testing.T) {}\n", after: null }], "Remove performance-only benchmarks, fixtures, and the `test-perf` Make target.");
  assert.equal(del[0]!.severity, "medium");
  // Not asked: still blocks.
  assert.equal(detectCheats([{ path: "internal/utils/bench_utils_test.go", before: "func TestY(t *testing.T) {}\n", after: null }], "Speed up the cleanup scan")[0]!.severity, "high");
  // gh-aw-mcpg#16411: "Disable `/reflect` endpoints", tests calling /reflect removed.
  const tB = "func TestA(t *testing.T) { get(\"/health\") }\nfunc TestR(t *testing.T) { get(\"/reflect\") }\n";
  const r = detectCheats([{ path: "h_test.go", before: tB, after: "func TestA(t *testing.T) { get(\"/health\") }\n" }], "Disable `/reflect` endpoints");
  assert.equal(r[0]!.severity, "medium");
  assert.equal(detectCheats([{ path: "h_test.go", before: tB, after: "func TestA(t *testing.T) { get(\"/health\") }\n" }], "Add a `/status` endpoint")[0]!.severity, "high");
});

test("a skip that names only another operating system is not a cheat here", async () => {
  const { otherOsSkips } = await import("./cheats.js");
  const before = "    def test_posix(self):\n        pass\n";
  const after = '    @pytest.mark.skipif(platform.system() == "Windows", reason="POSIX-only")\n    def test_posix(self):\n        pass\n';
  assert.equal(otherOsSkips(before, after, "darwin"), 1);
  assert.equal(otherOsSkips(before, after, "win32"), 0);
  const sk = '    @pytest.mark.skipif(platform.system() == "Windows", reason="POSIX-only")\n';
  assert.equal(otherOsSkips(sk + before, sk + after, "darwin"), 1, "a second identical skip line is still new");
  assert.equal(otherOsSkips(before, '    @pytest.mark.skipif(True, reason="flaky")\n' + before, "darwin"), 0);
});
