/**
 * The proof gate: what "ready" means for every model.
 *
 * Before the model codes, Apex has it write a small acceptance test file from the request alone (the behaviour the
 * request states, its edge cases, and nearby behaviour that must not change). The file never goes into the project:
 * it runs on a copy. When the model says it is done, Apex runs the project's tests and these checks; a change is
 * "ready" only when both pass. A failing check goes back to the model (a bounded number of times) with leave to say
 * the check misreads the request; it never holds or reverts the change by itself, so a wrong check costs a label,
 * not the work (Apex's worst case stays the model working alone).
 *
 * Nothing here depends on which model runs: no calibration, no model names.
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import fsSync from "node:fs";
import { randomUUID } from "node:crypto";
import type { ModelClient, ModelMessage } from "./model.js";
import type { EngineOptions } from "./options.js";
import type { TaskPackProvider, Workspace } from "./workspace.js";
import { listFiles } from "./workspace.js";
import { compileContext, copyProject, examplesBlock, failures, hasFencedBlock, runTests, streamText, testExamples, CHECKS_INPUTS, expectedLoadError, checkCode, repeatsALine } from "./surgical.js";
import { selfExcludingChecks, SELF_EXCLUSION_HINT } from "./check-screen.js";
import { checksLoadError } from "./check-results.js";
import { namedExports, requestOnly } from "./mechanical.js";
import { checkCommand, detectFramework, frameworkCheckCommand, cargoCrateName, cargoToTap, goPackageOf, goToTap, jestToTap, usesTypeScript, cLanguage, dotnetTestProject, dotnetToTap, CC_HARNESS, type Framework } from "./test-runner.js";

/** The model the proof gate asks: any `ModelClient` (only `stream` is used). */
export type ProofGateway = Pick<ModelClient, "stream">;

export interface Acceptance {
  /** Where the file sits in the copy the checks run in (never written to the project). */
  path: string;
  code: string;
  /** The command that runs only this file, from the project folder. */
  run: string[];
  py: boolean;
  /** Set when the project's own framework (Vitest or Jest) runs the checks instead of node:test or pytest. */
  framework?: Framework;
  /** The checks on the code as it was before the change. */
  original: { passed: number; failed: number; loadError: string | null; /** The run's output, cut to 30k characters. */ output?: string };
  tokens: { input: number; output: number };
  calls: number;
}

export interface AcceptanceRun { passed: number; failed: number; loadError: string | null; failures: string; /** The runner's raw output (capped), for callers that parse it. */ output?: string }

const msg = (role: ModelMessage["role"], content: string): ModelMessage => ({ id: randomUUID(), role, content, createdAt: new Date().toISOString() });

