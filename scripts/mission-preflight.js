import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gitChildEnvironment } from "../src/git-child-env.js";
import { missionLocalPreflight } from "../src/mission-integration-plan.js";

const SHA = /^[a-f0-9]{40}$/;

// Run only in an already authorized, isolated, clean exact-head checkout.
// No checkout, fetch, installation, repair, push or cached QA verdict.
export function preflightPlan({ base, head, changed, exists }) {
  if (!SHA.test(base ?? "") || !SHA.test(head ?? "") || base === head)
    throw Error("MISSION_PREFLIGHT_IDENTITY_INVALID");
  if (!Array.isArray(changed) || changed.length === 0)
    throw Error("MISSION_PREFLIGHT_EMPTY_DIFF");
  const plan =
    changed.length > 100
      ? { mode: "FULL_LOCAL_REQUIRED", args: ["--test", "tests/*.test.js"] }
      : missionLocalPreflight(changed);
  const full =
    plan.mode === "FULL_LOCAL_REQUIRED" ||
    changed.some((file) => !exists(file));
  return {
    mode: full ? "FULL_LOCAL_REQUIRED" : plan.mode,
    args: [
      "--test",
      "--test-concurrency=2",
      ...(full ? ["tests/*.test.js"] : plan.args.slice(1)),
    ],
    requiredFullCi: true,
    mergeAuthorized: false,
    reusablePassReceipt: false,
  };
}

function main() {
  const [baseFlag, base, headFlag, head, ...extra] = process.argv.slice(2);
  if (
    baseFlag !== "--base" ||
    headFlag !== "--head" ||
    extra.length ||
    !SHA.test(base ?? "") ||
    !SHA.test(head ?? "")
  )
    throw Error("MISSION_PREFLIGHT_ARGUMENTS_INVALID");
  const root = fs.realpathSync(process.cwd());
  const env = gitChildEnvironment();
  const git = (...args) =>
    execFileSync("git", ["--no-optional-locks", ...args], {
      cwd: root,
      env,
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
      timeout: 20000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  const exact = () => {
    if (
      git("rev-parse", "--show-prefix").trim() !== "" ||
      git("rev-parse", "--verify", "HEAD").trim() !== head ||
      git("status", "--porcelain=v1", "--untracked-files=normal").trim() !== ""
    )
      throw Error("MISSION_PREFLIGHT_CHECKOUT_DRIFT");
  };
  exact();
  git("merge-base", "--is-ancestor", base, head);
  const changed = git("diff", "--name-only", "--no-renames", "-z", base, head)
    .split("\0")
    .filter(Boolean);
  const plan = preflightPlan({
    base,
    head,
    changed,
    exists: (file) => {
      try {
        return fs.lstatSync(path.join(root, file)).isFile();
      } catch {
        return false;
      }
    },
  });
  console.log(JSON.stringify({ base, head, mode: plan.mode }));
  execFileSync(process.execPath, ["scripts/fast-feedback.js"], {
    cwd: root,
    env,
    stdio: "inherit",
  });
  exact();
  execFileSync(process.execPath, plan.args, {
    cwd: root,
    env,
    stdio: "inherit",
  });
  exact();
  console.log("MISSION_PREFLIGHT=ADVISORY_PASS_FULL_CI_REQUIRED");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main();
}
