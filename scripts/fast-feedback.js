// Advisory developer preflight only. Required CI uses npm run check without cache.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const TARGETS = [
  "src",
  "scripts",
  "tests",
  "plugin",
  "package.json",
  ".github",
  "README.md",
  "SECURITY.md",
  "docs/*.md",
  "product/codebridge-product.json",
];

export function localFeedbackPlan({
  lock,
  manifest,
  ignore,
  nodeVersion,
  platform,
  arch,
  cold = false,
  ci = false,
}) {
  const key = createHash("sha256")
    .update(
      JSON.stringify(["kmj-local-preflight-v1", nodeVersion, platform, arch]),
    )
    .update(createHash("sha256").update(lock).digest("hex"))
    .update(createHash("sha256").update(manifest).digest("hex"))
    .update(createHash("sha256").update(ignore).digest("hex"))
    .digest("hex");
  const cached = !cold && !ci;
  return {
    cached,
    cacheKey: key,
    args: [
      "--check",
      ...(cached
        ? [
            "--cache",
            "--cache-strategy",
            "content",
            "--cache-location",
            path.join(
              "node_modules",
              ".cache",
              "kmj-local-preflight",
              key + ".json",
            ),
          ]
        : []),
      ...TARGETS,
    ],
  };
}

function run() {
  const options = process.argv.slice(2);
  if (options.some((arg) => arg !== "--cold") || options.length > 1)
    throw Error("INVALID_LOCAL_FEEDBACK_ARGUMENTS");
  const plan = localFeedbackPlan({
    lock: fs.readFileSync("package-lock.json"),
    manifest: fs.readFileSync("package.json"),
    ignore: fs.readFileSync(".prettierignore"),
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    cold: options.includes("--cold"),
    ci: Boolean(process.env.CI || process.env.GITHUB_ACTIONS),
  });
  const cli = path.join("node_modules", "prettier", "bin", "prettier.cjs");
  execFileSync(process.execPath, [cli, ...plan.args], { stdio: "inherit" });
  // Syntax, version and manifest checks always execute, even on a warm hit.
  execFileSync(process.execPath, ["scripts/check.js"], { stdio: "inherit" });
  console.log("KMJ_LOCAL_FEEDBACK=ADVISORY_ONLY");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  run();
}
