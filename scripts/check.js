import fs from "node:fs";
import path from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { availableParallelism } from "node:os";
import { promisify } from "node:util";

const files = ["src", "scripts", "tests"].flatMap((dir) =>
  fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".js"))
    .map((name) => path.join(dir, name)),
);
const check = promisify(execFile);
let nextFile = 0;
let syntaxFailure;
let failedIndex = files.length;
// Only parse source, never execute it. Bound child processes so the checker
// leaves capacity for other work, and drain accepted checks before failing.
await Promise.all(
  Array.from({ length: Math.min(4, availableParallelism()) }, async () => {
    while (nextFile < files.length && !syntaxFailure) {
      const fileIndex = nextFile++;
      try {
        await check(process.execPath, ["--check", files[fileIndex]], {
          stdio: "pipe",
        });
      } catch (error) {
        // Preserve the first failure in the original directory/file order,
        // even when a later child happens to finish first.
        if (fileIndex < failedIndex) {
          syntaxFailure = error;
          failedIndex = fileIndex;
        }
      }
    }
  }),
);
if (syntaxFailure) throw syntaxFailure;

const pkg = JSON.parse(fs.readFileSync("package.json"));
const lock = JSON.parse(fs.readFileSync("package-lock.json"));
const plugin = JSON.parse(fs.readFileSync("plugin/plugin.json"));
const claude = JSON.parse(
  fs.readFileSync("claude-plugin/.claude-plugin/plugin.json"),
);
const versions = [
  pkg.version,
  lock.version,
  lock.packages?.[""]?.version,
  plugin.version,
  claude.version,
];
if (versions.some((version) => version !== pkg.version))
  throw Error("Version mismatch");
execFileSync(process.execPath, ["scripts/check-product-manifest.js"], {
  stdio: "pipe",
});
console.log(
  "JavaScript syntax, package/plugin versions and product manifest verified.",
);
