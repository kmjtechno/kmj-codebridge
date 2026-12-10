import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gitChildEnvironment } from "../src/git-child-env.js";
import { planMissionIntegration } from "../src/mission-integration-plan.js";

const SHA = /^[a-f0-9]{40}$/;
const ZERO = "0".repeat(40);
const ID = /^[A-Za-z0-9_-]{1,64}$/;

function need(ok, code) {
  if (!ok) throw Error(code);
}

// Advisory only: derive patch identities from actual commit trees, not from
// caller-supplied blob claims. Never write the index, refs or checkout.
export function inspectMissionGit(root, input) {
  need(
    input &&
      SHA.test(input.base ?? "") &&
      Array.isArray(input.tasks) &&
      input.tasks.length > 0 &&
      input.tasks.length <= 100 &&
      input.tasks.every(
        (task) => ID.test(task?.task ?? "") && SHA.test(task?.head ?? ""),
      ) &&
      new Set(input.tasks.map((task) => task.task)).size === input.tasks.length,
    "MISSION_GIT_INPUT_INVALID",
  );
  const cwd = fs.realpathSync(root);
  const env = Object.fromEntries(
    Object.entries(gitChildEnvironment()).filter(
      ([key]) => !/^GIT_/i.test(key),
    ),
  );
  Object.assign(env, {
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
  });
  const git = (...args) =>
    execFileSync("git", ["--no-optional-locks", ...args], {
      cwd,
      env,
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
      timeout: 20000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  need(
    git("rev-parse", "--show-prefix").trim() === "" &&
      git("config", "--local", "--get", "remote.origin.url").trim() ===
        "https://github.com/kmjtechno/kmj-codebridge.git" &&
      input.repository === "kmjtechno/kmj-codebridge",
    "MISSION_GIT_REPOSITORY_UNVERIFIED",
  );
  need(
    git("cat-file", "-t", input.base).trim() === "commit",
    "MISSION_GIT_BASE_INVALID",
  );
  const patches = [];
  for (const task of input.tasks) {
    need(
      task.head !== input.base &&
        git("cat-file", "-t", task.head).trim() === "commit",
      "MISSION_GIT_HEAD_INVALID",
    );
    git("merge-base", "--is-ancestor", input.base, task.head);
    const raw = git(
      "diff",
      "--raw",
      "--no-abbrev",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      "-z",
      input.base,
      task.head,
      "--",
    );
    const records = raw.split("\0");
    need(
      records.pop() === "" && records.length > 0 && records.length % 2 === 0,
      "MISSION_GIT_DIFF_INVALID",
    );
    for (let index = 0; index < records.length; index += 2) {
      const match =
        /^:(\d{6}) (\d{6}) ([a-f0-9]{40}) ([a-f0-9]{40}) ([AM])$/.exec(
          records[index],
        );
      need(match && patches.length < 100, "MISSION_GIT_CHANGE_UNSUPPORTED");
      const [, oldMode, mode, oldBlob, after, status] = match;
      const file = records[index + 1];
      need(
        !file.split("/").some((part) => part.toLowerCase() === ".git") &&
          ["100644", "100755"].includes(mode) &&
          after !== ZERO &&
          (status === "A"
            ? oldMode === "000000" && oldBlob === ZERO
            : oldMode === mode && oldBlob !== ZERO),
        "MISSION_GIT_CHANGE_UNSUPPORTED",
      );
      patches.push({
        task: task.task,
        head: task.head,
        path: file,
        mode,
        before: oldBlob === ZERO ? null : oldBlob,
        current: oldBlob === ZERO ? null : oldBlob,
        currentMode: oldMode === "000000" ? null : oldMode,
        after,
      });
    }
  }
  const plan = planMissionIntegration({ ...input, patches });
  // Case-fold collisions matter for the Windows development fleet.
  need(
    new Set(plan.files.map((file) => file.path.toLowerCase())).size ===
      plan.files.length,
    "MISSION_GIT_PATH_COLLISION",
  );
  return {
    ...plan,
    source: "LOCAL_COMMIT_TREES",
    separateRiskReviewRequired: true,
    deploymentAuthorized: false,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    need(process.argv.length === 2, "MISSION_GIT_ARGUMENTS_INVALID");
    const raw = Buffer.alloc(65537);
    let length = 0;
    while (length < raw.length) {
      const count = fs.readSync(0, raw, length, raw.length - length);
      if (!count) break;
      length += count;
    }
    need(length > 0 && length <= 65536, "MISSION_GIT_INPUT_INVALID");
    const input = JSON.parse(raw.subarray(0, length).toString("utf8"));
    console.log(JSON.stringify(inspectMissionGit(process.cwd(), input)));
  } catch {
    console.error("MISSION_GIT_INSPECTION_BLOCKED");
    process.exitCode = 2;
  }
}