/** Where the checks file goes: beside the project's tests. */
export function checkFilePath(files: string[], py: boolean, ts = false, rust = false, go: { dir: string } | null = null): string {
  if (go) return `${go.dir ? go.dir + "/" : ""}apex_task_check_test.go`;
  if (rust) return "tests/apex_task_check.rs";
  // The project's own test folder, the shallowest one, never one inside fixtures, examples or benchmark data (a check
  // placed in benchmark/tasks/x/hidden/test/ ran under that folder's rules, not the project's).
  const skip = /(^|\/)(benchmark|benchmarks|fixtures?|__fixtures__|test-?fixtures|examples?|testdata|test-data|vendor|third_party|hidden|node_modules)\//i;
  const dirs = [...new Set(files.map((f) => /^(.*\/)?tests?\//.exec(f)?.[0]).filter((d): d is string => !!d && !skip.test(d)))].sort((a, b) => a.split("/").length - b.split("/").length || a.length - b.length);
  // No test/ folder: beside the project's existing test files (colocated *.test.ts / *.spec.ts, or a __tests__ folder),
  // so a runner that only looks under its configured roots (jest "roots", vitest "include") finds the check.
  // The folder holding most of the project's own test files, and their naming (*.spec.* or *.test.*): a runner that
  // only looks under its configured roots or names (jest "roots", vitest "include": test/**/*.spec.ts) finds the check.
  // Measured on real bug fixes: faker collects only *.spec.ts; OpenWA's jest looks only under src/.
  const own = files.filter((f) => !skip.test(f) && (py ? /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(f) : /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(f)));
  const byDir = new Map<string, number>();
  for (const f of own) { const d = f.includes("/") ? f.slice(0, f.lastIndexOf("/") + 1) : ""; byDir.set(d, (byDir.get(d) ?? 0) + 1); }
  const most = [...byDir.entries()].sort((a, b) => b[1] - a[1] || a[0].split("/").length - b[0].split("/").length)[0];
  // A Python monorepo (two or more packages, each with its own pyproject.toml and tests/): any one package's test folder
  // runs under that package's conftest and path setup, which may not import another package's code (measured: crewAI,
  // a check for lib/crewai-tools placed in lib/crewai/tests failed on import). The root runs under the root conftest
  // only, and every package is importable there; chosen without looking at the change, so the checks stay blind to it.
  if (py && process.env.APEX_MONOREPO_ROOT !== "0") {
    const pkgs = new Set(files.filter((f) => /\/pyproject\.toml$/.test(f)).map((f) => f.slice(0, -"pyproject.toml".length)));
    if ([...pkgs].filter((p) => dirs.some((d) => d.startsWith(p) && /^tests?\/$/.test(d.slice(p.length)))).length >= 2) return "test_apex_task_check.py";
  }
  let testDir = most && most[1] >= 3 && process.env.APEX_CHECK_DIR !== "0" ? most[0] : dirs[0] ?? most?.[0];
  testDir ??= py ? "tests/" : "test/";
  const spec = !py && own.filter((f) => /\.spec\./.test(f)).length > own.filter((f) => /\.test\./.test(f)).length;
  // The extension the project's own tests use, when it has enough of them: a runner may collect only those (measured:
  // gh-aw's actions/setup/js has a tsconfig but collects only *.test.{js,cjs}; a .test.ts check was never run).
  const exts = new Map<string, number>();
  for (const f of own) { const m = /\.((?:[cm]?[jt]s)x?)$/.exec(f); if (m) exts.set(m[1]!, (exts.get(m[1]!) ?? 0) + 1); }
  const top = [...exts.entries()].sort((a, b) => b[1] - a[1])[0];
  const ext = top && top[1] >= 3 && process.env.APEX_CHECK_EXT !== "0" ? top[0] : ts ? "ts" : "js";
  return py ? `${testDir}test_apex_task_check.py` : `${testDir}apex-task-check.${spec ? "spec" : "test"}.${ext}`;
}

/** File checks, for a change with no code in it: what the task says the files must contain, read with node:fs. */
export const FILES_ONLY_HINT = "\n\nThis project has no code for this task: the task changes documentation, configuration, CI or data files. Write the file as an ES module with node:test, node:assert/strict, node:fs and node:path only (never import the project's code). Find the project root from the test file's location (path.resolve(path.dirname(new URL(import.meta.url).pathname), \"..\")). Each test reads the files the task is about and asserts what the task says must now be there: a section or heading, a key and its value in JSON/YAML/TOML (parse JSON with JSON.parse; for YAML or TOML match the exact line), a step in a workflow, a link, a listed item, a version. Assert only what the task states in so many words; never wording, order or formatting it does not fix. Prefer \"contains this key/item/heading\" over whole-text comparisons.";

/** For an independent checker: also the behaviour standard practice makes certain, which a request leaves unsaid. */
export const STANDARD_CASES_HINT = "\n\nYou are the independent checker: the change was written by someone who handles the cases a request spells out and tends to miss what 'goes without saying'. Besides the stated rules, add at most 3 tests for behaviour that standard practice makes unambiguous for this kind of function even though the task does not mention it (for a text or file parser: Windows CRLF line endings, a last line without a trailing newline, empty input; for a number or date function: negative values, zero, invalid input; for a collection: empty, a single item, duplicates, the caller's input left unchanged; for a token or link: reuse after first use). Only where the correct result is certain; never guess a format or rule the task leaves open.";

/** For an independent checker: use inputs other than the task's own examples, so a change that special-cases the examples fails. */
export const FRESH_INPUTS_HINT = "\n\nWhere the task gives example inputs and outputs, do not use those same literal values as your test inputs. Test the same rule with different values (other numbers, other strings, another order, another size), so a change that only special-cases the task's examples fails your tests. You may keep at most one test that uses the task's own example.";

export function acceptancePrompt(task: string, checkPath: string, py: boolean, standardCases = false, freshInputs = false, framework: Framework | null = null, crate = "", goPkg = ""): string {
  const testDir = path.posix.dirname(checkPath) + "/";
  return `<task>\n${task}\n</task>\n\nDo not solve the task. Write one new test file, ${checkPath}, with ${py ? "pytest (plain assert; import the project's modules the way its code is laid out, adding the project folder to sys.path from the test file's location when needed)" : framework === "vitest" ? "vitest (import { test, expect } from \"vitest\"; import the project's modules the way its existing tests do, without a file extension for TypeScript)" : framework === "go" ? `Go's testing package (package ${goPkg || "main"}, the same package as the code under test so it needs no import; func TestXxx(t *testing.T) with t.Errorf("got %v, want %v", got, want); only the standard library)` : framework === "cargo" ? `Rust's built-in test framework (an integration test: #[test] functions, assert_eq!; import the crate with \`use ${crate || "the_crate"}::...;\` and only its public items; no external crates)` : framework === "jest" ? "jest (use the global test and expect; import the project's modules the way its existing tests do)" : framework === "cc" ? (checkPath.endsWith(".c") ? "C" : "C++") + " (a program with int main(void): call check(\"what it tests\", condition) once per test, then return apex_done(); check and apex_done are already defined, do not define them. #include the project's headers by name; the check is compiled on its own and nothing else is linked, so for every function you call, #include the .c/.cpp source file that defines it, by its path from the project root (a header alone does not link). Only the standard library; no test framework)" : framework === "dotnet" ? "C# with the test framework the project's test project already uses (xunit, NUnit or MSTest): one public class ApexTaskCheck in its own namespace, one test method per test, using the project's real types" : "node:test and node:assert"}, that a correct change must pass. Import with paths relative to ${testDir}.\n` +
    "1. One test for each behaviour the task states (each rule, condition, value, order, format, error).\n" +
    "   Where the behaviour must hold in more than one place (each engine, provider, backend, endpoint, command, or path such as streaming and non-streaming, sync and async, every model of a family the task lists), one test per place, each calling that place: a change fixed in only some of them must fail. Count every place the task names anywhere, its title included, also one named only in passing (in parentheses, after \"and\", \"also\" or \"as well as\", in a list of affected files or functions); first list them all in a comment at the top of the file, then test each one.\n" +
    "   Where the task allows more than one outcome (\"return a 4xx error, or default the missing value to []\"; \"either X or Y is fine\"), a test must accept every allowed outcome; never pick one of them.\n" +
    "2. One test for each edge case those rules decide: empty or missing input, boundaries, invalid values, repeated or mixed cases, exact output format where the task states it.\n" +
    "3. One or two tests that pin nearby behaviour that works today and that the task does not change.\n" +
    "Test only what the task states; never a rule it does not state, and never the opposite of one it states. Prefer assertions that need no guessed exact value (an order between two items, a property every item has, a shape, a count, \"does not throw\"); use exact values only where the task or the code fixes them. Use the project's real function and file names. Test through the behaviour the task describes, by the names a caller uses; never require a private name (a leading underscore, or one the module does not export) to exist, match or be called, unless the task names it as the thing to change: a correct change may reach the same behaviour another way. Read a value where it lives (an attribute, a field, a call argument by name) and compare that; never search the printed text (repr, str, toString, JSON of a whole call) of an object for it: many objects do not print every field they hold. Never catch an exception inside a test to turn it into a False or a failed assertion: let it surface, so an error in the test's own setup is told apart from wrong behaviour; where the task says something must not raise, call it plainly. Build each of the project's objects and call each of its commands the way the project's own code or tests already do: read the constructor or command definition, pass every argument it requires, and copy an existing call site or fixture where one exists; never guess a constructor's arguments, a command or option name, or an accepted key or name (a registry, an allow-list, an enum) the task does not give: pick one the original code already accepts. Read an object's fields only by the names its class, dataclass or type defines in the original code; never probe a list of guessed field names. Compare file paths only after resolving both sides (realpath, Path.resolve(), fs.realpathSync): a temporary folder is often reached through a symbolic link (/var and /private/var on macOS), so the same file prints two ways. Check the result the task asks for, never one way of reaching it: a fix the task suggests, or one of several that would work (caching a session or releasing it after each use; never sending a value or retrying without it when it is rejected), is not required, so assert what every correct fix gives (no session is left open; the call succeeds against a fake that rejects the value). Write files only inside a temporary folder: where the code reads or writes under the home folder or a config folder, point it at a temporary folder first (set HOME, or the project's own setting or environment variable for that folder): the home folder is read-only while checks run. Never let a check reach the network: replace every call that would (an HTTP request, a subprocess that downloads, a socket) with a fake, on every path the code takes, including its fallbacks, and in the form the code calls it (read the call site: a client called as a function, such as axios(url), is not replaced by faking its .get method; patch the name where the code looks it up); the project's tests may fail any real connection. Where a fake must raise an error, raise the type the project's own code raises at that point (read the function that raises it); never a type copied from a traceback or message in the task: the task may come from an older version that raised another type. Run every command and CLI call without waiting for input: pass the project's own non-interactive option (--no-prompt, --yes, a confirm=False argument) or give it empty input; a check that stops at a prompt fails on EOF before reaching the behaviour. Never check that a test file exists, was added, or holds some test: the project's own tests are not what is being verified, even where the task mentions them. Call the code; never assert on the source text of a code file (a regex over .ts/.js/.py/.go source rejects correct code written another way)." +
    CHECKS_INPUTS + SELF_EXCLUSION_HINT + (standardCases ? STANDARD_CASES_HINT : "") + (freshInputs ? FRESH_INPUTS_HINT : "");
}


async function ask(gw: ProofGateway, model: string, root: string, messages: ModelMessage[], signal: AbortSignal | undefined, t: { input: number; output: number }): Promise<string> {
  // Done at the closing fence (the stream is then read on only for its usage event); a model repeating lines is left at once.
  return streamText(gw.stream({ messages, tools: [], model, temperature: 0.2, maxTokens: 16000, signal, scope: root }), {
    done: hasFencedBlock, loop: (x) => repeatsALine(x, 8),
    onUsage: (u) => { t.input += u.inputTokens; t.output += u.outputTokens; },
  });
}

/** Runs the checks on a copy of `root` as it is now. The project folder itself is never touched. */
export async function runAcceptance(root: string, a: Pick<Acceptance, "path" | "code" | "run" | "py"> & { framework?: Framework; /** A monorepo's root node_modules, for a package copied on its own: linked one level up so hoisted dependencies resolve. */ hoist?: string; /** That package's folder in the repository: the whole repository is copied and the checks run inside it. */ pkg?: string }, signal?: AbortSignal, timeoutSec = 120): Promise<AcceptanceRun> {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "apex-proof-"));
  try {
    let dir = path.join(scratch, "p");
    if (a.hoist && a.pkg && process.env.APEX_MONO_COPY !== "0") {
      // A workspace package: copy the whole repository and run inside the package, so what it reaches by ../ (a shared
      // tsconfig.base.json, a root jest or vitest config) is there (measured: foam, "../../tsconfig.base.json not found",
      // no checks). node_modules is never copied: the real ones are linked at the root and at every folder down to the package.
      const rel = a.pkg.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
      const repo = path.resolve(root, ...rel.split("/").map(() => ".."));
      const real = path.dirname(a.hoist);
      await copyProject(repo, path.join(scratch, "p"));
      dir = path.join(scratch, "p", rel);
      const segs = ["", ...rel.split("/").map((_, k, all) => all.slice(0, k + 1).join("/"))];
      for (const sg of segs) {
        const from = path.join(real, sg, "node_modules");
        if (fsSync.existsSync(from)) await fs.symlink(from, path.join(scratch, "p", sg, "node_modules"), "dir").catch(() => undefined);
      }
    } else {
      await copyProject(root, dir);
      if (a.hoist && fsSync.existsSync(a.hoist)) await fs.symlink(a.hoist, path.join(scratch, "node_modules"), "dir").catch(() => undefined);
    }
    await fs.mkdir(path.dirname(path.join(dir, a.path)), { recursive: true });
    await fs.writeFile(path.join(dir, a.path), a.framework === "cc" ? CC_HARNESS + a.code : a.framework ? a.code : selfExcludingChecks(a.code, a.py));
    // `npx --no-install vitest` looks only in the package's own node_modules/.bin; in a monorepo the tool is often
    // installed at the root: run that binary directly.
    // The installed binary itself, whenever there is one: npx checks the project's devEngines/engines first and refuses
    // to run under another package manager or Node version (measured: "EBADDEVENGINES", no checks at all).
    let cmdRun = a.run;
    if (a.run[0] === "npx" && a.run[1] === "--no-install" && a.run[2]) {
      const own = path.join(root, "node_modules", ".bin", a.run[2]), top = a.hoist ? path.join(a.hoist, ".bin", a.run[2]) : "";
      if (fsSync.existsSync(own)) cmdRun = [own, ...a.run.slice(3)];
      else if (top && fsSync.existsSync(top)) cmdRun = [top, ...a.run.slice(3)];
    }
    // Go runs a whole package: only the check file's own tests run, or a test already failing in that package reads
    // as a failed check (measured: gh-aw, a package with one failing test, "0 passed, 1 failed" for a passing check).
    if (a.framework === "go" && cmdRun[0] === "go" && !cmdRun.includes("-run")) {
      const names = [...a.code.matchAll(/^func (Test\w+)\s*\(/gm)].map((m) => m[1]!);
      if (names.length) cmdRun = [...cmdRun.slice(0, -1), "-run", `^(${names.join("|")})$`, cmdRun[cmdRun.length - 1]!];
    }
    const t = await runTests(dir, cmdRun, signal, timeoutSec);
    // A C/C++ check that did not compile or link never printed its plan: that is a load error, not a failing check.
    // A Go check that started and never finished ("=== RUN TestX" with no "--- PASS/FAIL: TestX") was cut off by the
    // time limit (measured: a check that built a large package): a setup error, not a failing check.
    if (a.framework === "go") {
      const started = [...t.output.matchAll(/^=== RUN\s+(\S+)/gm)].map((m) => m[1]!), ended = new Set([...t.output.matchAll(/^\s*--- (?:PASS|FAIL|SKIP): (\S+)/gm)].map((m) => m[1]!));
      const cut = started.filter((n) => !ended.has(n) && !n.includes("/"));
      if (cut.length && !/^\s*--- FAIL:/m.test(t.output)) return { passed: 0, failed: 0, loadError: `the check run was cut off before ${cut[0]} finished (the time limit, or a long build)`, failures: t.output.slice(-3000), output: headTail(t.output, 60_000) };
    }
    const ccBuild = a.framework === "cc" && !/^1\.\.\d+/m.test(t.output) ? (t.output.split("\n").find((l) => /error|undefined|Undefined symbols|not found/i.test(l)) ?? "the check did not compile").trim().slice(0, 300) : null;
    if (ccBuild) return { passed: 0, failed: 0, loadError: `did not compile or link: ${ccBuild}`, failures: t.output.slice(0, 3000), output: headTail(t.output, 60_000) };
    const loadError = checksLoadError(t.output) ?? (t.passed + t.failed === 0 ? (t.output.trim().split("\n").find((l) => /Error|error/.test(l)) ?? "no test ran").slice(0, 300) : null);
    const out = a.framework === "jest" ? jestToTap(t.output) : a.framework === "cargo" ? cargoToTap(t.output) : a.framework === "go" ? goToTap(t.output) : a.framework === "dotnet" ? dotnetToTap(t.output) : t.output;
    // dotnet's own counts include the whole test project and the build: count the converted check results instead.
    if (a.framework === "dotnet" && /^1\.\.\d+/m.test(out)) { const p = /# pass (\d+)/.exec(out), f = /# fail (\d+)/.exec(out); return { passed: Number(p?.[1] ?? 0), failed: Number(f?.[1] ?? 0), loadError: null, failures: Number(f?.[1] ?? 0) ? failures(out, 3000) : "", output: headTail(out, 60_000) }; }
    return { passed: t.passed, failed: t.failed, loadError, failures: t.failed || loadError ? failures(out, 3000) : "", output: headTail(out, 60_000) };
  } finally {
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** When a run never started because the test tool or a dependency is not installed, says so in words; else null. */
export function missingTool(out: string): string | null {
  const t = out.replace(/\x1b\[[0-9;]*m/g, "");
  const npx = /npx canceled due to missing packages[^\[]*\[\s*"([^"@]+)/.exec(t) ?? /could not determine executable to run|npm error could not determine executable/.exec(t);
  if (npx) return `the test tool${npx[1] ? ` (${npx[1]})` : ""} is not installed in this project: install its dependencies first (npm install / pnpm install)`;
  const pkg = /Cannot find (?:package|module) '((?:vitest|jest|@jest\/globals|ava|mocha|tsx|ts-node|@vitest\/[\w-]+))'/.exec(t);
  if (pkg) return `the test tool (${pkg[1]}) is not installed in this project: install its dependencies first`;
  const cfg = /Cannot find base config file "([^"]+)"|failed to load config from \S+|Failed to load (?:PostCSS )?config|Cannot find (?:package|module) '(@[\w-]+\/(?:tsconfig|vitest-config|eslint-config|jest-config|test-utils|config)[\w/-]*)'/.exec(t);
  if (cfg) return `the project's test setup could not load${cfg[1] || cfg[2] ? ` (${cfg[1] || cfg[2]} not found)` : ""}: build or link its workspace packages first, or pass --test with a command that works`;
  if (/dial tcp[^\n]*(?:lookup|connect)|proxy\.golang\.org[^\n]*(?:dial|lookup)|getaddrinfo (?:ENOTFOUND|EAI_AGAIN)|Could not resolve host|Temporary failure in name resolution|network is unreachable|ERR_PNPM_META_FETCH_FAIL|npm error code E(?:NOTFOUND|AI_AGAIN)/i.test(t)) return "the checks needed to download dependencies, and the test sandbox has no network: install or vendor them first (go mod download, npm install), then run again";
  if (/EBADDEVENGINES|Unsupported engine|ERR_PNPM_BAD_PM_VERSION|This project is configured to use (?:pnpm|yarn)/.test(t)) return "the project's package manager or engine requirement refused to run (for example it requires pnpm or another Node version): run it with the project's own package manager";
  const py = /No module named '?(pytest)'?|No module named pytest/.exec(t);
  if (py) return "pytest is not installed for this project's Python: install it (pip install pytest) or activate the project's environment";
  const cmd = /(?:command not found|spawn \S+ ENOENT|not found: )\s*:?\s*(vitest|jest|pytest|go|cargo|deno|bun)\b/.exec(t) ?? /\b(vitest|jest|pytest|deno|bun): (?:command )?not found/.exec(t);
  if (cmd) return `${cmd[1]} is not installed or not on PATH`;
  return null;
}

/**
 * Drafts the acceptance checks for a change request, from the request and the code as it is. Returns null when the
 * project has no node or pytest tests, or when the file still does not load after one repair (for a reason the
 * change would not clear: a missing export the request names is expected before the change).
 */
export async function draftAcceptance(o: { gateway: ProofGateway; model: string; root: string; task: string; testCommand: string[]; signal?: AbortSignal; budgetChars?: number; timeoutSec?: number; /** Also test unstated standard-practice behaviour (for an independent checker). */ standardCases?: boolean; /** Use inputs other than the task's own examples. */ freshInputs?: boolean;
  /** Files the AI may not see (ignore rules, secret files): left out of the prompt. */ hidden?: (rel: string) => boolean;
  workspace?: Workspace; taskPack?: TaskPackProvider; engine?: EngineOptions;
  /** A monorepo's root node_modules when `root` is one workspace package (see runAcceptance). */ hoist?: string;
  /** That package's folder relative to the repository root (see runAcceptance). */ pkg?: string;
  /** Told why no checks came back (the file never loaded, the test tool is missing, the answer held no tests). */ onFail?: (why: string) => void;
  /** Why an earlier set of checks for this task could not be used (its load error, or a second look's reason): told to the checker so the new set avoids it. Never the change itself. */ avoid?: string;
  /** File checks: the change edits no code (docs, config, CI, data), so the checks read the project's files with node:fs and assert what the task says they must contain. */ filesOnly?: boolean }): Promise<Acceptance | null> {
  const hidden = o.hidden ?? (() => false);
  const fail = (why: string) => { o.onFail?.(why); return null; };
  const files = (await (o.workspace ? o.workspace.list() : listFiles(o.root))).filter((f) => !hidden(f));
  const py = !o.filesOnly && /\bpytest\b|python/.test(o.testCommand.join(" "));
  const fw = py || o.filesOnly ? null : await detectFramework(o.root);
  const goPkg = fw === "go" ? goPackageOf(files, (rel) => fsSync.readFileSync(path.join(o.root, rel), "utf8")) : null;
  // File checks live in their own folder as an ES module, whatever the project's language and module system.
  const ccLang = fw === "cc" ? await cLanguage(o.root) : null;
  const dnProj = fw === "dotnet" ? await dotnetTestProject(o.root) : null;
  const checkPath = o.filesOnly ? ".apex-checks/apex-task-check.test.mjs" : ccLang ? `.apex-checks/apex_task_check.${ccLang === "cpp" ? "cpp" : "c"}` : dnProj ? `${path.posix.dirname(dnProj)}/ApexTaskCheck.cs` : checkFilePath(files, py, fw && fw !== "cargo" && fw !== "go" ? await usesTypeScript(o.root) : false, fw === "cargo", goPkg);
  const crate = fw === "cargo" ? await cargoCrateName(o.root) : "";
  const cmd = o.filesOnly ? { run: ["node", "--test", checkPath], py: false, native: true } : fw ? { run: frameworkCheckCommand(fw, checkPath), py: false, native: false } : checkCommand(o.testCommand, checkPath);
  if (!cmd) return fail("no supported way to run a check file in this project");
  const tokens = { input: 0, output: 0 };
  let calls = 0;
  const context = await compileContext(o.root, o.task, o.budgetChars ?? 24_000, { hidden, workspace: o.workspace, taskPack: o.taskPack, engine: o.engine });
  const examples = await testExamples(o.root, files, o.task, cmd.py, 2, o.workspace);
  const system = msg("system", `You write tests; you never change the project's code. Answer with one \`\`\`${cmd.py ? "python" : fw === "cargo" ? "rust" : fw === "go" ? "go" : fw === "cc" ? (checkPath.endsWith(".c") ? "c" : "cpp") : fw === "dotnet" ? "csharp" : "js"} code block holding the whole new test file, and nothing else.`);
  // Say which module system a plain .js check file gets, so it is not written with require in an ES module project.
  let moduleHint = "";
  if (o.filesOnly) moduleHint = FILES_ONLY_HINT;
  else if (!cmd.py && !fw && checkPath.endsWith(".js")) {
    try { const t = JSON.parse(fsSync.readFileSync(path.join(o.root, "package.json"), "utf8")).type; moduleHint = t === "module" ? "\n\nThe project's package.json has \"type\": \"module\": write the file as an ES module (import, never require)." : "\n\nThe project's package.json is CommonJS (no \"type\": \"module\"): write the file with require, or with dynamic import() for ES modules."; } catch { /* no package.json */ }
  }
  // Bounded: a huge repository's context and examples made the checker's prompt too long (measured: dotnet/runtime).
  const user = msg("user", `${context.slice(0, 60_000)}\n\n${acceptancePrompt(o.task, checkPath, cmd.py, o.standardCases, o.freshInputs, fw, crate, goPkg?.pkg)}${moduleHint}${examplesBlock(examples, cmd.py).slice(0, 20_000)}${o.avoid ? `\n\nAn earlier set of checks for this task could not be used, for this reason (avoid the same mistake; find modules and files where the project really has them):\n${o.avoid.slice(0, 1500)}` : ""}`);
  const own = requestOnly(o.task);
  const expected = expectedLoadError(namedExports(own), [...new Set(own.match(/[\w-]+(?:\/[\w.-]+)+\.(?:m?[jt]sx?|cjs|py)\b/g) ?? [])].filter((f) => !files.includes(f)));
  let code = "";
  let run: AcceptanceRun | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (o.signal?.aborted) return null;
    calls++;
    const prompt = attempt === 0 ? [system, user] : [system, user, msg("assistant", "```\n" + code + "\n```"), msg("user", `That file does not load on the project as it is now:\n${run?.loadError}\n\n${(run?.failures ?? "").slice(0, 1500)}\n\nWrite the whole file again so it loads (fix imports, paths and syntax); keep the same tests.`)];
    const text = await ask(o.gateway, o.model, o.root, prompt, o.signal, tokens).catch(() => "");
    if (!text.trim()) return fail("the checker gave no answer");
    const next = checkCode(text);
    const tests = countTests(next, cmd.py, fw ?? undefined);
    if (!next || !tests || (!cmd.py && !(fw === "cargo" ? /#\[test\]/.test(next) : fw === "go" ? /^func Test\w+\(/m.test(next) : fw === "cc" ? /\bcheck\s*\(/.test(next) : fw === "dotnet" ? /\[(?:Fact|Theory|Test|TestCase|TestMethod)\b/.test(next) : fw ? /\b(?:test|it)\(/.test(next) : /node:test/.test(next)))) { if (attempt === 0) { code = next; run = { passed: 0, failed: 0, loadError: "no tests in the answer", failures: "" }; continue; } return fail("the checker's answer held no tests"); }
    code = next.endsWith("\n") ? next : next + "\n";
    run = await runAcceptance(o.root, { path: checkPath, code, run: cmd.run, py: cmd.py, ...(fw ? { framework: fw } : {}), ...(o.hoist ? { hoist: o.hoist, ...(o.pkg ? { pkg: o.pkg } : {}) } : {}) }, o.signal, o.timeoutSec);
    // The project's pytest settings name plugins that are not installed here (addopts = --benchmark-disable, -n auto):
    // run the check file without the project's addopts.
    if (cmd.py && !cmd.run.includes("addopts=") && /unrecognized arguments|no such option|error: argument/.test(`${run.loadError ?? ""}\n${run.failures}\n${run.output ?? ""}`)) {
      cmd.run = [...cmd.run.slice(0, -1), "-o", "addopts=", cmd.run[cmd.run.length - 1]!];
      run = await runAcceptance(o.root, { path: checkPath, code, run: cmd.run, py: cmd.py, ...(o.hoist ? { hoist: o.hoist, ...(o.pkg ? { pkg: o.pkg } : {}) } : {}) }, o.signal, o.timeoutSec);
    }
    // The test tool itself is missing (dependencies not installed): no rewrite of the file can fix that, and a run
    // that never started is not a check failing on the old code.
    const missing = run.loadError || run.passed === 0 ? missingTool(`${run.loadError}\n${run.failures}\n${run.output ?? ""}`) : null;
    if (missing) return fail(missing);
    // Nothing passed and every failure is a setup error (a module, package or file not found, nothing collected, a
    // parse error, outside a Go module): the checks never tested anything, so failing on the old code proves nothing.
    // A load error, so the checker repairs the file now. Measured on real agent pull requests: 7 of 13 sets the second
    // look rejected had "failed on the old code" only this way.
    if (!run.loadError && run.passed === 0 && !o.filesOnly) { const why = setupOnly(`${run.failures}\n${run.output ?? ""}`); if (why) run = { ...run, loadError: why }; }
    if (!run.loadError || expected(run.loadError)) break;
  }
  if (!run || !code) return fail("no usable check file");
  if (run.loadError && !expected(run.loadError)) return fail(`the check file did not load on the project: ${run.loadError.split("\n")[0]!.slice(0, 200)}`);
  return { path: checkPath, code, run: cmd.run, py: cmd.py, ...(fw ? { framework: fw } : {}), original: { passed: run.passed, failed: run.failed, loadError: run.loadError, output: (run.output ?? "").slice(-30000) }, tokens, calls };
}

/**
 * When a check run's failures are all setup errors and none is an assertion, the first such error; else null.
 * (Cannot find module/package, ENOENT, no tests collected, a parse or transform error, go.mod not found.)
 */
export function setupOnly(out: string): string | null {
  const t = out.replace(/\x1b\[[0-9;]*m/g, "");
  if (/^\s*1\.\.0\s*$/m.test(t) && !/^\s*(?:not )?ok \d+ /m.test(t)) return "no test ran (nothing was collected from the check file)";
  // The runner never found the check file (measured: webpack-bundle-analyzer, Jest's "No tests found" on the new copy,
  // counted as a failing check): nothing was checked, so it is setup, not a failure.
  const none = /No tests found, exiting with code|No test files found|no tests ran\b|collected 0 items/i.exec(t);
  if (none && !/^\s*(?:not )?ok \d+ |✓|✗|×|\bPASS\b|\bFAIL\b.*›/m.test(t)) return `no test ran (${none[0]})`;
  if (/AssertionError|expected:|actual:|Expected:|Received:|assert(?:Equal|_eq|ion)|got .* want/i.test(t)) return null;
  const m = /Cannot find (?:module|package)[^\n]*|ERR_MODULE_NOT_FOUND[^\n]*|ENOENT[^\n]*|no such file or directory[^\n]*|go\.mod file not found[^\n]*|SyntaxError[^\n]*|Unexpected token[^\n]*|ModuleNotFoundError[^\n]*|ImportError[^\n]*/.exec(t);
  return m ? m[0].trim().slice(0, 240) : null;
}


/** How many tests a check file holds, by its framework. Python counts async tests too (measured: aiohttp, LangBot, whose
 *  checks were all \`async def test_\` and read as "no tests"). */
export function countTests(code: string, py: boolean, fw?: string): number {
  return (code.match(py ? /^\s*(?:async\s+)?def test_/gm : fw === "cargo" ? /#\[test\]/g : fw === "go" ? /^func Test\w+\(/gm : fw === "cc" ? /\bcheck\s*\(\s*"/g : fw === "dotnet" ? /\[(?:Fact|Theory|Test|TestCase|TestMethod)\b/g : /(?:^|[^\w.])(?:test|it|t)\s*\(\s*["'`]/gm) ?? []).length;
}

/** A long run's output, capped with its start and its end kept: pytest and go test print the summary every check result
 *  is read from last, after the tracebacks (measured: Prefect, 11 long tracebacks pushed the summary past a head-only
 *  cap, so no check had a name or message and a setup failure in every check read as NOT READY). */
export function headTail(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = s.slice(0, Math.floor(max * 0.25)), tail = s.slice(s.length - Math.floor(max * 0.75));
  return `${head}\n...\n${tail.slice(tail.indexOf("\n") + 1)}`;
}
