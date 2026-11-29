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
import { checkCommand, detectFramework, frameworkCheckCommand, cargoCrateName, cargoToTap, goPackageOf, goToTap, jestToTap, usesTypeScript, type Framework } from "./test-runner.js";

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
  original: { passed: number; failed: number; loadError: string | null };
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
  const skip = /(^|\/)(benchmark|benchmarks|fixtures?|__fixtures__|examples?|testdata|test-data|vendor|third_party|hidden|node_modules)\//i;
  const dirs = [...new Set(files.map((f) => /^(.*\/)?tests?\//.exec(f)?.[0]).filter((d): d is string => !!d && !skip.test(d)))].sort((a, b) => a.split("/").length - b.split("/").length || a.length - b.length);
  const testDir = dirs[0] ?? (py ? "tests/" : "test/");
  return py ? `${testDir}test_apex_task_check.py` : `${testDir}apex-task-check.test.${ts ? "ts" : "js"}`;
}

/** For an independent checker: also the behaviour standard practice makes certain, which a request leaves unsaid. */
export const STANDARD_CASES_HINT = "\n\nYou are the independent checker: the change was written by someone who handles the cases a request spells out and tends to miss what 'goes without saying'. Besides the stated rules, add at most 3 tests for behaviour that standard practice makes unambiguous for this kind of function even though the task does not mention it (for a text or file parser: Windows CRLF line endings, a last line without a trailing newline, empty input; for a number or date function: negative values, zero, invalid input; for a collection: empty, a single item, duplicates, the caller's input left unchanged; for a token or link: reuse after first use). Only where the correct result is certain; never guess a format or rule the task leaves open.";

/** For an independent checker: use inputs other than the task's own examples, so a change that special-cases the examples fails. */
export const FRESH_INPUTS_HINT = "\n\nWhere the task gives example inputs and outputs, do not use those same literal values as your test inputs. Test the same rule with different values (other numbers, other strings, another order, another size), so a change that only special-cases the task's examples fails your tests. You may keep at most one test that uses the task's own example.";

export function acceptancePrompt(task: string, checkPath: string, py: boolean, standardCases = false, freshInputs = false, framework: Framework | null = null, crate = "", goPkg = ""): string {
  const testDir = path.posix.dirname(checkPath) + "/";
  return `<task>\n${task}\n</task>\n\nDo not solve the task. Write one new test file, ${checkPath}, with ${py ? "pytest (plain assert; import the project's modules the way its code is laid out, adding the project folder to sys.path from the test file's location when needed)" : framework === "vitest" ? "vitest (import { test, expect } from \"vitest\"; import the project's modules the way its existing tests do, without a file extension for TypeScript)" : framework === "go" ? `Go's testing package (package ${goPkg || "main"}, the same package as the code under test so it needs no import; func TestXxx(t *testing.T) with t.Errorf("got %v, want %v", got, want); only the standard library)` : framework === "cargo" ? `Rust's built-in test framework (an integration test: #[test] functions, assert_eq!; import the crate with \`use ${crate || "the_crate"}::...;\` and only its public items; no external crates)` : framework === "jest" ? "jest (use the global test and expect; import the project's modules the way its existing tests do)" : "node:test and node:assert"}, that a correct change must pass. Import with paths relative to ${testDir}.\n` +
    "1. One test for each behaviour the task states (each rule, condition, value, order, format, error).\n" +
    "2. One test for each edge case those rules decide: empty or missing input, boundaries, invalid values, repeated or mixed cases, exact output format where the task states it.\n" +
    "3. One or two tests that pin nearby behaviour that works today and that the task does not change.\n" +
    "Test only what the task states; never a rule it does not state, and never the opposite of one it states. Prefer assertions that need no guessed exact value (an order between two items, a property every item has, a shape, a count, \"does not throw\"); use exact values only where the task or the code fixes them. Use the project's real function and file names." +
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
export async function runAcceptance(root: string, a: Pick<Acceptance, "path" | "code" | "run" | "py"> & { framework?: Framework; /** A monorepo's root node_modules, for a package copied on its own: linked one level up so hoisted dependencies resolve. */ hoist?: string }, signal?: AbortSignal, timeoutSec = 120): Promise<AcceptanceRun> {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "apex-proof-"));
  try {
    const dir = path.join(scratch, "p");
    await copyProject(root, dir);
    if (a.hoist && fsSync.existsSync(a.hoist)) await fs.symlink(a.hoist, path.join(scratch, "node_modules"), "dir").catch(() => undefined);
    await fs.mkdir(path.dirname(path.join(dir, a.path)), { recursive: true });
    await fs.writeFile(path.join(dir, a.path), a.framework ? a.code : selfExcludingChecks(a.code, a.py));
    // `npx --no-install vitest` looks only in the package's own node_modules/.bin; in a monorepo the tool is often
    // installed at the root: run that binary directly.
    let cmdRun = a.run;
    if (a.hoist && a.run[0] === "npx" && a.run[1] === "--no-install" && a.run[2]) {
      const own = path.join(root, "node_modules", ".bin", a.run[2]), top = path.join(a.hoist, ".bin", a.run[2]);
      if (!fsSync.existsSync(own) && fsSync.existsSync(top)) cmdRun = [top, ...a.run.slice(3)];
    }
    const t = await runTests(dir, cmdRun, signal, timeoutSec);
    const loadError = checksLoadError(t.output) ?? (t.passed + t.failed === 0 ? (t.output.trim().split("\n").find((l) => /Error|error/.test(l)) ?? "no test ran").slice(0, 300) : null);
    const out = a.framework === "jest" ? jestToTap(t.output) : a.framework === "cargo" ? cargoToTap(t.output) : a.framework === "go" ? goToTap(t.output) : t.output;
    return { passed: t.passed, failed: t.failed, loadError, failures: t.failed || loadError ? failures(out, 3000) : "", output: out.slice(0, 60_000) };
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
  /** Told why no checks came back (the file never loaded, the test tool is missing, the answer held no tests). */ onFail?: (why: string) => void }): Promise<Acceptance | null> {
  const hidden = o.hidden ?? (() => false);
  const fail = (why: string) => { o.onFail?.(why); return null; };
  const files = (await (o.workspace ? o.workspace.list() : listFiles(o.root))).filter((f) => !hidden(f));
  const py = /\bpytest\b|python/.test(o.testCommand.join(" "));
  const fw = py ? null : await detectFramework(o.root);
  const goPkg = fw === "go" ? goPackageOf(files, (rel) => fsSync.readFileSync(path.join(o.root, rel), "utf8")) : null;
  const checkPath = checkFilePath(files, py, fw && fw !== "cargo" && fw !== "go" ? await usesTypeScript(o.root) : false, fw === "cargo", goPkg);
  const crate = fw === "cargo" ? await cargoCrateName(o.root) : "";
  const cmd = fw ? { run: frameworkCheckCommand(fw, checkPath), py: false, native: false } : checkCommand(o.testCommand, checkPath);
  if (!cmd) return fail("no supported way to run a check file in this project");
  const tokens = { input: 0, output: 0 };
  let calls = 0;
  const context = await compileContext(o.root, o.task, o.budgetChars ?? 24_000, { hidden, workspace: o.workspace, taskPack: o.taskPack, engine: o.engine });
  const examples = await testExamples(o.root, files, o.task, cmd.py, 2, o.workspace);
  const system = msg("system", `You write tests; you never change the project's code. Answer with one \`\`\`${cmd.py ? "python" : fw === "cargo" ? "rust" : fw === "go" ? "go" : "js"} code block holding the whole new test file, and nothing else.`);
  // Say which module system a plain .js check file gets, so it is not written with require in an ES module project.
  let moduleHint = "";
  if (!cmd.py && !fw && checkPath.endsWith(".js")) {
    try { const t = JSON.parse(fsSync.readFileSync(path.join(o.root, "package.json"), "utf8")).type; moduleHint = t === "module" ? "\n\nThe project's package.json has \"type\": \"module\": write the file as an ES module (import, never require)." : "\n\nThe project's package.json is CommonJS (no \"type\": \"module\"): write the file with require, or with dynamic import() for ES modules."; } catch { /* no package.json */ }
  }
  const user = msg("user", `${context}\n\n${acceptancePrompt(o.task, checkPath, cmd.py, o.standardCases, o.freshInputs, fw, crate, goPkg?.pkg)}${moduleHint}${examplesBlock(examples, cmd.py)}`);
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
    const tests = (next.match(cmd.py ? /^\s*def test_/gm : fw === "cargo" ? /#\[test\]/g : fw === "go" ? /^func Test\w+\(/gm : /(?:^|[^\w.])(?:test|it|t)\s*\(\s*["'`]/gm) ?? []).length;
    if (!next || !tests || (!cmd.py && !(fw === "cargo" ? /#\[test\]/.test(next) : fw === "go" ? /^func Test\w+\(/m.test(next) : fw ? /\b(?:test|it)\(/.test(next) : /node:test/.test(next)))) { if (attempt === 0) { code = next; run = { passed: 0, failed: 0, loadError: "no tests in the answer", failures: "" }; continue; } return fail("the checker's answer held no tests"); }
    code = next.endsWith("\n") ? next : next + "\n";
    run = await runAcceptance(o.root, { path: checkPath, code, run: cmd.run, py: cmd.py, ...(fw ? { framework: fw } : {}), ...(o.hoist ? { hoist: o.hoist } : {}) }, o.signal, o.timeoutSec);
    // The test tool itself is missing (dependencies not installed): no rewrite of the file can fix that, and a run
    // that never started is not a check failing on the old code.
    const missing = run.loadError || run.passed === 0 ? missingTool(`${run.loadError}\n${run.failures}\n${run.output ?? ""}`) : null;
    if (missing) return fail(missing);
    if (!run.loadError || expected(run.loadError)) break;
  }
  if (!run || !code) return fail("no usable check file");
  if (run.loadError && !expected(run.loadError)) return fail(`the check file did not load on the project: ${run.loadError.split("\n")[0]!.slice(0, 200)}`);
  return { path: checkPath, code, run: cmd.run, py: cmd.py, ...(fw ? { framework: fw } : {}), original: { passed: run.passed, failed: run.failed, loadError: run.loadError }, tokens, calls };
}

