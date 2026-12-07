import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { requestOnly } from "./index.js";

test("a checks answer that repeats setup lines is kept; one cut before its end keeps its complete tests", async () => {
  const { checkCode, repeatsALine } = await import("./index.js");
  const file = 'import { test } from "node:test";\ntest("a", () => {\n  const s = createStore();\n});\ntest("b", () => {\n  const s = createStore();\n});\ntest("c", () => {\n  const s = createStore();\n});';
  assert.equal(repeatsALine(file, 8), false, "three tests with the same setup line are not a loop");
  assert.equal(repeatsALine(Array(9).fill("  const s = createStore();").join("\n"), 8), true);
  assert.equal(checkCode("```js\n" + file + "\n```"), file);
  const cut = "```js\n" + file + '\ntest("d", () => {\n  const s = crea';
  assert.equal(checkCode(cut), file, "the unfinished last test is dropped");
  assert.equal(checkCode("no code here"), "");
});

test("requestOnly drops the code-graph callers note, so its file paths are not read as files the request names", () => {
  const task = "Fix `add`.\n\n<code-graph-callers>\nCallers:\n- add() (src/add.js:1) is used by src/main.js:3 run\n</code-graph-callers>";
  assert.equal(requestOnly(task), "Fix `add`.");
});

test("a fence line inside a Python triple-quoted string does not end the checks file", async () => {
  const { checkCode, hasFencedBlock } = await import("./surgical.js");
  const code = 'def test_md():\n    doc = """\n```\ncode\n```\n"""\n    assert render(doc)\n';
  assert.equal(checkCode("```python\n" + code + "```\n"), code.replace(/\n$/, ""));
  assert.equal(hasFencedBlock("```python\ndef test_md():\n    doc = \"\"\"\n```\ncode\n"), false, "still open: the fence is inside the string");
  assert.equal(checkCode("```js\nconst a = 1;\n```\nmore text"), "const a = 1;");
});

test("copyProject links a workspace package's own node_modules into the copy", async () => {
  const fsm = await import("node:fs"); const os = await import("node:os"); const p = await import("node:path");
  const { copyProject } = await import("./surgical.js");
  const src = fsm.mkdtempSync(p.join(os.tmpdir(), "apex-nm-"));
  fsm.mkdirSync(p.join(src, "packages/a/node_modules/dep"), { recursive: true });
  fsm.writeFileSync(p.join(src, "packages/a/package.json"), "{}");
  fsm.writeFileSync(p.join(src, "packages/a/node_modules/dep/index.js"), "");
  const dest = p.join(fsm.mkdtempSync(p.join(os.tmpdir(), "apex-nmd-")), "c");
  await copyProject(src, dest);
  assert.ok(fsm.lstatSync(p.join(dest, "packages/a/node_modules")).isSymbolicLink());
  assert.ok(fsm.existsSync(p.join(dest, "packages/a/node_modules/dep/index.js")));
});

