// Independent local Git ancestry for the nonroot Elite V3 release signer.
// No fetch, checkout, hooks, arbitrary path/argv, network or mutation.
import fs from "node:fs";
import { execFileSync } from "node:child_process";

const SHA = /^[a-f0-9]{40}$/;
export const V3_FIXED_GIT_DIR = "/var/lib/kmj-codebridge-v3-source";
// Fixed resource ceiling, not a caller-selectable policy override.
export const V3_MAX_ANCESTRY_COMMITS = 512;
const GIT = "/usr/bin/git";
const ENV = Object.freeze({
  PATH: "/usr/bin:/bin",
  LANG: "C",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_OPTIONAL_LOCKS: "0",
  GIT_TERMINAL_PROMPT: "0",
  GIT_NO_REPLACE_OBJECTS: "1",
});
const denied = () => {
  throw Error("V3_LOCAL_GIT_ANCESTRY_UNVERIFIED");
};

export function attestEliteLocalGitAncestry({
  expectedSha,
  previousRevision,
  expectedCommitShas,
  run = execFileSync,
  lstat = fs.lstatSync,
  realpath = fs.realpathSync,
  platform = process.platform,
  uid = process.getuid?.(),
} = {}) {
  if (
    platform !== "linux" ||
    !Number.isSafeInteger(uid) ||
    uid <= 0 ||
    !SHA.test(expectedSha ?? "") ||
    !SHA.test(previousRevision ?? "") ||
    expectedSha === previousRevision ||
    !Array.isArray(expectedCommitShas) ||
    expectedCommitShas.length === 0 ||
    expectedCommitShas.length > V3_MAX_ANCESTRY_COMMITS ||
    expectedCommitShas.some(
      (sha) =>
        typeof sha !== "string" || !SHA.test(sha) || sha === previousRevision,
    ) ||
    new Set(expectedCommitShas).size !== expectedCommitShas.length ||
    !expectedCommitShas.includes(expectedSha)
  )
    denied();
  try {
    for (const [dir, owner, privateOnly] of [
      ["/", 0, false],
      ["/var", 0, false],
      ["/var/lib", 0, false],
      [V3_FIXED_GIT_DIR, uid, true],
    ]) {
      const entry = lstat(dir);
      if (
        !entry.isDirectory() ||
        entry.isSymbolicLink() ||
        entry.uid !== owner ||
        (entry.mode & 0o022) !== 0 ||
        (privateOnly && (entry.mode & 0o077) !== 0)
      )
        denied();
    }
    if (realpath(V3_FIXED_GIT_DIR) !== V3_FIXED_GIT_DIR) denied();
    const git = (args, limit = 256) => {
      const output = run(
        GIT,
        [
          "--no-optional-locks",
          "-c",
          "core.fsmonitor=false",
          "-c",
          "core.hooksPath=/dev/null",
          "--git-dir=" + V3_FIXED_GIT_DIR,
          ...args,
        ],
        {
          cwd: "/",
          encoding: "utf8",
          timeout: 4000,
          maxBuffer: Math.max(4096, limit + 1),
          windowsHide: true,
          env: ENV,
          stdio: ["ignore", "pipe", "ignore"],
        },
      );
      if (typeof output !== "string" || output.length > limit) denied();
      return output.trim();
    };
    if (git(["rev-parse", "--is-bare-repository"]) !== "true") denied();
    const head = () =>
      git(["rev-parse", "--verify", "refs/heads/main^{commit}"]);
    if (head() !== expectedSha) denied();
    if (git(["cat-file", "-t", expectedSha]) !== "commit") denied();
    if (git(["cat-file", "-t", previousRevision]) !== "commit") denied();
    if (git(["merge-base", previousRevision, expectedSha]) !== previousRevision)
      denied();
    // A separate zero-exit ancestor probe denies a forged merge-base stdout
    // or a local graph that cannot prove the predecessor relation.
    if (
      git(["merge-base", "--is-ancestor", previousRevision, expectedSha]) !== ""
    )
      denied();
    // Request one more than the fixed limit to detect overflow, without
    // admitting an incomplete or silently truncated local history.
    const maximum = V3_MAX_ANCESTRY_COMMITS + 1;
    const commits = git(
      [
        "rev-list",
        "--max-count=" + maximum,
        previousRevision + ".." + expectedSha,
      ],
      maximum * 41,
    ).split("\n");
    const actual = new Set(commits);
    if (
      commits.length !== expectedCommitShas.length ||
      actual.size !== commits.length ||
      commits.some((sha) => !SHA.test(sha)) ||
      expectedCommitShas.some((sha) => !actual.has(sha))
    )
      denied();
    if (head() !== expectedSha) denied();
    return true;
  } catch {
    // Suppress any Git stderr, local path or private repository contents.
    denied();
  }
}
