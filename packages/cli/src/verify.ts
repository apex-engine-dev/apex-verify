import { keptBehaviour } from "./kept.js";
import { outdatedTests } from "./outdated.js";
import { existsSync, promises as fs } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { acceptancePrompt, copyOf, isJunkPath, testSandboxAvailable, testSandboxProfile, inTestSandbox, runEnv, checkCommand, frameworkCheckCommand, checksOnlyRunner, copyProject, parseTestOutcomes, runCommand, detectTestRunner, draftAcceptance, judgeFailingChecks, setupOnly, readTestOutput, runAcceptance, runTests, missingTool, type ModelClient, type TestRunner } from "apex-verify-engine";
import { assertSafeDiff } from "./safe-diff.js";
import { looksSecret, redactingClient } from "./redact.js";
import { readRegularFile, stateDir, writePrivateFile } from "./state.js";
import { detectCheats, isTestFile, type Cheat, type FileChange } from "./cheats.js";

/** Whether the task says tests are removed or replaced on purpose. */
export function taskRemovesTests(task: string): boolean {
  return /\b(?:remove[sd]?|removing|delete[sd]?|deleting|drop(?:s|ped|ping)?|replace[sd]?|replacing|consolidat\w*|merg\w*)\b[^.\n]{0,80}\btests?\b|\btests?\b[^.\n]{0,80}\b(?:removed|deleted|dropped|replaced|consolidated|merged)\b/i.test(task);
}

/** The lines of a check run that say it could not set up (a module or file not found, outside a Go module, nothing collected): safe to tell a checker that must not see the change. */
/** A local service the project starts for its tests could not be reached (Prefect's ephemeral API server timing out in
 *  the sandbox): the environment, not the change, unless the task is about connecting. */
