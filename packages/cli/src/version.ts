import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The version in package.json next to the running file (dist/main.js, or dist/apex.mjs in the release bundle). */
/** A bundle copied on its own has no package.json beside it: it still runs, and reports "unknown". */
export const VERSION = ((): string => {
  try { return JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8")).version as string; }
  catch { return "unknown"; }
})();