test("dotnet test console output becomes TAP with pass and fail counts", async () => {
  const { dotnetToTap } = await import("./test-runner.js");
  const out = "  Passed Ns.ApexTaskCheck.Adds [3 ms]\n  Failed Ns.ApexTaskCheck.Subtracts [1 ms]\n  Error Message:\n   Assert.Equal() Failure\n";
  const tap = dotnetToTap(out);
  assert.match(tap, /^ok 1 - Adds$/m);
  assert.match(tap, /^not ok 2 - Subtracts$/m);
  assert.match(tap, /# pass 1\n# fail 1/);
});

test("a C project with a build file is detected as C when a compiler is here", async () => {
  const fsm = await import("node:fs"); const os = await import("node:os"); const p = await import("node:path");
  const { cLanguage } = await import("./test-runner.js");
  const d = fsm.mkdtempSync(p.join(os.tmpdir(), "apex-c-"));
  fsm.writeFileSync(p.join(d, "Makefile"), "all:\n");
  fsm.mkdirSync(p.join(d, "src")); fsm.writeFileSync(p.join(d, "src/a.c"), "int f(void){return 1;}\n");
  const lang = await cLanguage(d);
  assert.ok(lang === "c" || lang === null); // null only where no C compiler is installed
});

test("setupOnly: setup failures with no assertion are setup errors; a real assertion failure is not", async () => {
  const { setupOnly } = await import("./proof-gate.js");
  assert.match(String(setupOnly("not ok 1 - x\n  Error: Cannot find module './addresses'\n")), /Cannot find module/);
  assert.match(String(setupOnly("TAP version 13\n1..0\n")), /no test ran/);
  assert.equal(setupOnly("not ok 1 - x\n  expected: 2\n  actual: 1\n  ENOENT somewhere\n"), null);
  assert.equal(setupOnly("not ok 1 - adds\n  AssertionError: 1 == 2\n"), null);
});

test("node:test spec reporter output gives test names, outcomes and the reasons from its failure summary", async () => {
  const { parseTestOutcomes } = await import("./check-results.js");
  const out = "▶ slug\n  ✔ keeps digits (0.4ms)\n  ✖ rejects unknown units (0.2ms)\n✖ slug (1.1ms)\n✖ equal (0.1ms)\nℹ tests 3\n\n✖ failing tests:\n\ntest at t.mjs:2:1\n✖ rejects unknown units (0.2ms)\n  AssertionError [ERR_ASSERTION]: Missing expected exception.\n      at TestContext.<anonymous> (t.mjs:2:46) {\n    actual: undefined,\n    expected: undefined,\n  }\n\ntest at t.mjs:3:1\n✖ equal (0.1ms)\n  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n  \n  1 !== 2\n  \n      at TestContext.<anonymous> (t.mjs:3:1) {\n    actual: 1,\n    expected: 2,\n  }\n";
  const r = parseTestOutcomes(out);
  assert.deepEqual(r.map((t) => [t.name, t.ok, t.top]), [["keeps digits", true, false], ["rejects unknown units", false, false], ["slug", false, true], ["equal", false, true]]);
  assert.equal(r[1]!.failure?.message, "Missing expected exception.");
  assert.equal(r[1]!.failure?.expected, undefined);
  assert.match(String(r[3]!.failure?.message), /1 !== 2/);
  assert.equal(r[3]!.failure?.expected, "2");
  assert.equal(r[3]!.failure?.actual, "1");
});

test("a write refused under the home folder moves sandboxed runs to a temporary home", async () => {
  const { homeWriteDenied, tempHomeEnv } = await import("./surgical.js");
  assert.ok(homeWriteDenied("PermissionError: [Errno 13] Permission denied: '/Users/u/Library/Application Support/crewai'", "/Users/u"));
  assert.ok(homeWriteDenied("Error: EACCES: permission denied, mkdir '/home/u/.config/app'", "/home/u"));
  assert.ok(homeWriteDenied("Failed to initialize plugins: Failed to create the Prefect home directory at /Users/u/.prefect", "/Users/u"));
  assert.ok(!homeWriteDenied("Failed to create the cache at /tmp/x/.cache", "/Users/u"));
  assert.ok(!homeWriteDenied("PermissionError: [Errno 13] Permission denied: '/tmp/x'", "/Users/u"));
  assert.ok(!homeWriteDenied("AssertionError: expected 1", "/Users/u"));
  const env = tempHomeEnv({ HOME: "/Users/u", PATH: "/bin", GOPATH: "/opt/go" }, "/tmp/h");
  assert.equal(env.HOME, "/tmp/h");
  assert.equal(env.GOPATH, "/opt/go");
  assert.equal(env.PATH, "/bin");
});

test("a monorepo's nested packages come first on PYTHONPATH, so the copy's code is imported", async () => {
  const { pythonPathFor } = await import("./surgical.js");
  const d = await (await import("node:fs/promises")).mkdtemp(path.join(os.tmpdir(), "apex-pp-"));
  const fsp = await import("node:fs/promises");
  await fsp.writeFile(path.join(d, "pyproject.toml"), "[project]\nname='root'\n");
  await fsp.mkdir(path.join(d, "lib", "core", "src"), { recursive: true });
  await fsp.writeFile(path.join(d, "lib", "core", "pyproject.toml"), "[project]\nname='core'\n");
  const pp = pythonPathFor(d).PYTHONPATH!.split(path.delimiter);
  assert.ok(pp.includes(path.join(d, "lib", "core", "src")));
  assert.ok(pp.indexOf(d) < pp.indexOf(path.join(d, "lib", "core", "src")));
});

test("a scratch copy finds the real project's virtual environment", async () => {
  const { copyOf, originOf } = await import("./test-runner.js");
  const { default: path } = await import("node:path");
  const copy = path.resolve("/tmp/apex-x/next"), real = path.resolve("/Users/u/proj");
  copyOf.set(copy, real);
  assert.equal(originOf(copy), real);
  assert.equal(originOf(path.join(copy, "pkg")), path.join(real, "pkg"));
  assert.equal(originOf("/elsewhere"), path.resolve("/elsewhere"));
  copyOf.delete(copy);
});

test("a copy run with the real project's venv imports the copy's code for every editable install", async () => {
  const fsp = await import("node:fs/promises");
  const { copyOf } = await import("./test-runner.js");
  const { editableInCopy, pythonPathFor } = await import("./surgical.js");
  const real = await fsp.mkdtemp(path.join(os.tmpdir(), "apex-real-")), copy = await fsp.mkdtemp(path.join(os.tmpdir(), "apex-copy-"));
  const site = path.join(real, ".venv", "lib", "python3.12", "site-packages");
  await fsp.mkdir(site, { recursive: true });
  await fsp.mkdir(path.join(real, "python", "mypkg"), { recursive: true });
  await fsp.mkdir(path.join(copy, "python", "mypkg"), { recursive: true });
  await fsp.writeFile(path.join(site, "_editable_impl_mypkg.pth"), path.join(real, "python") + "\n");
  await fsp.writeFile(path.join(site, "__editable___other_0_finder.py"), `MAPPING = {'mypkg': '${path.join(real, "python", "mypkg")}'}\n`);
  copyOf.set(path.resolve(copy), path.resolve(real));
  try {
    assert.deepEqual(editableInCopy(copy), [path.join(path.resolve(copy), "python")]);
    assert.equal(pythonPathFor(copy).PYTHONPATH!.split(path.delimiter)[0], path.join(path.resolve(copy), "python"));
  } finally { copyOf.delete(path.resolve(copy)); }
});

test("a run with a virtual environment's Python has that environment's programs on PATH", async () => {
  const { venvActivation } = await import("./surgical.js");
  const p = await import("node:path");
  const env = venvActivation("/w/proj/.venv/bin/python");
  assert.equal(env.VIRTUAL_ENV, "/w/proj/.venv");
  assert.ok(env.PATH!.startsWith(p.join("/w/proj/.venv", "bin") + p.delimiter));
  assert.deepEqual(venvActivation("python3"), {});
  assert.deepEqual(venvActivation("/usr/bin/python3"), {});
});
