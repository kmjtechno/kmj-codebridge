// Optional local optimization. Every test executes; no PASS receipts are cached.
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const CACHE_VARIABLES = new Set([
  "NODE_COMPILE_CACHE",
  "NODE_COMPILE_CACHE_PORTABLE",
  "NODE_COMPILE_CACHE_READONLY",
  "NODE_DISABLE_COMPILE_CACHE",
]);

export function localTestPlan({ root, env, cold = false }) {
  const upper = Object.fromEntries(
    Object.entries(env).map(([key, value]) => [key.toUpperCase(), value]),
  );
  const cached = !(
    cold ||
    upper.CI ||
    upper.GITHUB_ACTIONS ||
    upper.NODE_V8_COVERAGE ||
    upper.NODE_OPTIONS ||
    upper.NODE_DISABLE_COMPILE_CACHE
  );
  // Never inherit another project's or portable shared cache configuration.
  const childEnv = Object.fromEntries(
    Object.entries(env).filter(
      ([key]) => !CACHE_VARIABLES.has(key.toUpperCase()),
    ),
  );
  if (cached) {
    childEnv.NODE_COMPILE_CACHE = path.resolve(
      root,
      "node_modules",
      ".cache",
      "kmj-node-compile",
    );
  } else {
    childEnv.NODE_DISABLE_COMPILE_CACHE = "1";
  }
  return {
    cached,
    env: childEnv,
    args: ["--test", "--test-concurrency=2", "tests/*.test.js"],
  };
}

function run() {
  const options = process.argv.slice(2);
  if (options.length > 1 || options.some((arg) => arg !== "--cold"))
    throw Error("INVALID_LOCAL_TEST_ARGUMENTS");
  const plan = localTestPlan({
    root: process.cwd(),
    env: process.env,
    cold: options.includes("--cold"),
  });
  console.log(
    "KMJ_LOCAL_TEST_COMPILE_CACHE=" + (plan.cached ? "REQUESTED" : "OFF"),
  );
  const result = spawnSync(process.execPath, plan.args, {
    env: plan.env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  run();
}