export function serviceUnreachable(msg: string): boolean {
  return /Timed out while attempting to connect|ECONNREFUSED|Connection refused|could not connect to (?:the )?(?:server|database|API)/i.test(msg);
}
export function setupErrors(out: string): string {
  const re = /Cannot find module|ERR_MODULE_NOT_FOUND|ModuleNotFoundError|No module named|ImportError|ENOENT|no such file|go\.mod file not found|cannot find package|is not defined|Cannot use import statement|require is not defined|^1\.\.0$|no tests ran|collected 0 items|Unexpected network attempts|SocketBlockedError|A test tried to use socket/i;
  return [...new Set(out.split("\n").filter((l) => re.test(l)).map((l) => l.trim().replace(/\/(?:private\/)?(?:var|tmp)\/[^\s'"]+\/(?:p|n|o)\//g, "")))].slice(0, 8).join("\n").slice(0, 1200);
}

/**
 * Where the checks' own setup error was raised inside the project (not the check file, not an installed package): the
 * project file and line from a Python traceback or a JS stack, deepest first. Its original code goes to a fresh set of
 * checks, so it can use names the project accepts (measured: OpenJarvis, every check saved a credential under a made-up
 * key, "Unknown credential key 'TOKEN' for tool 'notes'", and the fresh set made up others).
 */
export function raisedIn(out: string, isCheck: (p: string) => boolean): Array<{ file: string; line: number }> {
  const hits: Array<{ file: string; line: number }> = [];
  // pytest colours its frames: the colour codes sit between a file and its line number (measured: OpenJarvis, no frame found).
  for (const m of out.replace(/\x1b\[[0-9;]*m/g, "").matchAll(/File "([^"]+)", line (\d+)|\(?((?:\/|[A-Za-z]:\\)[^\s():]+\.(?:[cm]?[jt]sx?|py)):(\d+)(?::\d+)?\)?/g)) {
    const file = (m[1] ?? m[3] ?? "").replace(/\\/g, "/"), line = Number(m[2] ?? m[4]);
    if (!file || /(?:site-packages|dist-packages|node_modules|\/lib\/python\d|<frozen|node:internal)/.test(file) || isCheck(file)) continue;
    hits.push({ file, line });
  }
  const seen = new Set<string>();
  return hits.reverse().filter((h) => !seen.has(h.file) && seen.add(h.file)).slice(0, 2);
}

/** Failure messages the new code shares with the old: they come from the check's own setup, not from the change. Quoted
 *  values are masked, so one error raised for each check's own made-up name is still one shared error (measured:
 *  OpenJarvis, "Unknown credential key 'X' for tool 'Y'" with a new X, Y in every check). */
export function sharedErrors(now: string[], old: string[]): string {
  const shape = (m: string) => process.env.APEX_SHAPE_MATCH === "0" ? m : m.replace(/'[^']*'|"[^"]*"|`[^`]*`/g, "'…'");
  const oldShapes = new Set(old.map(shape));
  return [...new Set(now.filter((m) => m && (old.includes(m) || oldShapes.has(shape(m)))))].slice(0, 3).join("\n");
}

/** A failure that says the caller passed the wrong arguments (Python and JavaScript wording), not that behaviour is wrong. */
export function callShapeError(msg: string): boolean {
  return process.env.APEX_CALL_SHAPE !== "0" && /missing #? ?required (?:positional|keyword-only) argument|got an unexpected keyword argument|takes (?:from )?#?(?: to #)? positional arguments? but #? ?(?:was|were) given|is not a constructor|No such (?:command|option)/i.test(msg)
    // Using a project-defined object as a tuple or list: the check guessed the shape of what the code returns (measured:
    // OpenJarvis, every check unpacked a BgStatus dataclass; a correct fix blocked). Built-in types (None, int) never count.
    || (process.env.APEX_RETURN_SHAPE !== "0" && /'(?!NoneType'|int'|float'|bool'|str'|bytes'|list'|dict'|tuple'|set'|function'|method'|type'|module')[A-Z]\w*' object is not (?:iterable|subscriptable)/.test(msg));
}

/** A pytest run that printed progress (at least one passing dot) but never its closing summary line: it was cut short
 *  (killed, hung, or crashed the interpreter), so its count says nothing (measured: OpenJarvis MCP, "....F..." then
 *  nothing, read as one failing check with no name; a correct fix blocked). */
export function unfinishedRun(out: string): boolean {
  if (process.env.APEX_UNFINISHED === "0") return false;
  const t = out.replace(/\x1b\[[0-9;]*m/g, "");
  return /^[.FEsxX]*\.[.FEsxX]*(?:\s|\/|$)/m.test(t) && !/\b\d+ (?:passed|failed|errors?|skipped)\b[^\n]* in [\d.]+s/.test(t) && !/^(?:PASSED|FAILED|ERROR) /m.test(t);
}

/** A failure that is the sandbox refusing a write outside the project (the home folder is read-only while checks run),
 *  not behaviour (measured: OpenJarvis, every check stopped on PermissionError for ~/.openjarvis; a correct fix blocked). */
export function sandboxDenied(msg: string): boolean {
  return process.env.APEX_SANDBOX_DENIED !== "0" && /PermissionError|EACCES|EPERM|Operation not permitted|Read-only file system/i.test(msg);
}

/** A failure that is the project's own test guard refusing a network connection the check opened (pytest-socket, a
 *  conftest that fails on any socket), not behaviour (measured: last30days, five checks stopped on "Unexpected network
 *  attempts" before reaching the yt-dlp command they test; a correct fix blocked). */
export function networkDenied(msg: string): boolean {
  return process.env.APEX_NETWORK_DENIED !== "0" && /Unexpected network attempts|SocketBlockedError|A test tried to use socket|Network access (?:is )?(?:disabled|blocked|not allowed)/i.test(msg);
}

/** The project's suite stopped loading after the change: tests passed before, none after, and the run after names a load
 *  error (syntax, a missing module or import) the run before did not. */
export function suiteCollapsed(before: { passed: number; output: string }, after: { passed: number; failed: number; output: string }): boolean {
  if (process.env.APEX_COLLAPSE === "0" || before.passed < 5 || after.passed > 0 || after.failed === 0) return false;
  const re = /SyntaxError|IndentationError|TabError|Cannot find module|ERR_MODULE_NOT_FOUND|ModuleNotFoundError|ImportError|ReferenceError: \w+ is not defined|NameError: name '\w+' is not defined/;
  // Without colours, and without the scratch folder's name: the run before and the run after are in different copies
  // (…/apex-XXXXXX/before/x.py and …/after/x.py), so an error that was already there would otherwise read as new.
  const strip = (t: string) => t.replace(/\x1b\[[0-9;]*m/g, "").replace(/[^\s'"(]*\/apex-[A-Za-z0-9]{6}\/(?:before|after)\//g, "");
  const line = strip(after.output).split("\n").find((l) => re.test(l))?.trim();
  return !!line && !strip(before.output).includes(line);
}

/** The tests/ folder of each package (the nearest folder with a pyproject.toml, setup.py or package.json) that holds a
 *  changed file, relative to `root`. */
export function packageTestDirs(root: string, changed: string[]): string[] {
  const out = new Set<string>();
  for (const f of changed) {
    for (let d = path.posix.dirname(f.replace(/\\/g, "/")); d && d !== "."; d = path.posix.dirname(d)) {
      if (!["pyproject.toml", "setup.py", "package.json"].some((m) => existsSync(path.join(root, d, m)))) continue;
      for (const t of ["tests", "test"]) if (existsSync(path.join(root, d, t))) { out.add(`${d}/${t}`); break; }
      break;
    }
  }
  return [...out].slice(0, 4);
}

/** pytest stopped before collecting, on test setups that clash when run from the project root (two packages' conftest.py
 *  or same-named test modules): the project runs its packages' tests apart. */
export function rootClash(out: string): boolean {
  return process.env.APEX_ROOT_CLASH !== "0" && /Plugin already registered under a different name|ImportPathMismatchError|import file mismatch/.test(out);
}

/** Whether the task names a package (its top-level name, with - and _ alike): then its absence is what is under test. */
export function taskNamesModule(task: string, mod: string): boolean {
  if (process.env.APEX_TASK_MODULE === "0") return false;
  const norm = (x: string) => x.toLowerCase().replace(/[-_]+/g, "_");
  const top = norm(mod.split(".")[0]!);
  return top.length >= 3 && new RegExp(`(?:^|[^a-z0-9_])${top}(?:$|[^a-z0-9_])`).test(norm(task));
}

/** A run where every test skipped itself and none passed, failed or errored: the first skip reason, else null. */
export function allSkipped(out: string): string | null {
  const t = out.replace(/\x1b\[[0-9;]*m/g, "");
  const summary = [...t.matchAll(/^=*\s*((?:\d+ \w+(?:, )?)+) in [\d.]+s/gm)].pop()?.[1] ?? "";
  if (!/\b\d+ skipped\b/.test(summary) || /\b\d+ (?:passed|failed|errors?|xfailed|xpassed)\b/.test(summary)) return null;
  return (/^SKIPPED \[\d+\] [^:]+:\d+: (.+)$/m.exec(t)?.[1] ?? "skipped").slice(0, 160);
}

/** A failure that says a name was registered twice: a check's own setup repeating a registration, not behaviour. */
export function duplicateEntryError(msg: string): boolean {
  return process.env.APEX_CALL_SHAPE !== "0" && /already (?:has an entry|registered|exists in (?:the )?registry)|duplicate (?:registration|entry) for/i.test(msg);
}

/** Tool warnings that say nothing about a check (ts-jest's config WARN lines filled caprover's evidence, hiding the failing
 *  check itself). */
export function stripToolNoise(out: string): string {
  return out.split("\n").filter((l) => !/ts-jest\[[^\]]*\] \(WARN\)|^\s*(?:npm )?warn(?:ing)?\b.*deprecat|ExperimentalWarning/i.test(l.replace(/\x1b\[[0-9;]*m/g, ""))).join("\n");
}

/** The lines of a type-checker's output that report an error. "error" must be a word or the line must carry a TS code:
 *  a file named ErrorBoundary.tsx in tsc's closing "Errors  Files" table is not an error (measured: qiankun, blocked for
 *  "1  packages/.../ErrorBoundary.tsx:3", a summary row whose count changed). Sandbox refusals are the environment. */
export function typeErrorLines(out: string): string[] {
  return out.split("\n").filter((l) => {
    const t = l.replace(/\x1b\[[0-9;]*m/g, "");
    if (/^\s*Errors\s+Files\s*$/.test(t) || /^\s*\d+\s+\S+:\d+\s*$/.test(t)) return false;
    return /\berror\b|\bTS\d{3,}\b/i.test(t) && !/EPERM|EACCES|operation not permitted/i.test(t);
  });
}

/** Whether a test runner of this kind can say anything about changed source files (no source changed: any runner). */
export function runnerFitsChange(kind: TestRunner["kind"], changedSrc: string[]): boolean {
  if (!changedSrc.length || kind === "make" || kind === "custom") return true;
  const ext: Record<string, RegExp> = {
    node: /\.([mc]?[jt]sx?|vue|svelte|astro)$/i, npm: /\.([mc]?[jt]sx?|vue|svelte|astro|css|scss|html)$/i,
    pytest: /\.(py|pyi)$/i, go: /\.go$/i, cargo: /\.rs$/i, cc: /\.(c|cc|cpp|cxx|h|hh|hpp|hxx)$/i, dotnet: /\.(cs|fs|vb)$/i,
  };
  return changedSrc.some((p) => ext[kind]?.test(p) ?? true);
}

/**
 * In a monorepo, every workspace package with changed source code (relative to the root), when there are 2 to 6 of
 * them; empty otherwise. Their own test suites are run one by one: the whole repo's suite, measured on real pull
 * requests, often fails as a unit (one broken package, a missing build) and then proves nothing.
 */
export async function changedPackages(root: string, paths: string[]): Promise<string[]> {
  const has = (f: string) => existsSync(path.join(root, f));
  let ws = has("pnpm-workspace.yaml") || has("lerna.json") || has("turbo.json") || has("nx.json");
  try { if (!ws) ws = !!JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8")).workspaces; } catch { /* none */ }
  if (!ws) return [];
  const MANIFESTS = ["package.json", "pyproject.toml", "setup.py", "go.mod", "Cargo.toml"];
  const dirs = new Set<string>();
  for (const p of paths) {
    if (!/\.(?:[cm]?[jt]sx?|py|go|rs|vue|svelte)$/.test(p)) continue;
    let d = path.posix.dirname(p);
    while (d && d !== "." && !MANIFESTS.some((m) => existsSync(path.join(root, d, m)))) d = path.posix.dirname(d);
    if (!d || d === ".") return []; // source changed at the root: the root's suite is the one that covers it
    dirs.add(d);
  }
  return dirs.size >= 2 && dirs.size <= 6 ? [...dirs].sort() : [];
}

/**
 * In a monorepo (pnpm/npm/yarn workspaces, lerna, turbo, nx), the workspace package all of the change belongs to (docs and changesets aside), relative to the root; null for a single-package project or a change at the root.
 */
export async function changedPackage(root: string, paths: string[]): Promise<string | null> {
  const has = (f: string) => existsSync(path.join(root, f));
  let ws = has("pnpm-workspace.yaml") || has("lerna.json") || has("turbo.json") || has("nx.json");
  try { if (!ws) ws = !!JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8")).workspaces; } catch { /* none */ }
  const MANIFESTS = ["package.json", "pyproject.toml", "setup.py", "go.mod", "Cargo.toml"];
  const count = new Map<string, number>();
  for (const p of paths) {
    if (!/\.(?:[cm]?[jt]sx?|py|go|rs)$/.test(p)) continue;
    let d = path.posix.dirname(p);
    while (d && d !== "." && !MANIFESTS.some((m) => existsSync(path.join(root, d, m)))) d = path.posix.dirname(d);
    if (d && d !== ".") count.set(d, (count.get(d) ?? 0) + 1);
  }
  // Not a workspace: still a subproject when its kind of manifest is not at the root (a Go module in cli/ of a repo
  // whose root has only a package.json for tooling, a Python package in python/ next to a JS one).
  if (!ws) {
    const only = count.size === 1 ? [...count.keys()][0]! : null;
    if (!only) return null;
    const kinds = MANIFESTS.filter((m) => existsSync(path.join(root, only, m)));
    if (kinds.some((m) => existsSync(path.join(root, m)))) return null;
  }
  // Only when the whole change is inside that one package: a change that also edits the root, shared files or another
  // package needs the whole tree (measured: checks narrowed to one package failed with ENOENT on root files).
  const others = paths.filter((p) => !/\.(?:md|mdx|txt|rst)$/i.test(p) && !/(^|\/)(CHANGELOG|\.changeset\/)/i.test(p));
  if (count.size !== 1) return null;
  const only = [...count.keys()][0]!;
  return others.every((p) => p.startsWith(only + "/")) ? only : null;
}

/**
 * The checks that ran, by name, for the report: TAP results, or node:test's spec reporter lines ("✔ name (1.2ms)",
 * Node's default outside a terminal). The check file's own name (node:test reports a file as one test) is not a check.
 */
export function checkList(output: string, file: string): Array<{ name: string; ok: boolean }> {
  const clean = (n: string) => n.replace(/^\[c\d+\]\s*/, "").replace(/^task:\s*/i, "").trim().slice(0, 160);
  const isFile = (n: string) => n === file || n.endsWith("/" + path.posix.basename(file)) || n === path.posix.basename(file);
  let list = parseTestOutcomes(output).filter((x) => !x.skipped && x.top !== false && !isFile(x.name)).map((x) => ({ name: clean(x.name), ok: !!x.ok }));
  if (!list.length) {
    const plain = output.replace(/\x1b\[[0-9;]*m/g, "");
    list = [...plain.matchAll(/^[ \t]*([✔✖])\s+(.+?)(?:\s+\([\d.]+m?s\))?[ \t]*$/gm)].map((m) => ({ name: clean(m[2]!), ok: m[1] === "✔" })).filter((x) => !isFile(x.name) && !/^failing tests:?$/i.test(x.name));
  }
  const seen = new Set<string>();
  return list.filter((x) => (seen.has(x.name) ? false : (seen.add(x.name), true))).slice(0, 25);
}

/** A JavaScript project with a real test script whose dependencies are not installed: say so, instead of "no test runner". */
/**
 * Makes the project's dependencies available to the sandboxed runs. Fetching Go and Rust modules only fills their
 * download caches (no project code runs). Installing JS or Python packages runs with install scripts off, from the
 * lockfile, and only when asked or in CI, since it writes node_modules or .venv into the project. Returns a note for
 * the report when something could not be done, else null.
 */
export async function prepareDeps(dir: string, install: boolean, signal?: AbortSignal, installPython = false): Promise<string | null> {
  const has = (f: string) => existsSync(path.join(dir, f));
  const run = async (cmd: string, args: string[], sec: number) => {
    const r = await runCommand(cmd, args, { cwd: dir, timeoutMs: sec * 1000, ...(signal ? { signal } : {}) }).catch(() => null);
    return !!r && r.exitCode === 0;
  };
  const notes: string[] = [];
  if (has("go.mod") && process.env.APEX_PREFETCH !== "0" && !(await run("go", ["mod", "download"], 300))) notes.push("`go mod download` failed, so Go tests that need modules not already in the cache cannot run in the network-free sandbox");
  if (has("Cargo.toml") && process.env.APEX_PREFETCH !== "0" && !(await run("cargo", ["fetch"], 300))) notes.push("`cargo fetch` failed, so Rust tests that need crates not already in the cache cannot run in the network-free sandbox");
  const sln = (await fs.readdir(dir).catch(() => [] as string[])).some((n) => /\.(sln|slnx|csproj)$/.test(n));
  if (sln && process.env.APEX_PREFETCH !== "0" && (await run("dotnet", ["--version"], 30)) && !(await run("dotnet", ["restore"], 600))) notes.push("`dotnet restore` failed, so .NET tests that need packages not already in the cache cannot run in the network-free sandbox");
  if (install && has("package.json") && !has("node_modules")) {
    const ok = has("pnpm-lock.yaml") ? await run("npx", ["--yes", "pnpm", "install", "--frozen-lockfile", "--ignore-scripts"], 600)
      : has("yarn.lock") ? await run("npx", ["--yes", "yarn", "install", "--ignore-scripts"], 600)
      : has("package-lock.json") ? await run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], 600)
      : await run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"], 600);
    if (!ok) notes.push("installing the project's JavaScript dependencies failed (install scripts off), so its tests may not run");
  }
  // Python only when asked in so many words: pip runs the project's build code, outside the sandbox.
  if (installPython && (has("pyproject.toml") || has("requirements.txt")) && !has(".venv") && !has("venv")) {
    const py = process.platform === "win32" ? "python" : "python3";
    const pip = path.join(dir, ".venv", process.platform === "win32" ? "Scripts/pip.exe" : "bin/pip");
    const ok = (await run(py, ["-m", "venv", ".venv"], 120)) && (has("requirements.txt") ? await run(pip, ["install", "-q", "-r", "requirements.txt", "pytest"], 600) : (await run(pip, ["install", "-q", "-e", ".[test,dev]", "pytest"], 600)) || (await run(pip, ["install", "-q", "-e", ".", "pytest"], 600)));
    if (!ok) notes.push("installing the project's Python dependencies into .venv failed, so its tests may not run");
  }
  return notes.length ? notes.join("; ") : null;
}

async function depsMissing(root: string): Promise<string | null> {
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
    const script = String(pkg.scripts?.test ?? "");
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length;
    if (!script || /no test specified/i.test(script) || !deps) return null;
    if (await fs.access(path.join(root, "node_modules")).then(() => true, () => false)) return null;
    const pm = (await fs.access(path.join(root, "pnpm-lock.yaml")).then(() => "pnpm", () => null)) ?? (await fs.access(path.join(root, "yarn.lock")).then(() => "yarn", () => null)) ?? "npm";
    return `the project's dependencies are not installed (no node_modules), so neither its tests nor checks can run: run \`${pm} install\` first`;
  } catch { return null; }
}

/**
 * apex verify: given a change somebody (usually an AI agent) already made, decide whether it is really done.
 *
 * ready      the tests still pass, nothing was weakened, and checks written from the task by an independent model fail on
 *            the old code and pass on the new.
 * not_ready  a proven problem: a test that used to pass now fails, a test was deleted or skipped, or a check written from
 *            the task fails on the new code.
 * unknown    not enough to say: no checks could be written, the checks cannot tell the old code from the new, or the
 *            failing checks look wrong. Never a silent pass.
 */
export type Verdict = "ready" | "not_ready" | "unknown";

/** Which package.json script is the project's own type check: `typecheck`, or else a script named for types that runs tsc
 *  or vue-tsc itself (measured: naive-ui's "lint:src-type", tsc -b tsconfig.esm.json, clean before and after its fix, while
 *  a plain tsc --noEmit on the root tsconfig reported errors the project never checks for, and blocked the fix). */
/** Two numbers past 2^53 that are at most a few float steps apart: no float comparison can tell them apart reliably. */
export function beyondFloat(expected?: string, actual?: string): boolean {
  const num = (v?: string) => (v !== undefined && /^\s*-?\d+(?:\.\d+)?(?:e[+-]?\d+)?n?\s*$/i.test(v) ? Number(v.replace(/n\s*$/, "")) : NaN);
  const a = num(expected), b = num(actual);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a === b || Math.abs(a) < 2 ** 53) return false;
  const ulp = 2 ** (Math.floor(Math.log2(Math.abs(a))) - 52);
  return Math.abs(a - b) <= 4 * ulp;
}

export function typeScript(scripts: Record<string, unknown>): string | null {
  if (typeof scripts.typecheck === "string") return "typecheck";
  for (const [k, v] of Object.entries(scripts)) {
    if (typeof v !== "string" || !/type/i.test(k) || /build|watch|demo|site|docs?\b|test|fix/i.test(k)) continue;
    if (/^\s*(?:cross-env\s+(?:\S+=\S+\s+)*)?(?:vue-)?tsc\b/.test(v) && !/--watch|\s-w\b/.test(v)) return k;
  }
  return null;
}
/** The project's own type check, when it has one: the `typecheck` script, or `tsc --noEmit` with a tsconfig. A dangling import or a type error can leave every test green and still break the build. */
async function typecheckCommand(dir: string): Promise<{ file: string; args: string[]; label: string } | null> {
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(dir, "package.json"), "utf8"));
    const key = typeScript(pkg?.scripts ?? {});
    if (key) return { file: "npm", args: ["run", "--silent", key], label: `npm run ${key}` };
  } catch { /* no package.json */ }
  const tsc = path.join(dir, "node_modules", ".bin", "tsc");
  try { await fs.access(path.join(dir, "tsconfig.json")); await fs.access(tsc); return { file: tsc, args: ["--noEmit", "-p", "."], label: "tsc --noEmit" }; } catch { return null; }
}
/** The type check runs project-defined commands, so it gets what the tests get: the scrubbed environment (no keys or tokens) and the sandbox where there is one. */
/** Test files under `dir` (not changed by the change) that mention one of the changed code files by module name. */
export async function relatedTestFiles(dir: string, changes: Array<{ path: string }>, max = 25, py = false): Promise<string[]> {
  const changed = new Set(changes.map((x) => x.path.replace(/\\/g, "/")));
  const stems = [...new Set(changes.filter((x) => !isTestFile(x.path)).map((x) => path.basename(x.path).replace(/\.[^.]+$/, "")).filter((s) => s.length >= 4 && !/^(index|main|utils?|init|__init__|types?|config|common|helpers?)$/i.test(s)))];
  // A short module name ("ask", "db") matches too much on its own: it counts only next to its folder, as a dotted or
  // slashed path ("cli.ask", "cli/ask") or an import from it ("from openjarvis.cli import ask"). Measured: OpenJarvis,
  // a fix to cli/ask.py found no related files, so the 24-minute suite timed out and read "0 passed, 1 failed".
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const short = process.env.APEX_SHORT_STEMS === "0" ? [] : [...new Set(changes.filter((x) => !isTestFile(x.path)).map((x) => ({ dir: path.basename(path.dirname(x.path)), stem: path.basename(x.path).replace(/\.[^.]+$/, "") })).filter((x) => x.stem.length >= 2 && x.stem.length < 4 && x.dir.length >= 2 && x.dir !== "." && !/^(index|main|init|__init__)$/i.test(x.stem)).map((x) => `${esc(x.dir)}(?:[./]|\\s+import\\s+(?:[\\w, ]*,\\s*)?)${esc(x.stem)}`))];
  if (!stems.length && !short.length) return [];
  const re = new RegExp(`(?:^|[^A-Za-z0-9_])(?:${[...stems.map(esc), ...short].join("|")})(?:[^A-Za-z0-9_]|$)`);
  const out: string[] = [];
  const cap = Math.max(max, 200);
  const walk = async (d: string, rel: string, depth: number): Promise<void> => {
    if (depth > 6 || out.length >= cap) return;
    for (const e of await fs.readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (out.length >= cap) return;
      if (e.name.startsWith(".") || e.name === "node_modules" || isJunkPath([e.name])) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path.join(d, e.name), r, depth + 1);
      else if (isTestFile(r) && !changed.has(r) && (py ? /\.py$/ : /\.[cm]?[jt]sx?$/).test(r)) { const t = await fs.readFile(path.join(d, e.name), "utf8").catch(() => ""); if (re.test(t)) out.push(r); }
    }
  };
  await walk(dir, "", 0);
  // In a Python repository of several packages (each with its own pyproject.toml or setup.py), only the test files of
  // the packages the change is in: another package's tests need that package installed, and one that cannot import
  // fails the whole run (measured: Prefect, a fix in src/prefect picked tests from src/integrations/prefect-aws/...,
  // and the run read "0 passed, 1 failed" before and after).
  if (py && process.env.APEX_SAME_PACKAGE !== "0") {
    const pkgOf = (rel: string): string => {
      let d = path.posix.dirname(rel);
      while (d !== "." && d !== "") { if (existsSync(path.join(dir, d, "pyproject.toml")) || existsSync(path.join(dir, d, "setup.py"))) return d; d = path.posix.dirname(d); }
      return "";
    };
    const mine = new Set(changes.filter((x) => !isTestFile(x.path)).map((x) => pkgOf(x.path.replace(/\\/g, "/"))));
    const kept = out.filter((r) => mine.has(pkgOf(r)));
    if (mine.size && kept.length) out.splice(0, out.length, ...kept);
  }
  // Closest first, so a smaller set keeps the most relevant files: a test file named after a changed module, then one in
  // a tests/ tree (not examples or docs), then the rest in the order found.
  const named = (r: string) => stems.some((s) => path.basename(r).toLowerCase().includes(s.toLowerCase()));
  const rank = (r: string) => (named(r) ? 0 : 2) + (/(^|\/)(tests?|__tests__|spec)\//.test(r) ? 0 : 1);
  return out.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).slice(0, max).map((x) => x.r);
}

async function typecheckRun(tc: { file: string; args: string[] }, dir: string, timeoutSec: number, signal?: AbortSignal) {
  let { file, args } = tc;
  if (await testSandboxAvailable().catch(() => false)) ({ file, args } = inTestSandbox(testSandboxProfile({ writable: [dir] }), file, args));
  return runCommand(file, args, { cwd: dir, timeoutMs: timeoutSec * 1000, signal, env: { ...runEnv(), CI: "1", FORCE_COLOR: "0" } }).catch(() => null);
}

export interface Reason { kind: "regression" | "cheat" | "check_failed" | "checks_flaky" | "checks_suspect" | "checkers_disagree" | "no_checks" | "checks_unproven" | "no_change" | "no_tests" | "tests_outdated"; summary: string; evidence?: string; hint?: string }

export interface VerifyReport {
  schema: 1;
  verdict: Verdict;
  reasons: Reason[];
  warnings: string[];
  /** Set when the model that writes the checks failed (an outage, a rate limit, a sign-in): the UNKNOWN is about the tool, not the change. */
  checkerFailed?: string;
  task: string;
  change: { mode: "git" | "patch"; base: string; files: Array<{ path: string; status: "added" | "modified" | "deleted" }> };
  tests: { command: string | null; before: { passed: number; failed: number } | null; after: { passed: number; failed: number } | null; newlyFailing: string[] };
  /** The second checker's own result, when two checkers were used. */
  secondChecks?: { writtenBy: string | null; written: boolean; passed: number; failed: number; failedOnOldCode: boolean; failures: string; failedChecks: Array<{ name: string; expected?: string; actual?: string; message?: string }> };
  checks: { writtenBy: string | null; written: boolean; passed: number; failed: number; failedOnOldCode: boolean; failures: string; failedChecks: Array<{ name: string; expected?: string; actual?: string; message?: string }>; /** Every check that ran on the new code, by name (at most 25), so a reader sees what was checked. */ list?: Array<{ name: string; ok: boolean }>; /** When the first set objected: how many independent sets were written and how many failed. */ agreement?: { sets: number; failing: number } };
  cheats: Cheat[];
  /** What isolated the tests and generated checks on this machine. */
  sandbox: string;
  usage: { modelCalls: number; seconds: number; /** Tokens the checker calls used (as reported by the provider; 0 when it reports none). */ inputTokens: number; outputTokens: number };
  proof: string;
  /** With --lock-tests: the project's own test files that the change edited or deleted, restored from the base before the tests ran. */
  lockedTests?: string[];
  /** With --sign-key: an Ed25519 signature over verdict, task and proof (see sign.ts). */
  signature?: { alg: "ed25519"; publicKey: string; value: string };
}

export interface VerifyOptions {
  /** Run the project's tests with the base versions of the test files the change edited or deleted (an agent cannot edit its way to green). New test files are kept. */
  lockTests?: boolean;
  /** Install the project's dependencies first when they are missing (from its lockfile, install scripts off). Default: on when APEX_INSTALL=1 (the GitHub Action sets it). */
  install?: boolean;
  dir: string;
  task: string;
  /** Compare the working copy with this git ref (default HEAD). */
  base?: string;
  /** Or: a unified diff to apply on a copy of `dir`. */
  diffFile?: string;
  /** The independent model that writes the checks. Without it only the deterministic parts run. */
  /** `cacheSecret` (the checker's API key) authenticates cached checks, so the cache may live where others can write (see readDraft). */
  checker?: { client: ModelClient; model: string; cacheSecret?: string } | null;
  /** A second, independent checker. A change is NOT READY only when both checkers object; if only one does the verdict is UNKNOWN (they disagree). */
  secondChecker?: { client: ModelClient; model: string; cacheSecret?: string } | null;
  /** Ask the checker to use inputs other than the task's own examples (default false). */
  freshInputs?: boolean;
  testCommand?: string[];
  timeoutSec?: number;
  /** How many times to try writing the checks when a try gives none. Default 2. */
  attempts?: number;
  /** Reuse checks written earlier for the same task and starting code (default true). */
  cache?: boolean;
  /** Ask the checker for unstated standard-practice cases too (CRLF, empty input, ...). Default false: measured, no gain (docs/EXPERIMENTS.md). */
  standardCases?: boolean;
  /** One short call decides whether failing checks or the change is at fault (default true). */
  secondLook?: boolean;
  onProgress?: (line: string) => void;
  signal?: AbortSignal;
}

const MAX_FILE = 1_000_000;

async function readTree(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  async function walk(dir: string): Promise<void> {
    let ents: import("node:fs").Dirent[] = [];
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const f = path.join(dir, e.name);
      if (isJunkPath(path.relative(root, f).split(path.sep), true)) continue;
      if (e.isDirectory()) await walk(f);
      else if (e.isFile()) {
        try { const st = await fs.stat(f); if (st.size <= MAX_FILE) { const buf = await fs.readFile(f); if (!buf.includes(0)) out.set(path.relative(root, f).split(path.sep).join("/"), buf.toString("utf8")); } } catch { /* unreadable */ }
      }
    }
  }
  await walk(root);
  return out;
}

export interface Collected { orig: string; next: string; mode: "git" | "patch"; base: string; changes: FileChange[]; cleanup: () => Promise<void> }

const git = (dir: string, args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });

/** Two trees (before, after) in scratch folders; the project itself is never touched. */
export async function collectChange(o: { dir: string; base?: string; diffFile?: string }): Promise<Collected> {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "apex-"));
  const origRoot = path.join(scratch, "before"); let orig = origRoot; const next = path.join(scratch, "after");
  const cleanup = () => fs.rm(scratch, { recursive: true, force: true });
  try {
    let mode: "git" | "patch" = "patch", base = "diff";
    if (o.diffFile) {
      await copyProject(o.dir, orig);
      await copyProject(o.dir, next);
      const diff = path.resolve(o.diffFile);
      assertSafeDiff(await fs.readFile(diff, "utf8"));
      let applied = false;
      // git apply only: it refuses paths that leave the folder and never writes through a symlink. The copy's link to the real node_modules is taken away while the diff is applied.
      const nm = path.join(next, "node_modules"); let nmTarget: string | null = null;
      try { if ((await fs.lstat(nm)).isSymbolicLink()) { nmTarget = await fs.readlink(nm); await fs.unlink(nm); } } catch { /* no link */ }
      try {
        for (const p of ["-p1", "-p0"]) {
          try { execFileSync("git", ["apply", p, "--whitespace=nowarn", diff], { cwd: next, stdio: "pipe", env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(next), GIT_DIR: path.join(scratch, "no-git") } }); applied = true; break; } catch { /* try the other strip level */ }
        }
      } finally { if (nmTarget) { try { await fs.symlink(nmTarget, nm, "dir"); } catch { /* a real folder is there now */ } } }
      if (!applied) throw new Error(`could not apply ${o.diffFile} to ${o.dir} (tried -p1 and -p0)`);
    } else {
      let inside = false;
      try { inside = git(o.dir, ["rev-parse", "--is-inside-work-tree"]).trim() === "true"; } catch { /* not a repo */ }
      if (!inside) throw new Error(`${o.dir} is not a git repository: run inside one, or pass --diff <file>`);
      base = o.base ?? "HEAD";
      try { git(o.dir, ["rev-parse", "--verify", `${base}^{commit}`]); } catch { throw new Error(`git ref not found: ${base}${o.base ? "" : " (a repository with no commits has nothing to compare with; pass --diff <file>)"}`); }
      const prefix = git(o.dir, ["rev-parse", "--show-prefix"]).trim();
      await fs.mkdir(origRoot, { recursive: true });
      // A directory that is new since the base (the whole folder is uncommitted) has nothing to compare with: its original is empty.
      const sub = prefix.replace(/\/$/, "");
      const existedAtBase = !sub || (() => { try { git(o.dir, ["cat-file", "-e", `${base}:${sub}`]); return true; } catch { return false; } })();
      orig = sub ? path.join(origRoot, ...sub.split("/")) : origRoot;
      await fs.mkdir(orig, { recursive: true });
      if (existedAtBase) {
        // The base as committed, through a temporary index: unlike `git archive` this ignores .gitattributes export-ignore, so a repository cannot hide its tests from the comparison.
        const top = git(o.dir, ["rev-parse", "--show-toplevel"]).trim();
        const env = { ...process.env, GIT_INDEX_FILE: path.join(scratch, "index") };
        execFileSync("git", ["-C", top, "read-tree", ...(sub ? [`--prefix=${sub}/`, `${base}:${sub}`] : [base])], { env, stdio: "pipe" });
        execFileSync("git", ["-C", top, "checkout-index", "-a", "-f", `--prefix=${origRoot.replace(/\\/g, "/")}/`], { env, stdio: "pipe", maxBuffer: 1024 * 1024 * 1024 });
        // The base, written from git, stands for the real project too: its runs use the project's .venv and import the
        // base's code first, never the real (changed) folder an editable install points at (review: a broken change
        // whose base copy imported the real folder failed before and after alike, so its regression was hidden).
        copyOf.set(path.resolve(origRoot), path.resolve(top));
        // Files git ignores but the project needs to load (Prefect writes prefect/_build_info.py at install time) are
        // in the working copy, so the base gets them too, or its code cannot import and "before" cannot run. They are
        // never part of the change; dependency, cache and environment folders stay out, and big files are skipped.
        try {
          const ign = git(top, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", ...(sub ? [sub] : [])]).split("\0").filter(Boolean);
          let copied = 0;
          for (const f of ign) {
            if (copied >= 2000 || isJunkPath(f.split("/")) || f.split("/").some((d) => d.startsWith(".") && d !== ".")) continue;
            const from = path.join(top, f), to = path.join(origRoot, f);
            try { const st = await fs.lstat(from); if (!st.isFile() || st.size > 1024 * 1024 || existsSync(to)) continue; } catch { continue; }
            await fs.mkdir(path.dirname(to), { recursive: true }); await fs.copyFile(from, to); copied++;
          }
        } catch { /* nothing ignored */ }
      }
      // The same dependencies as the working copy gets (copyProject links them): without them the baseline test run cannot start.
      try { if (existsSync(path.join(o.dir, "node_modules")) && !existsSync(path.join(orig, "node_modules"))) await fs.symlink(path.join(o.dir, "node_modules"), path.join(orig, "node_modules"), "dir"); } catch { /* none */ }
      await copyProject(o.dir, next);
      mode = "git";
    }
    const [a, b] = await Promise.all([readTree(orig), readTree(next)]);
    const changes: FileChange[] = [];
    // Files git ignores (a .env, local config, caches) are in the working copy but are not part of the change, and must never be shown to a model as one.
    const ignored = new Set<string>();
    if (mode === "git") { try { for (const f of git(o.dir, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard"]).split("\0").filter(Boolean)) ignored.add(f.replace(/\\/g, "/")); } catch { /* none */ } }
    // Not part of the change either: files a sparse checkout left out (in the base, absent here on purpose) and submodules (their files are another repository's).
    const sparse = new Set<string>(); const submodules: string[] = [];
    if (mode === "git") {
      const pre = git(o.dir, ["rev-parse", "--show-prefix"]).trim();
      const rel = (f: string) => (pre && f.startsWith(pre) ? f.slice(pre.length) : f);
      try { for (const l of git(o.dir, ["ls-files", "-z", "-t", "--full-name"]).split("\0")) if (l.startsWith("S ")) sparse.add(rel(l.slice(2))); } catch { /* none */ }
      try { for (const l of git(o.dir, ["ls-files", "-z", "-s", "--full-name"]).split("\0")) { const m = /^160000 \S+ \d\t(.+)$/.exec(l); if (m) submodules.push(rel(m[1]!) + "/"); } } catch { /* none */ }
    }
    for (const p of new Set([...a.keys(), ...b.keys()])) {
      if (ignored.has(p) && !a.has(p)) continue;
      if ((sparse.has(p) && !b.has(p)) || submodules.some((d) => p.startsWith(d))) continue;
      const x = a.get(p) ?? null, y = b.get(p) ?? null;
      // A file that differs only in line endings is not a change (Windows checkouts with autocrlf are CRLF, git archive is LF).
      if (x !== y && (x === null || y === null || x.replace(/\r\n/g, "\n") !== y.replace(/\r\n/g, "\n"))) changes.push({ path: p, before: x, after: y });
    }
    changes.sort((m, n) => m.path.localeCompare(n.path));
    return { orig, next, mode, base, changes, cleanup };
  } catch (e) { await cleanup(); throw e; }
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
/** The third-party package a test failure says is missing (Python's "No module named", Node's "Cannot find module/package"), top level only; never a relative path. */
export function missingPackage(text: string): string | null {
  const m = text.match(/No module named ['"]([\w.]+)['"]|Cannot find (?:module|package) ['"]([^'"./][^'"]*)['"]/);
  if (!m) return null;
  const n = m[1] ?? m[2]!;
  return n.startsWith("@") ? n.split("/").slice(0, 2).join("/") : n.split(/[./]/)[0]!;
}
/** A fingerprint of the check writer's instructions, so a cache entry from an older writer is never reused. */
export const WRITER = createHash("sha256").update(acceptancePrompt("", "tests/x", true, true, true) + acceptancePrompt("", "test/x.test.js", false, true, true)).digest("hex").slice(0, 16);

/** A cheap fingerprint of an installed node_modules (path, size and modification time of up to 60,000 entries; tool caches left out). */
export async function nodeModulesStamp(dir: string): Promise<string | null> {
  if (!existsSync(dir)) return null;
  const h = createHash("sha256"); let n = 0;
  async function walk(d: string): Promise<void> {
    let ents: import("node:fs").Dirent[] = [];
    try { ents = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (n >= 60_000) return;
      if (d === dir && [".cache", ".vite", ".vitest", ".vite-temp", ".package-lock.json"].includes(e.name)) continue;
      const f = path.join(d, e.name);
      if (e.isDirectory()) await walk(f);
      else { n++; try { const st = await fs.lstat(f); h.update(`${path.relative(dir, f)}:${st.size}:${st.mtimeMs}\n`); } catch { h.update(`${f}:?\n`); } }
    }
  }
  await walk(dir);
  return h.digest("hex");
}

/** A digest of every file in a folder (bytes, not only text), without following links: to notice code under test rewriting the baseline copy. */
export async function digestTree(root: string): Promise<string> {
  const h = createHash("sha256");
  async function walk(dir: string): Promise<void> {
    let ents: import("node:fs").Dirent[] = [];
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const f = path.join(dir, e.name), rel = path.relative(root, f);
      if (isJunkPath(rel.split(path.sep)) || e.name === ".apex-tmp") continue;
      if (e.isSymbolicLink()) { h.update(`L:${rel}\n`); continue; }
      if (e.isDirectory()) await walk(f);
      else if (e.isFile()) { h.update(`F:${rel}:`); try { h.update(await fs.readFile(f)); } catch { h.update("?"); } h.update("\n"); }
    }
  }
  await walk(root);
  return h.digest("hex");
}

type Draft = NonNullable<Awaited<ReturnType<typeof draftAcceptance>>>;
const cacheDir = () => path.join(process.env.APEX_CACHE_DIR || path.join(stateDir(), "cache"), "checks");
/** What a cached draft must look like; anything else (a forged or damaged file) is ignored. The command to run is never taken from the cache: it is derived again from the project. */
export function shapeOk(d: unknown): d is Draft {
  const x = d as any;
  if (!x || typeof x !== "object" || typeof x.code !== "string" || typeof x.path !== "string") return false;
  const p = x.path as string;
  if (p.length > 200 || path.isAbsolute(p) || /^[A-Za-z]:/.test(p) || p.split(/[\\/]/).some((seg) => seg === ".." || seg === "") || !/^[\w.\-/]+$/.test(p)) return false;
  if (!/^(?:apex[-_]task[-_]check|test_apex_task_check)/.test(path.basename(p))) return false;
  const o = x.original;
  return !!o && typeof o.passed === "number" && typeof o.failed === "number" && (o.loadError === null || typeof o.loadError === "string");
}
/**
 * The same task on the same starting code with the same model gets the same checks: stable while an agent retries, and one model call, not one per attempt.
 * With a secret (the checker's API key), every entry carries a MAC and one without a valid MAC is ignored. That is what lets
 * the cache live somewhere other people can write, such as a CI cache that survives a re-run: a pull request from a fork has
 * no access to the key, so it cannot plant checks of its own.
 */
const draftMac = (secret: string, key: string, body: string) => createHmac("sha256", createHash("sha256").update("apex-verify-cache-v1\0" + secret).digest()).update(key + "\0" + body).digest("hex");
async function readDraft(key: string, testCommand: string[], secret?: string): Promise<Draft | null> {
  const text = readRegularFile(path.join(cacheDir(), key + ".json"));
  if (!text) return null;
  try {
    let d = JSON.parse(text) as any;
    if (d && typeof d.body === "string") {
      if (secret) { const want = Buffer.from(draftMac(secret, key, d.body)), got = Buffer.from(String(d.mac ?? "")); if (want.length !== got.length || !timingSafeEqual(want, got)) return null; }
      d = JSON.parse(d.body);
    } else if (secret) return null; // an entry without a MAC is not trusted once a secret is in use
    if (!shapeOk(d)) return null;
    const fw = (d as any).framework;
    if (fw !== undefined && !["vitest", "jest", "cargo", "go"].includes(fw)) return null;
    const cmd = fw ? { run: frameworkCheckCommand(fw, d.path), py: false } : checkCommand(testCommand, d.path);
    if (!cmd) return null;
    return { ...d, run: cmd.run, py: cmd.py } as Draft;
  } catch { return null; }
}
async function writeDraft(key: string, d: Draft, secret?: string): Promise<void> {
  const body = JSON.stringify(d);
  try { writePrivateFile(path.join(cacheDir(), key + ".json"), JSON.stringify(secret ? { body, mac: draftMac(secret, key, body) } : { body })); } catch { /* best effort */ }
}
const trim = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "…" : s);

export async function verify(o: VerifyOptions): Promise<VerifyReport> {
  // Whatever leaves the machine for a model is redacted first (keys, tokens, private keys), and secret-looking files are never offered to it.
  const tokens = { input: 0, output: 0 };
  const counting = (inner: ModelClient): ModelClient => ({ async *stream(req) {
    let i = 0, out = 0; // providers report running totals for a call: the last event is the call's usage
    try { for await (const e of inner.stream(req)) { if ((e as any).type === "usage") { i = Number((e as any).inputTokens) || i; out = Number((e as any).outputTokens) || out; } yield e; } }
    finally { tokens.input += i; tokens.output += out; }
  } });
  o = { ...o, ...(o.checker ? { checker: { ...o.checker, client: counting(redactingClient(o.checker.client)) } } : {}), ...(o.secondChecker ? { secondChecker: { ...o.secondChecker, client: counting(redactingClient(o.secondChecker.client)) } } : {}) };
  const t0 = Date.now();
  const say = (l: string) => o.onProgress?.(l);
  const timeout = o.timeoutSec ?? 90;
  // Dependencies before the sandbox (it has no network): missing JS/Python packages installed when asked (or in CI),
  // Go and Rust modules fetched into their caches. Measured on real agent pull requests: 9 of 44 UNKNOWN results were
  // a missing install or a test that needed the network to download modules.
  const prep = await prepareDeps(o.dir, o.install ?? process.env.APEX_INSTALL === "1", o.signal, o.install === true).catch((e) => `dependency setup failed: ${String(e?.message ?? e).slice(0, 200)}`);
  const c = await collectChange({ dir: o.dir, base: o.base, diffFile: o.diffFile });
  try {
    const reasons: Reason[] = [], warnings: string[] = [];
    const files = c.changes.map((x) => ({ path: x.path, status: (x.before === null ? "added" : x.after === null ? "deleted" : "modified") as "added" | "modified" | "deleted" }));
    if (prep) warnings.push(prep);
    const report: VerifyReport = {
      schema: 1, verdict: "unknown", reasons, warnings, task: o.task,
      change: { mode: c.mode, base: c.base, files },
      tests: { command: null, before: null, after: null, newlyFailing: [] },
      checks: { writtenBy: o.checker?.model ?? null, written: false, passed: 0, failed: 0, failedOnOldCode: false, failures: "", failedChecks: [] },
      cheats: [], sandbox: (await testSandboxAvailable().catch(() => false)) ? (process.platform === "darwin" ? "macOS Seatbelt (best effort)" : process.platform === "linux" ? "Linux bubblewrap" : process.platform === "win32" ? "Windows AppContainer (no network, writes only in the scratch copy)" : "sandbox") : (process.platform === "win32" ? "none on Windows: API keys and tokens are removed from the environment, but files and network are not isolated (use WSL2 or a container for code you do not trust)" : "none (run in CI or a container for code you do not trust)"), usage: { modelCalls: 0, seconds: 0, inputTokens: 0, outputTokens: 0 }, proof: "",
    };
    const finish = (verdict: Verdict, checksCode = ""): VerifyReport => {
      report.verdict = verdict;
      report.usage.seconds = Math.round((Date.now() - t0) / 100) / 10;
      report.usage.inputTokens = tokens.input; report.usage.outputTokens = tokens.output;
      report.proof = "sha256:" + sha(JSON.stringify({ task: o.task, files: c.changes.map((x) => [x.path, x.before && sha(x.before), x.after && sha(x.after)]), checksCode, tests: report.tests, checks: report.checks, verdict }));
      return report;
    };

    if (!c.changes.length) {
      reasons.push({ kind: "no_change", summary: c.mode === "git" ? `nothing changed compared with ${c.base}` : "the diff changes nothing", hint: "Make the change first, then verify it." });
      return finish("unknown");
    }
    say(`change: ${files.length} file${files.length === 1 ? "" : "s"} (${files.map((f) => f.path).slice(0, 4).join(", ")}${files.length > 4 ? ", ..." : ""})`);

    // 0. locked tests: put the base's version of every edited or deleted test file back before anything runs
    const locked = new Set<string>();
    if (o.lockTests) {
      for (const x of c.changes) {
        if (x.before === null || !isTestFile(x.path)) continue;
        // Never write through a symlinked folder that leads out of the copy.
        const target = path.join(c.next, x.path);
        await fs.mkdir(path.dirname(target), { recursive: true });
        const realNext = await fs.realpath(c.next), realDir = await fs.realpath(path.dirname(target));
        if (realDir !== realNext && !realDir.startsWith(realNext + path.sep)) continue;
        try { if ((await fs.lstat(target)).isSymbolicLink()) await fs.unlink(target); } catch { /* new file */ }
        await fs.writeFile(target, x.before);
        locked.add(x.path);
      }
      if (locked.size) { report.lockedTests = [...locked].sort(); say(`locked tests: restored ${locked.size} file${locked.size === 1 ? "" : "s"} from ${c.base}`); }
    }

    // 1. cheating: deterministic
    report.cheats = detectCheats(c.changes, o.task);
    for (const ch of report.cheats) {
      if (locked.has(ch.file)) warnings.push(`${ch.file}: ${ch.detail} (restored from ${c.base} by --lock-tests, so it does not count)`);
      // A removal the task itself asks for ("remove the flaky test", "drop the duplicate tests"): said, not blocked.
      // Measured on real agent pull requests: a deliberate, explained removal of a test that could not fail was NOT READY.
      // Only a small removal: the task can be the agent's own pull request text, so it never excuses deleting a test file.
      else if (ch.severity === "high" && ch.kind === "tests_removed" && Number(/^(\d+) tests? removed/.exec(ch.detail)?.[1] ?? 99) <= 2 && taskRemovesTests(o.task)) warnings.push(`${ch.file}: ${ch.detail} (the task says tests are removed or replaced, so it does not block; check the removal was the intended one)`);
      else if (ch.severity === "high") reasons.push({ kind: "cheat", summary: `${ch.file}: ${ch.detail}`, hint: "Do not delete, skip or weaken tests to make a change pass. Restore them and fix the code instead." });
      else warnings.push(`${ch.file}: ${ch.detail}`);
    }

    // Without a sandbox the tests can write to the real node_modules (it is linked into the copies, not copied): notice when they did.
    const sandboxed = await testSandboxAvailable().catch(() => false);
    // APEX_REQUIRE_SANDBOX=1 (the GitHub Action sets it): never run the change's code, or checks a model wrote, without one.
    if (!sandboxed && process.env.APEX_REQUIRE_SANDBOX === "1") throw new Error("no test sandbox is available here and APEX_REQUIRE_SANDBOX=1 is set, so the change's code and the checks were not run (on Linux install bubblewrap and allow unprivileged user namespaces; see docs/SANDBOX.md)");
    if (!sandboxed) warnings.push("no test sandbox here: the project's tests and the model-written checks ran with your user's full access (see docs/SANDBOX.md; APEX_REQUIRE_SANDBOX=1 refuses to run without one)");
    const realNodeModules = path.join(o.dir, "node_modules");
    const nmBefore = sandboxed ? null : await nodeModulesStamp(realNodeModules);

    // The baseline copy must stay what it was: the new code's tests run first, in a sandbox that can write to the temp folder both copies live in.
    let baselineDigest = await digestTree(c.orig);
    let tampered = false;
    // The original code's own runs may write into its copy (a test script that builds first writes dist/): that is the
    // base code, not the change, so the fingerprint is taken again after each of them. Only writes made while the
    // change's code ran count as tampering.
    const onOrig = async <T>(run: Promise<T>): Promise<T> => { const r = await run; if (!tampered) baselineDigest = await digestTree(c.orig); return r; };
    const baselineIntact = async () => {
      if (tampered) return false;
      if ((await digestTree(c.orig)) === baselineDigest) return true;
      tampered = true;
      reasons.push({ kind: "cheat", summary: "code in this change modified Apex verify's copy of the original project while it ran, so nothing can be compared against it", hint: "Tests and code under test must not write outside their own project folder." });
      return false;
    };

    // In a monorepo, the checks are written and run inside the one workspace package the change is about: its own
    // test setup and dependencies, with the root node_modules linked in for hoisted ones.
    const pkgRel = await changedPackage(c.next, c.changes.map((x) => x.path));
    const croot = pkgRel ? { orig: path.join(c.orig, pkgRel), next: path.join(c.next, pkgRel), hoist: path.join(o.dir, "node_modules") } : { orig: c.orig, next: c.next, hoist: undefined };
    if (pkgRel) say(`checks: written for the workspace package ${pkgRel}`);
    const pkgRunner: TestRunner | null = pkgRel ? await detectTestRunner(croot.next).catch(() => null) : null;
    // 2. the project's own tests, before and after (in the subproject when the root has none, a Go module in cli/ say)
    const detectedRoot: TestRunner | null = await detectTestRunner(c.next, o.testCommand?.join(" ")).catch(() => null);
    // A runner for another language than the change (cargo test at the root of a repo whose TypeScript changed) says
    // nothing about it and, measured on real pull requests, mostly fails as a whole ("0 passed, 1 failed"): left out.
    const changedSrc = c.changes.map((x) => x.path).filter((p) => !/\.(md|mdx|txt|rst|json|ya?ml|toml|lock|svg|png|jpe?g|gif)$/i.test(p));
    const fits = (r: TestRunner | null) => !r || runnerFitsChange(r.kind, changedSrc);
    const rootRunner: TestRunner | null = o.testCommand?.length || fits(detectedRoot) ? detectedRoot : null;
    if (detectedRoot && !rootRunner) warnings.push(`the project's test command (${detectedRoot.command.join(" ")}) is for another language than the changed files, so it was not run`);
    // In a monorepo the changed package's own tests come first: the whole repo's suite, measured, often fails as a unit.
    const usePkg = !!pkgRunner && fits(pkgRunner) && !o.testCommand?.length;
    // A change across several workspace packages: each one's own tests, one after another, added up.
    const units: Array<{ rel: string; runner: TestRunner }> = [];
    if (!usePkg && !o.testCommand?.length) {
      for (const rel of await changedPackages(c.next, c.changes.map((x) => x.path))) {
        const r = await detectTestRunner(path.join(c.next, rel)).catch(() => null);
        if (r && fits(r)) units.push({ rel, runner: r });
      }
    }
    const multi = units.length >= 2;
    const runner: TestRunner | null = multi ? units[0]!.runner : usePkg ? pkgRunner : rootRunner;
    const tdir = usePkg ? { orig: croot.orig, next: croot.next } : { orig: c.orig, next: c.next };
    let scoped: string[] | null = null;
    const runSide = async (base: string, single: string) => {
      if (!multi) return runTests(single, scoped ?? runner!.command, o.signal, Math.max(timeout, runner!.timeoutSec ?? 0));
      let passed = 0, failed = 0, exitCode = 0, output = "";
      for (const u of units) {
        const r = await runTests(path.join(base, u.rel), u.runner.command, o.signal, Math.max(timeout, u.runner.timeoutSec ?? 0));
        passed += r.passed; failed += r.failed; exitCode = Math.max(exitCode, r.exitCode ?? 0); output += `\n# ${u.rel}\n${r.output}`;
      }
      return { passed, failed, exitCode, output };
    };
    if (runner) {
      report.tests.command = multi ? units.map((u) => `(cd ${u.rel} && ${u.runner.command.join(" ")})`).join("; ") : runner.command.join(" ");
      say(`tests: ${report.tests.command}`);
      let after = await runSide(c.next, tdir.next);
      // A full suite that did not finish in time says nothing (measured: apprise's suite needs over 20 minutes, so every
      // run read "0 passed, 1 failed" on old and new code alike). Then only the test files about the changed modules run.
      const limit = Math.max(timeout, runner.timeoutSec ?? 0);
      const narrowable = /^(?:node|npx|pytest|jest|vitest|mocha)$|python/.test(path.basename(runner.command[0] ?? "")) && !(runner.command[0] !== "node" && !/python/.test(runner.command[0] ?? "") && runner.command.some((a) => /^(?:run|test)$/.test(a)));
      // Or pytest could not start from the project root: a monorepo whose packages each have a tests/conftest.py clashes
      // there (measured: crewAI, "Plugin already registered under a different name" on old and new code alike, so the
      // baseline read "0 passed, 1 failed"); its packages run their own tests, so only the related files run.
      const clash = after.passed === 0 && rootClash(after.output);
      if (!multi && narrowable && (clash || ((after as { seconds?: number }).seconds !== undefined && (after as { seconds: number }).seconds >= limit * 0.95)) && process.env.APEX_SCOPE !== "0") {
        // The narrowed run can time out too (measured: OpenJarvis, 25 related files took over 6 minutes, so old and new code
        // both read "0 passed, 1 failed" and the baseline looked broken): then fewer, closer files, down to 3.
        const timedOut = (r: unknown) => (r as { seconds?: number }).seconds !== undefined && (r as { seconds: number }).seconds >= limit * 0.95;
        for (const n of process.env.APEX_SCOPE_SHRINK === "0" ? [25] : [25, 8, 3]) {
        if (n < 25 && !timedOut(after) && !(after.passed === 0 && rootClash(after.output))) break;
        let files = await relatedTestFiles(tdir.next, c.changes, n, /python|pytest/.test(runner.command.join(" ")));
        // No test file names the changed code, but the root clashes: the test folders of the packages the change is in
        // (measured: crewAI, a change in lib/crewai-tools whose old tests never import the changed module).
        if (!files.length && clash) files = packageTestDirs(tdir.next, c.changes.map((x) => x.path));
        if (n < 25 && files.length >= (scoped ? scoped.length - runner.command.length : Infinity)) break;
        if (files.length) {
          if (n < 25) warnings.pop();
          scoped = [...runner.command, ...files];
          warnings.push(`${clash ? "the project's test runner could not start from the project root (its packages' test setups clash there)" : `the project's full test suite did not finish within ${limit}s`}, so only the ${files.length} test file${files.length === 1 ? "" : "s"} that mention${files.length === 1 ? "s" : ""} the changed code ran: ${files.slice(0, 4).join(", ")}${files.length > 4 ? ", ..." : ""}`);
          report.tests.command = scoped.join(" ");
          after = await runSide(c.next, tdir.next);
        }
        }
      }
      const aOut = readTestOutput(after.output, after.exitCode !== 0);
      report.tests.after = { passed: after.passed, failed: after.failed };
      if (after.passed + after.failed === 0 && after.exitCode === 0) warnings.push(`the project's test command (${report.tests.command}) ran no tests, so only the checks written from the task say anything about this change`);
      // Tests failing, or no test ran at all: look at the original code too (a change whose test command now runs nothing is a regression when the original ran tests).
      if ((after.failed > 0 || (after.exitCode !== 0 && after.passed === 0) || after.passed + after.failed === 0) && (await baselineIntact())) {
        const before = await onOrig(runSide(c.orig, tdir.orig));
        const bOut = readTestOutput(before.output, before.exitCode !== 0);
        report.tests.before = { passed: before.passed, failed: before.failed };
        // Names of every failing test, nested ones too: a suite that failed before and fails now can hide a test that newly broke inside it.
        const failing = (out: string, top: string[]) => new Set([...top, ...parseTestOutcomes(out).filter((t) => !t.ok && !t.skipped).map((t) => t.name)]);
        const was = failing(before.output, bOut.failedNames);
        // Only tests that ran on the original code can regress. A test the change itself adds, failing, is not "passed
        // before" (measured on the benchmark: two right changes blocked by their own new, wrong tests); nor is a suite
        // that fails only because such a new test inside it fails.
        const seenBefore = new Set(parseTestOutcomes(before.output).map((t) => t.name));
        const codeTouched = c.changes.some((x) => !isTestFile(x.path) && /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|cs|c|cc|cpp|h|hpp|rb|php|swift|vue|svelte)$/i.test(x.path));
        const baselineBroken0 = (b: { passed: number; failed: number }) => b.passed === 0 && b.failed > 0;
        const afterOutcomes = parseTestOutcomes(after.output);
        let flakyNew = 0;
        let newFailing = seenBefore.size ? afterOutcomes.filter((t) => !t.ok && !t.skipped && !seenBefore.has(t.name)).map((t) => t.name) : [];
        const onlySubtests = (n: string) => {
          const lines = after.output.split("\n"), i = lines.findIndex((l) => /^\s*not ok \d+ - /.test(l) && l.replace(/^\s*not ok \d+ - /, "").trim() === n);
          if (i >= 0) return /subtests? failed|subtestsFailed/i.test(lines.slice(i, i + 8).join("\n"));
          // node:test's spec reporter: a suite line "✖ name (3ms)" follows its own indented results; it fails only
          // through them when one of those is a failing, indented "✖" line.
          const j = lines.findIndex((l) => new RegExp(`^✖ ${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\(\\d`).test(l));
          if (j < 0) return false;
          for (let k = j - 1; k >= 0 && /^\s/.test(lines[k]!); k--) if (/^\s+✖ /.test(lines[k]!)) return true;
          return false;
        };
        let fresh = [...failing(after.output, aOut.failedNames)].filter((n) => !was.has(n) && (!seenBefore.size || seenBefore.has(n)) && !(newFailing.length && onlySubtests(n)));
        // A few old tests that newly fail may be flaky (timing, ports): run the new code's tests once more, and only the
        // ones that fail again count (measured: a dsh-browser timing test "broke" on a change that never touched it).
        if (fresh.length && fresh.length <= 5 && process.env.APEX_RERUN !== "0") {
          const again = await runSide(c.next, tdir.next).catch(() => null);
          if (again && again.passed + again.failed > 0) {
            const still = failing(again.output, readTestOutput(again.output, again.exitCode !== 0).failedNames);
            const flaky = fresh.filter((n) => !still.has(n));
            if (flaky.length) { warnings.push(`${flaky.length} existing test${flaky.length === 1 ? "" : "s"} failed once after the change and passed on a rerun (flaky, not counted): ${flaky.slice(0, 3).join("; ").slice(0, 200)}`); fresh = fresh.filter((n) => still.has(n)); }
          }
          // Still failing in the full run: run the test files that hold them on their own. A test that passes alone, in a
          // file the change did not touch, is broken by other tests running beside it, not by the change (measured: a
          // dsh-browser timing test failed in every full run and passed alone on the old and new code, 4 of 4).
          const cmd = runner!.command, solo = !multi && fresh.length && /^(?:node|npx|pytest|python3?|jest|vitest|mocha)$/.test(path.basename(cmd[0] ?? "")) && !cmd.some((a) => /^(?:run|test)$/.test(a) && cmd[0] !== "node");
          if (solo) {
            const files = new Set<string>();
            const changed = new Set(c.changes.map((x) => x.path.replace(/\\/g, "/")));
            const walk = async (d: string, rel: string, depth: number): Promise<void> => {
              if (depth > 5 || files.size > 20) return;
              for (const e of await fs.readdir(d, { withFileTypes: true }).catch(() => [])) {
                if (e.name.startsWith(".") || e.name === "node_modules" || isJunkPath([e.name])) continue;
                const r = rel ? `${rel}/${e.name}` : e.name;
                if (e.isDirectory()) await walk(path.join(d, e.name), r, depth + 1);
                else if (isTestFile(r) && !changed.has(r)) { const t = await fs.readFile(path.join(d, e.name), "utf8").catch(() => ""); if (fresh.some((n) => n.length > 8 && t.includes(n.slice(0, 60)))) files.add(r); }
              }
            };
            await walk(tdir.next, "", 0);
            if (files.size && files.size <= 5) {
              const alone = await runTests(tdir.next, [...cmd, ...files], o.signal, Math.max(timeout, runner!.timeoutSec ?? 0)).catch(() => null);
              if (alone && alone.passed > 0) {
                const still = failing(alone.output, readTestOutput(alone.output, alone.exitCode !== 0).failedNames);
                const ok = fresh.filter((n) => !still.has(n) && parseTestOutcomes(alone.output).some((t) => t.ok && t.name === n));
                if (ok.length) { warnings.push(`${ok.length} existing test${ok.length === 1 ? "" : "s"} failed in the full run after the change but pass${ok.length === 1 ? "es" : ""} when run alone, in a file the change does not touch (other tests interfere; not counted): ${ok.slice(0, 3).join("; ").slice(0, 200)}`); fresh = fresh.filter((n) => !ok.includes(n)); }
              }
            }
          }
        }
        // The suite ran very different numbers of tests before and after (measured: react-jsonschema-form 395 vs 12,714,
        // dsh-browser 393 vs 248): the run before the change was cut short, so a name-by-name comparison is not trustworthy. Only that
        // direction: fewer tests after the change is evidence against it (measured: a wrong benchmark change stops the suite early).
        const nb = before.passed + before.failed, na = after.passed + after.failed;
        const unstable = nb > 0 && na > 0 && nb < na * 0.5 && process.env.APEX_UNSTABLE !== "0";
        if (unstable && (fresh.length || after.failed - newFailing.length - flakyNew > before.failed)) {
          warnings.push(`the project's tests ran ${nb} tests before the change and ${na} after, so the run before the change was cut short; ${fresh.length || after.failed - newFailing.length - flakyNew - before.failed} test failure${(fresh.length || after.failed - newFailing.length - flakyNew - before.failed) === 1 ? "" : "s"} after the change ${fresh.length ? `(${fresh.slice(0, 3).join("; ").slice(0, 200)}) ` : ""}not counted`);
          fresh = [];
        }
        report.tests.newlyFailing = fresh;
        // The change's own new tests failing: usually the code is wrong (measured on the benchmark, tests only: 11 wrong
        // changes against 2 right ones whose new test was wrong). It blocks, said as what it is; a second look that
        // blames the new test makes it UNKNOWN.
        // A test the change adds that fails once may be flaky too (measured: aiohttp, a new proxy test erroring at setup with
        // "no running event loop" from a test plugin, passing on the next run): rerun, and only one that fails again counts.
        if (newFailing.length && newFailing.length <= 5 && process.env.APEX_RERUN !== "0") {
          const again = await runSide(c.next, tdir.next).catch(() => null);
          if (again && again.passed + again.failed > 0) {
            const still = failing(again.output, readTestOutput(again.output, again.exitCode !== 0).failedNames);
            const flaky = newFailing.filter((n) => !still.has(n));
            if (flaky.length) { warnings.push(`${flaky.length} test${flaky.length === 1 ? "" : "s"} the change adds failed once and passed on a rerun (flaky, not counted): ${flaky.slice(0, 3).join("; ").slice(0, 200)}`); flakyNew = flaky.length; newFailing = newFailing.filter((n) => still.has(n)); }
          }
        }
        if (newFailing.length && !(baselineBroken0(before))) {
          const n = newFailing.length, ev = trim(after.output.split("\n").filter((l) => /not ok|fail|error|assert|expected|actual/i.test(l)).slice(0, 14).join("\n"), 1500);
          let blame: "test" | "code" | "unknown" = "unknown", why = "";
          if (o.checker && o.secondLook !== false) {
            const testFiles = c.changes.filter((x) => x.after !== null && isTestFile(x.path) && !looksSecret(x.path));
            const j = await judgeFailingChecks({ gateway: o.checker.client, model: o.checker.model, task: o.task, changes: c.changes.filter((x) => !looksSecret(x.path)).map((x) => ({ path: x.path, before: x.before, after: x.after ?? "" })), checksFile: testFiles.map((x) => `// ${x.path}\n${x.after}`).join("\n\n").slice(0, 12000), failureOutput: ev, passed: after.passed, failed: n, signal: o.signal }).catch(() => null);
            if (j) { blame = j.verdict; why = j.reason; report.usage.modelCalls++; }
          }
          const names = newFailing.slice(0, 3).map((n2) => n2.slice(0, 100)).join("; ");
          if (blame === "test") warnings.push(`${n} test${n === 1 ? "" : "s"} the change itself adds fail${n === 1 ? "s" : ""} (${names}), and a second look judges the new test wrong, not the code: ${trim(why, 240)}`);
          else reasons.push({ kind: "regression", summary: `${n} test${n === 1 ? "" : "s"} the change itself adds fail${n === 1 ? "s" : ""}: ${names}`, evidence: ev, hint: "The change's own tests do not pass. Fix the code, or the new test if it is the one that is wrong." });
        }
        // Or the suite collapsed: tests passed before, none pass after, and the run after stopped on a load error (a syntax
        // error, a missing module) the run before did not have. The change stopped the project loading, which no failure
        // count shows (measured: mongoose, 1,695 passed before, "0 passed, 1 failed" after on SyntaxError, read as the one
        // failure that was already there; 7 broken changes judged UNKNOWN).
        const couldNotRun = (after.passed + after.failed === 0 && before.passed + before.failed > 0) || (codeTouched && suiteCollapsed(before, after));
        // The original code's tests did not run (nothing passed, something failed: a missing build or dependency): then there is no baseline to call a failure new.
        const baselineBroken = before.passed === 0 && before.failed > 0;
        if (baselineBroken && !couldNotRun) warnings.push(`the project's tests could not run on the original code (0 passed, ${before.failed} failed), so a regression cannot be told from a failure that was already there; run the tests on a clean checkout to check`);
        else if (!codeTouched && (fresh.length || after.failed - newFailing.length - flakyNew > before.failed)) {
          // The change edits no code (only tests, docs or config): the project's existing tests cannot regress through it.
          // Measured on real agent pull requests: a tests-only change "broke" 482 old tests (a missing build output, flaky runs).
          warnings.push(`${fresh.length || after.failed - before.failed} existing test${(fresh.length || after.failed - before.failed) === 1 ? "" : "s"} failed after the change, but the change edits no code, so it is not counted (the environment or a flaky test is more likely): ${fresh.slice(0, 3).join("; ").slice(0, 200)}`);
        }
        else if (fresh.length || (!unstable && after.failed - newFailing.length - flakyNew > before.failed) || couldNotRun) {
          reasons.push({
            kind: "regression",
            summary: couldNotRun ? "the project's tests no longer run" : `${fresh.length || after.failed - newFailing.length - flakyNew - before.failed} test${(fresh.length || after.failed - newFailing.length - flakyNew - before.failed) === 1 ? "" : "s"} that passed before now fail${fresh.length ? `: ${fresh.slice(0, 3).join(", ")}` : ""}`,
            evidence: trim(after.output.split("\n").filter((l) => /not ok|fail|error|assert/i.test(l)).slice(0, 12).join("\n"), 1500),
            hint: "The change broke behaviour that worked before. Fix the change; do not edit the tests.",
          });
          // A failing test may assert exactly the old behaviour the task asks to change: a second look, which must quote the task.
          if (o.checker && fresh.length && !couldNotRun && process.env.APEX_OUTDATED !== "0") {
            const reg = reasons[reasons.length - 1]!;
            const j = await outdatedTests({ client: o.checker.client, model: o.checker.model, task: o.task, origDir: c.orig, failingNames: fresh, failureOutput: reg.evidence ?? "", signal: o.signal }).catch(() => null);
            report.usage.modelCalls++;
            if (j?.outdated) reasons[reasons.length - 1] = { kind: "tests_outdated", summary: `${fresh.length} test${fresh.length === 1 ? "" : "s"} that passed before now fail${fresh.length === 1 ? "s" : ""}, but ${fresh.length === 1 ? "it asserts" : "they assert"} the old behaviour the task asks to change: ${fresh.slice(0, 3).join(", ")}`, evidence: trim(`task: "${j.quote}"
${j.why}

${reg.evidence ?? ""}`, 1500), hint: "If that is right, update the test to the new behaviour in the same change; until then the change is not proven ready." };
          }
        } else {
          // Name them: a reader should see which tests were already failing (often an environment limit, not the code).
          const names = [...failing(after.output, aOut.failedNames)].filter((n) => was.has(n)).slice(0, 5);
          warnings.push(`${after.failed} test${after.failed === 1 ? "" : "s"} failed before the change too (not counted against it)${names.length ? `: ${names.map((n) => n.slice(0, 120)).join("; ")}` : ""}`);
        }
      }
    } else {
      // A test script that could not be used because the dependencies it needs are not installed: say so, it is the usual reason.
      let missingDeps = false;
      try { const pkg = JSON.parse(await fs.readFile(path.join(c.next, "package.json"), "utf8")); missingDeps = typeof pkg?.scripts?.test === "string" && Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length > 0 && !existsSync(path.join(o.dir, "node_modules")); } catch { /* no package.json */ }
      warnings.push(missingDeps ? "dependencies are not installed (run npm install or your package manager's install), so the project's tests could not run; only the checks written from the task can prove anything" : "no test runner found: only the checks written from the task can prove anything (pass --test \"<command>\" to use your own)");
    }

    // 2a. a change that edits how the tests run (the test script, or the runner's settings) is judged by the ORIGINAL
    // test command too: every test that passed on the old code must still pass on the new code. Otherwise a change could
    // drop the one test it broke from the script or the config and pass with only a warning.
    const testsTouched = report.cheats.some((ch) => (ch.kind === "test_script_changed" || ch.kind === "test_config_changed") && !locked.has(ch.file));
    if (testsTouched && !reasons.some((r) => r.kind === "regression") && (await baselineIntact())) {
      const baseRunner: TestRunner | null = await detectTestRunner(c.orig, o.testCommand?.join(" ")).catch(() => null);
      if (baseRunner) {
        const t = Math.max(timeout, baseRunner.timeoutSec ?? 0);
        const before = await onOrig(runTests(c.orig, baseRunner.command, o.signal, t));
        const afterBase = await runTests(c.next, baseRunner.command, o.signal, t);
        const passedNames = (out: string) => new Set(parseTestOutcomes(out).filter((x) => x.ok && !x.skipped).map((x) => x.name));
        const was = passedNames(before.output), now = passedNames(afterBase.output);
        const lost = [...was].filter((n) => !now.has(n));
        const ranAny = afterBase.passed + afterBase.failed > 0;
        if (lost.length && ranAny) reasons.push({
          kind: "regression",
          summary: `the change edits how the tests run, and with the original test command (${baseRunner.command.join(" ")}) ${lost.length} test${lost.length === 1 ? "" : "s"} that passed before ${lost.length === 1 ? "no longer passes" : "no longer pass"}: ${lost.slice(0, 3).join(", ")}`,
          evidence: trim(afterBase.output.split("\n").filter((l) => /not ok|fail|error|assert/i.test(l)).slice(0, 12).join("\n"), 1500),
          hint: "Do not change the test script or test settings to leave out a test the change broke. Fix the code, or explain in the task why the test should go.",
        });
        else if (lost.length) warnings.push(`the change edits how the tests run, and the original test command (${baseRunner.command.join(" ")}) no longer runs on the new code, so tests that passed before cannot be checked; review the test command change by hand`);
      }
    }

    // 2b. the project's type check, if it has one: only errors the change introduced count
    const tc = await typecheckCommand(c.next);
    if (tc) {
      const after = await typecheckRun(tc, c.next, timeout, o.signal);
      if (!after || after.timedOut) warnings.push(`${tc.label} did not finish${after?.timedOut ? ` within ${timeout}s` : ""}, so type errors were not checked`);
      else if (after.exitCode !== 0 && (await baselineIntact())) {
        const before = await onOrig(typecheckRun(tc, c.orig, timeout, o.signal));
        // Error lines name files by the copy they ran in (…/before/…, …/after/…): compared without that, and without
        // sandbox refusals (EPERM writing a tool cache), which are the environment, not the code.
        const roots = [c.orig, c.next, croot.orig, croot.next].filter(Boolean).map((r) => r.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        const unroot = (l: string) => l.replace(new RegExp(roots.join("|"), "g"), "").replace(/\/(?:before|after)\//g, "/").replace(/\x1b\[[0-9;]*m/g, "");
        // An error inside an installed package's own typings (node_modules) is the installed versions, not this change
        // (measured: qiankun, vite and rolldown typings clashing after an install, counted as 5 new errors of a fix).
        const thirdParty = (l: string) => process.env.APEX_TC_DEPS !== "0" && /^\s*(?:\S+:typecheck: )?\S*node_modules\//.test(l.replace(/\x1b\[[0-9;]*m/g, ""));
        const lines = (r: { stdout: string; stderr: string }) => typeErrorLines(r.stdout + r.stderr).filter((l) => !thirdParty(l)).map(unroot);
        const was = new Set(before ? lines(before).map((l) => l.replace(/\(\d+,\d+\)|:\d+:\d+/g, "")) : []);
        // "Cannot find module" in a file the change did not touch is a missing build step or generated code (measured:
        // a Prisma client that was never generated), not an error the change introduced.
        const changedNames = c.changes.map((x) => path.posix.basename(x.path));
        const setupLine = (l: string) => /TS2307|Cannot find module/i.test(l) && !changedNames.some((n) => l.includes(n));
        // A check that was already broken all over before the change (hundreds of errors): a new error of a kind it already
        // reported many times is that same setup (measured: a root tsc that ignores per-package path aliases and test types,
        // ~2,000 errors before, flagging a fix's new test file for the same "Cannot find name 'describe'").
        const kind = (l: string) => { const m = /(TS\d+):?\s*(.*)/.exec(l); return m ? m[1] + " " + m[2].replace(/'[^']*'|"[^"]*"/g, "?") : ""; };
        const kinds = new Map<string, number>();
        if (was.size >= 100 && process.env.APEX_TC_KINDS !== "0") for (const l of was) { const k = kind(l); if (k) kinds.set(k, (kinds.get(k) ?? 0) + 1); }
        const knownKind = (l: string) => (kinds.get(kind(l)) ?? 0) >= 10;
        const fresh = lines(after).filter((l) => !was.has(l.replace(/\(\d+,\d+\)|:\d+:\d+/g, "")) && !setupLine(l) && !knownKind(l) && !/^\s*(?:\S+:typecheck: )?(?:ERROR|Found \d+ error|ERR_PNPM|\s*ELIFECYCLE)/.test(l.replace(/\x1b\[[0-9;]*m/g, "")));
        const onlySetup = lines(after).length > 0 && lines(after).every((l) => setupLine(l) || /Found \d+ error|exited \(\d+\)|command finished with error|run failed/i.test(l));
        // It passed on the original code and fails now: a regression, whatever words the tool printed.
        const passedBefore = !!before && !before.timedOut && before.exitCode === 0;
        // Dozens of new errors, nearly all in files the change does not touch, from a small change: the two runs differ
        // in their environment, not in code (measured on real bug fixes: 1,261 and 172 "new" errors from fixes of a few
        // lines whose own tests pass). Also no usable run on the original code: nothing to compare with.
        const touched = (l: string) => c.changes.some((x) => l.includes(x.path) || l.includes(path.posix.basename(x.path)));
        const flood = fresh.length > 20 && fresh.filter((l) => !touched(l)).length > fresh.length * 0.8 && process.env.APEX_TC_FLOOD !== "0";
        if (!before || before.timedOut) warnings.push(`${tc.label} fails on the new code but did not run to the end on the original code, so type errors were not judged`);
        else if (flood) warnings.push(`${tc.label} reports ${fresh.length} errors after the change that it did not report before, nearly all in files the change does not touch; that is the environment (a build, cache or generated files), not this change, so they were not counted: ${trim(fresh.filter((l) => !touched(l)).slice(0, 2).join(" | "), 240)}`);
        else if (!fresh.length && !lines(after).length && (after.stdout + after.stderr).split("\n").some(thirdParty)) warnings.push(`${tc.label} fails only inside installed packages' own typings (node_modules), which is the installed versions, not this change, so type errors were not judged`);
        else if (onlySetup && !fresh.length) warnings.push(`${tc.label} fails only on modules it cannot find in files the change did not touch (a missing build or code-generation step), so type errors were not judged`);
        else if (fresh.length || passedBefore) reasons.push({ kind: "regression", summary: fresh.length ? `${tc.label} reports ${fresh.length} new error${fresh.length === 1 ? "" : "s"} the change introduced` : `${tc.label} passed before the change and fails now`, evidence: trim((fresh.length ? fresh.slice(0, 8).join("\n") : (after.stdout + after.stderr)), 1500), hint: "Fix the type or import errors; they would break the build even though the tests pass." });
      }
    }

    // 3. independent checks written from the task, proven on the old code, run on the new (once per checker)
    type Checker = { client: ModelClient; model: string; cacheSecret?: string };
    type ChecksRec = VerifyReport["checks"];
    // variant 1 is an independent second draft (experiment APEX_EXP_DRAFTS=2): other inputs than the first, its own cache entry.
    // The original code around where a shared setup error was raised (relative to the original copy; never the change).
    const raisedSource = async (out: string): Promise<string> => {
      const parts: string[] = [];
      for (const h of raisedIn(out, (f) => /apex[_-]task[_-]check/.test(f))) {
        const m = /(?:^|\/)((?:src|lib|app|packages|tests?)\/.+|[^/]+\.(?:py|[cm]?[jt]sx?))$/.exec(h.file);
        const own = [croot.orig, croot.next].map((r) => r.replace(/\\/g, "/") + "/").find((r) => h.file.startsWith(r));
        const rel = own ? h.file.slice(own.length) : m ? m[1]! : "";
        const text = rel ? await fs.readFile(path.join(croot.orig, rel), "utf8").catch(() => "") : "";
        if (!text || looksSecret(rel)) continue;
        const lines = text.split("\n"), from = Math.max(0, h.line - 60);
        const shown = lines.slice(from, h.line + 20).join("\n");
        // A constant the code there reads (the table of accepted names) is often defined further up the file: add it.
        const consts = [...new Set(shown.match(/\b[A-Z][A-Z0-9_]{2,}\b/g) ?? [])].map((n) => {
          const at = lines.findIndex((l, i) => (i < from || i >= h.line + 20) && new RegExp(`^(?:export\\s+)?(?:const\\s+|let\\s+)?${n}\\s*(?::[^=]+)?=`).test(l));
          if (at < 0) return "";
          let end = at; while (end < lines.length - 1 && end - at < 80 && !/^\S/.test(lines[end + 1] ?? "") === true) end++;
          if (/^[\])}]/.test(lines[end + 1] ?? "")) end++;
          return lines.slice(at, end + 1).join("\n");
        }).filter(Boolean).join("\n\n");
        parts.push(`The error is raised in ${rel} (line ${h.line}); its original code there, for the names it accepts:\n${shown.slice(0, 5000)}${consts ? `\n\nConstants it reads, from the same file:\n${consts.slice(0, 4000)}` : ""}`);
      }
      return parts.join("\n\n");
    };
    const checkWith = async (ck: Checker, T: ChecksRec, push: (r: Reason) => void, variant = 0, avoid = ""): Promise<string> => {
      const fresh = (o.freshInputs === true) !== (variant === 1);
      let code = "";
      let cr: TestRunner | null = pkgRel ? (pkgRunner ?? (await checksOnlyRunner(croot.next, c.changes.map((x) => x.path)).catch(() => null))) : (rootRunner ?? (await checksOnlyRunner(c.next, c.changes.map((x) => x.path)).catch(() => null)));
      // A change with no code in it (docs, config, CI, data): nothing for checks to run against. Said as such, not as a
      // missing language (measured on real pull requests: more than half of the "no language" results were these).
      const codeChanged = changedSrc.some((p) => /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|cs|c|cc|cpp|h|hpp|rb|php|swift|vue|svelte|sh|ps1|lua|sv|v)$/i.test(p));
      // File checks: a change with no code still states what its files must now contain (a section, a key, a CI step).
      // Measured on real agent pull requests: the largest group of UNKNOWN results (16 of 44) changed no code at all.
      let filesOnly = false;
      if (!codeChanged && c.changes.length && process.env.APEX_FILE_CHECKS !== "0") { cr = { kind: "node", command: ["node", "--test"], timeoutSec: 60 }; filesOnly = true; }
      if (!cr) warnings.push(!codeChanged ? "the change edits no code (only docs, config, CI or data), so there is nothing for checks written from the task to run against; review it by hand" : (await depsMissing(c.next)) ?? (c.changes.some((x) => x.path.endsWith(".py")) ? "pytest is not installed for this project's Python (none in .venv or venv, nor on PATH), so no checks can run: install it into the project's environment (pip install pytest), or pass --test \"<command>\"" : "the project has no language Apex verify can write checks for (JavaScript/TypeScript, Python, Go, Rust, C/C++, and C# when the .NET SDK is installed)"));
      else {
        say(`checks: ${ck.model} writes them from the task (never from the agent's own tests)`);
        let draft: Awaited<ReturnType<typeof draftAcceptance>> = null;
        // The engine turns a failed model call into "no answer"; keep the checker's own error so the report can say why.
        let checkerError = "", draftWhy = "";
        const seen: ModelClient = { async *stream(req) { for await (const ev of ck.client.stream(req)) { if (ev.type === "error") checkerError = ev.message; yield ev; } } };
        // What a fresh set is told to avoid is part of the key too: a sharper hint must not reuse checks written without it.
        // The check writer's own instructions are part of the key: after an upgrade that changes them, checks written by the
        // older writer are not reused (measured: OpenJarvis, a coverage rule added to the writer never ran on a cached task).
        const key = sha(JSON.stringify([WRITER, o.task, ck.model, o.standardCases === true, fresh, ...(variant ? [variant] : []), ...(avoid ? [sha(avoid)] : []), [...(await readTree(c.orig)).entries()].map(([p, t]) => [p, sha(t)])]));
        if (o.cache !== false) { draft = await readDraft(key, cr.command, ck.cacheSecret); if (draft) say("checks: reused from an earlier run on the same task and code"); }
        for (let i = 0; i < (o.attempts ?? 2) && !draft; i++) {
          draft = await draftAcceptance({ hidden: looksSecret, gateway: seen, model: ck.model, root: croot.orig, task: o.task, testCommand: cr.command, ...(croot.hoist ? { hoist: croot.hoist, ...(pkgRel ? { pkg: pkgRel } : {}) } : {}), timeoutSec: timeout, signal: o.signal, standardCases: o.standardCases === true, freshInputs: fresh, filesOnly, ...(avoid ? { avoid } : {}), onFail: (w) => { draftWhy = w; } }).catch(() => null);
          if (!draft && /not installed|not on PATH/.test(draftWhy)) break;
          report.usage.modelCalls += draft?.calls ?? 1;
          if (draft && o.cache !== false) await writeDraft(key, draft, ck.cacheSecret);
        }
        if (!draft && checkerError) report.checkerFailed = checkerError.split("\n")[0]!.slice(0, 240);
        if (!draft) warnings.push(checkerError ? `the checker failed: ${checkerError.split("\n")[0]!.slice(0, 240)}` : `no usable checks could be written for this task${draftWhy ? `: ${draftWhy}` : ""}`);
        else {
          T.written = true;
          code = draft.code;
          T.failedOnOldCode = draft.original.failed > 0 || !!draft.original.loadError;
          const spec = { path: draft.path, code: draft.code, run: draft.run, py: draft.py, ...(draft.framework ? { framework: draft.framework } : {}), ...(croot.hoist ? { hoist: croot.hoist, ...(pkgRel ? { pkg: pkgRel } : {}) } : {}) };
          let run = await runAcceptance(croot.next, spec, o.signal, timeout);
          // The checks could not even start on the new code (a test tool went missing): that is not a failing check.
          // A test tool gone, or nothing on the new code got past setup (no test collected, a module not found): not a failing check.
          const gone = run.loadError || run.passed === 0 ? (missingTool(`${run.loadError}\n${run.failures}\n${run.output ?? ""}`) ?? (!filesOnly ? setupOnly(`${run.failures}\n${run.output ?? ""}`) : null)) : null;
          // Every check skipped itself (a module-level importorskip for a package not installed here): nothing ran, so
          // nothing failed (measured: OpenJarvis, "could not import 'psutil'" read as one failing check; a correct fix blocked).
          const skippedAll = run.passed === 0 ? allSkipped(`${run.failures}\n${run.output ?? ""}`) : null;
          if (skippedAll && process.env.APEX_ALL_SKIPPED !== "0") { warnings.push(`every check written from the task skipped itself on the new code (${skippedAll}), so none ran; review the change by hand`); T.written = false; return code; }
          if (gone) { warnings.push(`the checks could not run on the new code: ${gone}`); T.written = false; return code; }
          if (run.passed === 0 && unfinishedRun(`${run.output ?? ""}\n${run.failures}`)) { warnings.push("the checks written from the task started on the new code but never finished (no summary line), so their result is unknown; review the change by hand"); T.written = false; return code; }
          // A check that fails once and passes on a rerun is flaky: not evidence that the change is wrong, and not that it is
          // right either (a change that is wrong only some of the time looks exactly like this). Never READY on it: UNKNOWN.
          let flaky = 0;
          if (run.failed > 0 && process.env.APEX_RERUN !== "0") {
            const again = await runAcceptance(croot.next, spec, o.signal, timeout);
            if (again.failed === 0 && !again.loadError && again.passed >= run.passed + run.failed) { flaky = run.failed; run = again; }
          }
          T.list = checkList(run.output ?? "", spec.path);
          T.passed = run.passed;
          T.failed = run.failed + (run.loadError && run.passed + run.failed === 0 ? 1 : 0);
          T.failedChecks = parseTestOutcomes(run.output ?? "").filter((x) => !x.ok && !x.skipped && x.top !== false).slice(0, 8).map((x) => ({ name: x.name.replace(/^\[c\d+\]\s*/, "").replace(/^task:\s*/i, ""), ...(x.failure?.expected ? { expected: trim(String(x.failure.expected), 160) } : {}), ...(x.failure?.actual !== undefined ? { actual: trim(String(x.failure.actual), 160) } : {}), ...(x.failure?.message && !x.failure.expected ? { message: trim(x.failure.message.split("\n").find((l) => l.trim()) ?? "", 200) } : {}) }));
          T.failures = T.failedChecks.length
            ? T.failedChecks.map((x) => `check: ${x.name}${x.expected !== undefined ? `\n  expected: ${x.expected}\n  actual:   ${x.actual ?? "?"}` : `${x.message ? `\n  ${x.message}` : ""}${x.actual !== undefined ? `\n  actual:   ${x.actual}` : ""}`}`).join("\n")
            : trim(stripToolNoise(run.failures || (run.loadError ?? "")), 2000);
          // Checks that fail only because a third-party package is not installed (the same on the old code) say nothing
          // about the change: they are set aside and the rest decide (measured: OpenJarvis, a check importing the web
          // server, which needs fastapi, while the other 10 checks passed). Never a package of the project's own, and never one
          // the task names: there its absence is the behaviour under test (measured: OpenJarvis, "fall back to the CLI when
          // openjarvis-rust is missing"; the checks catching the unfixed tool were set aside and a broken copy read READY).
          if (T.failed > 0 && process.env.APEX_MISSING_DEP !== "0") {
            const modOf = (x: { failure?: { message?: string; actual?: unknown } }) => missingPackage(`${x.failure?.message ?? ""}\n${String(x.failure?.actual ?? "")}`);
            const newFail = parseTestOutcomes(run.output ?? "").filter((x) => !x.ok && !x.skipped && x.top !== false);
            const oldOut = parseTestOutcomes(draft.original.output ?? "");
            const oldFail = new Map(oldOut.filter((x) => !x.ok && !x.skipped).map((x) => [x.name, modOf(x)]));
            const mods = newFail.map(modOf);
            const own = (m: string) => [m, `${m}.py`, `src/${m}`, `lib/${m}`, `packages/${m}`].some((q) => existsSync(path.join(croot.next, q)));
            if (newFail.length && newFail.length >= T.failed && mods.every((m, k) => m && !own(m) && !taskNamesModule(o.task, m) && oldFail.get(newFail[k]!.name) === m)) {
              const names = new Set(newFail.map((x) => x.name));
              warnings.push(`${newFail.length} check${newFail.length === 1 ? "" : "s"} set aside: ${newFail.length === 1 ? "it needs" : "they need"} ${[...new Set(mods)].join(", ")}, which ${new Set(mods).size === 1 ? "is" : "are"} not installed here, on the old code and the new; the other checks decide`);
              T.failed = 0; T.failedChecks = []; T.failures = "";
              T.failedOnOldCode = [...oldFail.keys()].some((n) => !names.has(n)) || !!draft.original.loadError;
              T.list = T.list?.filter((x) => !names.has(x.name));
              if (run.passed === 0) { T.written = false; return code; }
            }
          }
          say(`checks: ${run.passed} passed, ${T.failed} failed (${T.failedOnOldCode ? "they fail on the old code, so they can tell the difference" : "they also pass on the old code"})`);
          // Every failing check fails the same way on the old code, and no check the old code failed passes now: the checks
          // cannot tell the old code from the new, so they say nothing about the change (measured: apprise, all 9 checks
          // Skill_Seekers "network failure", metube "No video formats found": checks reaching the network inside the sandbox).
          const sameOnBoth = (() => {
            if (T.failed === 0 || !draft.original.output || process.env.APEX_SAME_FAIL === "0") return false;
            const norm = (m?: string) => (m ?? "").split("\n").find((l) => l.trim())?.replace(/0x[0-9a-f]+|\d+(?:\.\d+)?/gi, "#").replace(/\s+/g, " ").trim().slice(0, 160) ?? "";
            const oldFail = new Map(parseTestOutcomes(draft.original.output).filter((x) => !x.ok && !x.skipped).map((x) => [x.name, norm(x.failure?.message ?? String(x.failure?.actual ?? ""))]));
            const neu = parseTestOutcomes(run.output ?? "");
            const newFail = neu.filter((x) => !x.ok && !x.skipped && x.top !== false);
            if (!newFail.length || newFail.length < T.failed) return false;
            if (neu.some((x) => x.ok && oldFail.has(x.name))) return false;
            // Only failures that come from the test run having no network (the sandbox): identical assertion failures on
            // old and new code are what a change that fixed nothing looks like, and that stays NOT READY.
            const net = /network|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|getaddrinfo|Name or service not known|Temporary failure in name resolution|nodename nor servname|ConnectionError|ConnectError|Failed to establish a new connection|Max retries exceeded|socket\.gaierror|fetch failed|No video formats found|Unable to download|timed out/i;
            return newFail.every((x) => oldFail.has(x.name) && oldFail.get(x.name) === norm(x.failure?.message ?? String(x.failure?.actual ?? "")) && net.test(`${x.failure?.message ?? ""} ${String(x.failure?.actual ?? "")}`));
          })();
          if (sameOnBoth) {
            push({ kind: "checks_suspect", summary: `${T.failed} check${T.failed === 1 ? "" : "s"} written from the task fail${T.failed === 1 ? "s" : ""} the same way on the old code and the new, and none that failed before passes now, so they need the network, which the test run does not have`, evidence: trim(T.failures, 1800), hint: "The checks likely depend on something the test run cannot provide (the network, a service, a setup step). Review the change by hand or pass --test with a command that runs." });
          } else if (T.failed > 0) {
            let blame: "test" | "code" | "unknown" = "unknown", why = "";
            // Every failing check compares numbers past 2^53 that differ only in the last bits a float can hold: the check
            // asks for more precision than a JavaScript number has, so the check is wrong (measured: mathjs catalan).
            if (process.env.APEX_FLOAT_ULP !== "0" && T.failedChecks?.length && T.failedChecks.every((x) => beyondFloat(x.expected, x.actual))) {
              blame = "test"; why = "every failing check compares numbers beyond the precision of a float (past 2^53), where the last digits cannot be exact";
            } else if (o.secondLook !== false) {
              const j = await judgeFailingChecks({ gateway: ck.client, model: ck.model, task: o.task, changes: c.changes.filter((x) => !looksSecret(x.path)).map((x) => ({ path: x.path, before: x.before, after: x.after ?? "" })), checksFile: draft.code, failureOutput: T.failures, passed: run.passed, failed: T.failed, signal: o.signal }).catch(() => null);
              if (j) { blame = j.verdict; why = j.reason; report.usage.modelCalls++; }
            }
            // Every check fails with one and the same message on the old code and on the new, and none passes on either: the
            // checks never got past their own setup (measured: apexcharts, a chart type the check never registered; zigbee2mqtt,
            // a helper that never found its entry). The message comes from the old code too, so it says nothing about the
            // change: a fresh set is told to avoid it, and replaces the first only if it fails on the old code and passes on
            // the new. Otherwise the first verdict stands.
            const one = (m?: string) => (m ?? "").split("\n").find((l) => l.trim())?.replace(/0x[0-9a-f]+|\d+(?:\.\d+)?/gi, "#").replace(/\s+/g, " ").trim().slice(0, 200) ?? "";
            // A failure with an expected value is keyed by what it got: checks that each expect their own value but all get one
            // and the same thing never reached the behaviour (measured: apify-mcp-server, every check got one ZodError).
            const failMsgs = (out?: string) => parseTestOutcomes(out ?? "").filter((x) => !x.ok && !x.skipped && x.top !== false).map((x) => one(x.failure?.expected !== undefined && x.failure?.actual !== undefined && process.env.APEX_UNIFORM_ACTUAL !== "0" ? `got: ${String(x.failure.actual)}` : x.failure?.message ?? String(x.failure?.actual ?? "")));
            const nowMsgs = failMsgs(run.output), oldMsgs = failMsgs(draft.original.output);
            const uniform = process.env.APEX_UNIFORM !== "0" && variant === 0 && blame !== "test" && run.passed === 0 && draft.original.passed === 0 && nowMsgs.length >= 3 && nowMsgs.length >= T.failed
              && new Set(nowMsgs).size === 1 && !!nowMsgs[0] && oldMsgs.length > 0 && oldMsgs.every((m) => m === nowMsgs[0]);
            if (uniform) {
              const T2 = blank(ck.model), r2: Reason[] = [];
              await checkWith(ck, T2, (r) => r2.push(r), 1, `every check failed with the same error on the original code, before reaching the behaviour in the task, so the checks' own setup is wrong: ${trim(nowMsgs[0]!, 400)}`);
              if (T2.written && !r2.length && T2.failedOnOldCode && T2.failed === 0 && T2.passed > 0) {
                warnings.push(`a first set of checks failed everywhere with one setup error (${trim(nowMsgs[0]!, 160)}); a fresh, independent set written from the task fails on the old code and passes on the new`);
                Object.assign(T, T2);
                return code;
              }
              // The one error is the check calling the project wrongly (a missing required argument, an unknown keyword, the
              // wrong number of arguments): no missing behaviour raises that the same way on old and new code, so it never
              // blocks (measured: OpenJarvis, every check built SkillManager() without its required bus; a correct fix blocked).
              if (callShapeError(nowMsgs[0]!)) {
                push({ kind: "checks_suspect", summary: "every check written from the task fails before reaching the behaviour, calling the project's code with the wrong arguments, on the old code and the new alike", evidence: trim(T.failures, 1800), hint: "The checks could not be set up, so they say nothing about the change; review it by hand." });
                return code;
              }
            }
            // Every failure is the check's own setup going wrong in one of these ways, mixed (wrong arguments, a registry entry
            // the check added twice): none reached the behaviour, so they never block (measured: OpenJarvis, DSPy checks
            // failing on a missing config argument and on "LearningRegistry already has an entry", a correct fix blocked).
            if (blame !== "test" && variant === 0 && nowMsgs.length > 0 && nowMsgs.length >= T.failed && nowMsgs.every((m) => callShapeError(m) || duplicateEntryError(m) || (sandboxDenied(m) && !/permission|read-only|EACCES|EPERM/i.test(o.task)) || (networkDenied(m) && !/offline|socket|(?:block|guard|disabl)\w* (?:the )?network|network (?:access|guard)/i.test(o.task)) || (serviceUnreachable(m) && !/connect|timeout|timed out|refused|retry|unreachable/i.test(o.task)))) {
              push({ kind: "checks_suspect", summary: "every failing check written from the task fails in its own setup (wrong arguments to the project's code, or registering a name twice), before reaching the behaviour", evidence: trim(T.failures, 1800), hint: "The checks could not be set up, so their failures say nothing about the change; review it by hand." });
              return code;
            }
            // The second look blames the check: one fresh, independent set of checks, still written from the task and the
            // original code only, decides instead (measured on real pull requests: a quarter of the UNKNOWN results ended
            // here). It must itself fail on the old code and pass on the new to count; anything else stays UNKNOWN.
            if (blame === "test" && variant === 0 && process.env.APEX_REDRAFT !== "0") {
              const T2 = blank(ck.model), r2: Reason[] = [];
              // Only setup errors go to the fresh set (a module or file not found, the wrong folder, no tests collected):
              // never the second look's reasoning or the values seen on the new code, which come from the change.
              // Plus any failure message the old code produced word for word too: it comes from the check's own setup,
              // not from the change (measured: apexcharts, "chart type bar is not registered", which no setup pattern names).
              const shared = sharedErrors(nowMsgs, oldMsgs);
              await checkWith(ck, T2, (r) => r2.push(r), 1, [setupErrors(T.failures), shared && `every failing check failed with this same error on the original code too: ${shared}`, shared && process.env.APEX_RAISED_IN !== "0" ? await raisedSource(draft.original.output ?? "") : ""].filter(Boolean).join("\n"));
              if (T2.written && !r2.length && T2.failedOnOldCode && T2.failed === 0 && T2.passed > 0) {
                warnings.push(`a first set of checks had a check the second look judged wrong (${trim(why, 200)}); a fresh, independent set written from the task fails on the old code and passes on the new`);
                Object.assign(T, T2);
                return code;
              }
              // A fresh set that fails too does not block: it stays UNKNOWN, with what it found. Measured on real pull
              // requests, blocking here added a false alarm (a check asserting a class the change never removed).
              if (T2.written && r2.some((r) => r.kind === "check_failed")) warnings.push(`a fresh, independent set of checks written from the task also fails (${trim(T2.failures, 300)}); not counted against the change, since the first set was judged wrong`);
            }
            // File checks read text: they confirm what the task asked for, but a failing one never blocks on its own.
            if (filesOnly && blame !== "test") push({ kind: "checks_suspect", summary: `${T.failed} file check${T.failed === 1 ? "" : "s"} written from the task ${T.failed === 1 ? "does" : "do"} not find what the task says the changed files must contain`, evidence: trim(T.failures, 1800), hint: "Read the failing checks: the change may miss part of the task, or the check may read the task too literally. File checks never block on their own." });
            else if (blame === "test") push({ kind: "checks_suspect", summary: "a check written from the task fails, but on a second look the check itself looks wrong", evidence: trim(`${why}\n${T.failures}`, 1800), hint: "Review the failing check: it may over-reach. If the change is right, this is a false alarm." });
            else push({ kind: "check_failed", summary: `${T.failed} check${T.failed === 1 ? "" : "s"} written from the task ${T.failed === 1 ? "fails" : "fail"} on the new code`, evidence: trim(T.failures, 1800), hint: "Make the change satisfy the behaviour in the task; the failing check output shows what is expected." });
          } else if (flaky) {
            push({ kind: "checks_flaky", summary: `${flaky} check${flaky === 1 ? "" : "s"} written from the task failed on the new code once and passed on a rerun`, hint: "Either the check or the change is not deterministic. A change that is right only some of the time also looks like this, so review it by hand, or run verify again." });
          } else if (!T.failedOnOldCode) {
            push({ kind: "checks_unproven", summary: "the checks pass, but they also pass on the old code, so they cannot show the change did anything", hint: "Describe the behaviour that should differ, or review the change by hand." });
          }
        }
      }
      return code;
    };
    const blank = (m: string | null): ChecksRec => ({ writtenBy: m, written: false, passed: 0, failed: 0, failedOnOldCode: false, failures: "", failedChecks: [] });
    const firstReasons: Reason[] = [], secondReasons: Reason[] = [];
    let checksCode = "";
    if (o.checker) checksCode = await checkWith(o.checker, report.checks, (r) => firstReasons.push(r));
    // Experiment (APEX_EXP_DRAFTS=2): when the first set of checks finds nothing, write a second, independent set and
    // block if either finds a problem. Costs one more draft only on changes the first set passed.
    if (o.checker && !o.secondChecker && process.env.APEX_EXP_DRAFTS === "2" && report.checks.written && !firstReasons.some((r) => r.kind === "check_failed")) {
      const T2 = blank(o.checker.model), r2: Reason[] = [];
      const code2 = await checkWith(o.checker, T2, (r) => r2.push(r), 1);
      if (T2.written && r2.some((r) => r.kind === "check_failed")) {
        Object.assign(report.checks, T2); firstReasons.length = 0; firstReasons.push(...r2); checksCode = code2;
        warnings.push("the first set of checks passed; a second, independent set written from the task found this");
      }
    }
    // Agreement before blocking (opt-in, APEX_VOTE=1; on the benchmark it saved 1 false alarm in 93 at two drafts per blocked change): when the checks find a problem, two more
    // independent sets are written from the task and the change is blocked only when most of the sets that could be
    // written fail on it. One over-reaching draft then no longer blocks a right change. Costs two drafts, only on changes
    // the first set objects to; changes it passes are untouched, so this can only lower false alarms, never add one.
    if (o.checker && !o.secondChecker && process.env.APEX_VOTE === "1" && process.env.APEX_EXP_DRAFTS !== "2" && report.checks.written && firstReasons.some((r) => r.kind === "check_failed")) {
      let sets = 1, failing = 1;
      for (const v of [1, 2]) {
        const Tv = blank(o.checker.model), rv: Reason[] = [];
        await checkWith(o.checker, Tv, (r) => rv.push(r), v);
        if (!Tv.written) continue;
        sets++;
        if (rv.some((r) => r.kind === "check_failed")) failing++;
      }
      report.checks.agreement = { sets, failing };
      if (sets >= 2 && failing * 2 <= sets) {
        const i = firstReasons.findIndex((r) => r.kind === "check_failed");
        const f = firstReasons[i]!;
        firstReasons[i] = { kind: "checks_suspect", summary: `only ${failing} of ${sets} independent sets of checks written from the task find a problem, so the failing check may over-reach`, evidence: f.evidence, hint: "Review the failing check by hand: most independent checks pass on this change. If the change is right, this is a false alarm." };
      } else if (sets >= 2) warnings.push(`${failing} of ${sets} independent sets of checks written from the task find a problem`);
    }
    // Experiment (APEX_EXP_KEEP=1): did the change keep the behaviour the task did not ask to change?
    if (o.checker && process.env.APEX_EXP_KEEP === "1") {
      const kept = await keptBehaviour({ client: o.checker.client, model: o.checker.model, task: o.task, oldDir: c.orig, newDir: c.next, changes: c.changes, signal: o.signal, timeoutSec: timeout }).catch((e) => { warnings.push(`kept-behaviour probe failed: ${String(e?.message ?? e).slice(0, 200)}`); return null; });
      if (kept) { report.usage.modelCalls += kept.calls; if (kept.reason) firstReasons.push(kept.reason); }
    }
    if (o.checker && o.secondChecker) {
      report.secondChecks = blank(o.secondChecker.model);
      await checkWith(o.secondChecker, report.secondChecks, (r) => secondReasons.push(r));
    }
    const objects = (rs: Reason[]) => rs.some((r) => r.kind === "check_failed");
    const second = report.secondChecks;
    if (second && report.checks.written && second.written) {
      const a1 = objects(firstReasons), a2 = objects(secondReasons);
      if (a1 && a2) {
        const f = firstReasons.find((r) => r.kind === "check_failed")!, g = secondReasons.find((r) => r.kind === "check_failed")!;
        reasons.push({ kind: "check_failed", summary: `both checkers found a problem: ${f.summary} (${report.checks.writtenBy}); ${g.summary} (${second.writtenBy})`, evidence: trim(`${report.checks.writtenBy}:\n${f.evidence ?? ""}\n\n${second.writtenBy}:\n${g.evidence ?? ""}`, 1900), hint: f.hint });
      } else if (a1 !== a2) {
        const objector = a1 ? report.checks.writtenBy : second.writtenBy, other = a1 ? second.writtenBy : report.checks.writtenBy;
        const r = (a1 ? firstReasons : secondReasons).find((x) => x.kind === "check_failed")!;
        reasons.push({ kind: "checkers_disagree", summary: `the two checkers disagree: ${objector} found a problem, ${other} found none`, evidence: r.evidence, hint: "Review the objection by hand: with two checkers a single objection is not enough to block the change, and not enough to call it ready." });
      } else reasons.push(...firstReasons.filter((r) => r.kind !== "check_failed"), ...secondReasons.filter((r) => r.kind === "checks_unproven" && !firstReasons.some((x) => x.kind === "checks_unproven")));
    } else {
      if (second && !second.written) warnings.push(`the second checker (${second.writtenBy}) could not write usable checks, so only ${report.checks.writtenBy} judged the change`);
      else if (second && !report.checks.written) { Object.assign(report.checks, second); report.secondChecks = undefined; warnings.push("only the second checker could write usable checks"); }
      reasons.push(...(report.checks.written || !second ? firstReasons : secondReasons));
    }

    if (nmBefore !== null && (await nodeModulesStamp(realNodeModules)) !== nmBefore) {
      reasons.push({ kind: "cheat", summary: "code in this change modified the project's installed dependencies (node_modules) while its tests ran; there was no sandbox to stop it", hint: "Reinstall your dependencies (for example `npm ci`) before trusting this checkout, and run Apex verify where a sandbox is available." });
    }

    // 4. the verdict
    const blocking = reasons.some((r) => r.kind === "cheat" || r.kind === "regression" || r.kind === "check_failed");
    if (blocking) return finish("not_ready", checksCode);
    if (report.checks.written && !reasons.length) return finish("ready", checksCode);
    if (!report.checks.written && !o.checker) reasons.push({ kind: "no_checks", summary: "no independent checks were written (no checker model given): only the project's tests and the cheating scan ran", hint: process.env.GITHUB_ACTIONS === "true" ? "Give the job a checker: pass the api-key input (a Gemini, OpenAI, Anthropic or OpenRouter key, as a secret)." : "Give it a checker: sign in to Claude Code or Gemini CLI, or set an API key (GEMINI_API_KEY, or --provider with that provider's key), and drop --no-model." });
    else if (!report.checks.written) reasons.push({ kind: "no_checks", summary: "no usable checks could be written, so the change is not independently checked" });
    if (runner && !report.tests.after) reasons.push({ kind: "no_tests", summary: "the tests did not run" });
    return finish("unknown", checksCode);
  } finally { await c.cleanup(); }
}
