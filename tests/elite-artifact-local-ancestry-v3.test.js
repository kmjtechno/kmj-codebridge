import test from "node:test";
import assert from "node:assert/strict";
import {
  attestEliteLocalGitAncestry,
  V3_FIXED_GIT_DIR,
} from "../scripts/production/elite-artifact-local-ancestry-v3.mjs";

const sha = "a".repeat(40);
const previous = "b".repeat(40);
const commitShas = [sha, "d".repeat(40), "e".repeat(40)];

function fixture(overrides = {}) {
  const calls = [];
  const responses = {
    "rev-parse --is-bare-repository": "true\n",
    "rev-parse --verify refs/heads/main^{commit}": sha + "\n",
    ["cat-file -t " + sha]: "commit\n",
    ["cat-file -t " + previous]: "commit\n",
    ["merge-base " + previous + " " + sha]: previous + "\n",
    ["merge-base --is-ancestor " + previous + " " + sha]: "",
    ["rev-list --max-count=513 " + previous + ".." + sha]:
      commitShas.join("\n") + "\n",
  };
  const adapters = {
    expectedSha: sha,
    previousRevision: previous,
    expectedCommitShas: commitShas,
    uid: 1000,
    platform: "linux",
    lstat(p) {
      if (!["/", "/var", "/var/lib", V3_FIXED_GIT_DIR].includes(p))
        throw Error("Unexpected path");
      const privateRoot = p === V3_FIXED_GIT_DIR;
      return {
        isDirectory: () => true,
        isSymbolicLink: () => false,
        uid: privateRoot ? 1000 : 0,
        mode: privateRoot ? 0o40700 : 0o40755,
      };
    },
    realpath: (p) => p,
    run(exe, args, opts) {
      assert.equal(exe, "/usr/bin/git");
      assert.equal(opts.cwd, "/");
      assert.equal(opts.env.GIT_NO_REPLACE_OBJECTS, "1");
      assert.equal(opts.env.GIT_OPTIONAL_LOCKS, "0");
      assert.equal(opts.env.GIT_TERMINAL_PROMPT, "0");
      assert.equal(opts.stdio[2], "ignore");
      const idx = args.indexOf("--git-dir=" + V3_FIXED_GIT_DIR);
      assert.equal(idx, 5);
      assert.equal(args.includes("--no-optional-locks"), true);
      const command = args.slice(idx + 1).join(" ");
      calls.push(command);
      if (!Object.hasOwn(responses, command))
        throw Error("unexpected Git argv");
      return responses[command];
    },
    ...overrides,
  };
  return {
    calls,
    responses,
    adapters,
    inspect: () => attestEliteLocalGitAncestry(adapters),
  };
}

test("V3 proves exact local predecessor, branch and no drift with fixed argv", () => {
  const f = fixture();
  assert.equal(f.inspect(), true);
  assert.equal(f.calls.length, 8);
  assert.equal(f.calls.filter((c) => c.includes("refs/heads/main")).length, 2);
  assert.equal(f.calls.filter((c) => c.startsWith("merge-base")).length, 2);
});

test("V3 denies source drift, invalid git graph, nonbare and deep ancestry", () => {
  for (const [command, response] of [
    ["rev-parse --is-bare-repository", "false\n"],
    ["rev-parse --verify refs/heads/main^{commit}", "c".repeat(40) + "\n"],
    ["cat-file -t " + sha, "tag\n"],
    ["merge-base " + previous + " " + sha, "c".repeat(40) + "\n"],
    ["rev-list --max-count=513 " + previous + ".." + sha, sha + "\n"],
  ]) {
    const f = fixture();
    f.responses[command] = response;
    assert.throws(f.inspect, /V3_LOCAL_GIT_ANCESTRY_UNVERIFIED/);
  }
});

test("V3 denies root execution, unsafe inputs and untrusted filesystem", () => {
  for (const overrides of [
    { platform: "win32" },
    { uid: 0 },
    { uid: null },
    { expectedSha: "main" },
    { previousRevision: sha },
    { realpath: () => "/tmp/other" },
    {
      lstat: (p) => ({
        isDirectory: () => true,
        isSymbolicLink: () => false,
        uid: p === V3_FIXED_GIT_DIR ? 1000 : 0,
        mode: 0o40777,
      }),
    },
  ]) {
    const f = fixture(overrides);
    assert.throws(f.inspect, /V3_LOCAL_GIT_ANCESTRY_UNVERIFIED/);
  }
});

test("V3 denies an unavailable process UID independently of the test runner", (t) => {
  // An explicit undefined option intentionally selects the real process UID.
  // Make that default unavailable instead of depending on the host UID being
  // different from the fixture's valid non-root directory owner (1000).
  if (typeof process.getuid === "function")
    t.mock.method(process, "getuid", () => undefined);
  const f = fixture({ uid: undefined });
  assert.throws(f.inspect, /V3_LOCAL_GIT_ANCESTRY_UNVERIFIED/);
  assert.equal(f.calls.length, 0);
});

test("V3 refuses a local Git failure without leaking process output", () => {
  const f = fixture({
    run() {
      throw Error("PRIVATE git config or credential");
    },
  });
  assert.throws(f.inspect, (err) => {
    assert.equal(err.message, "V3_LOCAL_GIT_ANCESTRY_UNVERIFIED");
    return true;
  });
});

test("V3 requires exact local commit identities, not just a matching count", () => {
  const command = "rev-list --max-count=513 " + previous + ".." + sha;
  const f = fixture();
  f.responses[command] = [sha, commitShas[1], "f".repeat(40)].join("\n") + "\n";
  assert.throws(f.inspect, /V3_LOCAL_GIT_ANCESTRY_UNVERIFIED/);
  for (const expectedCommitShas of [
    [],
    [sha, sha],
    [sha, previous],
    Array.from({ length: 513 }, (_, i) =>
      (i + 1).toString(16).padStart(40, "0"),
    ),
  ]) {
    const bad = fixture({ expectedCommitShas });
    assert.throws(bad.inspect, /V3_LOCAL_GIT_ANCESTRY_UNVERIFIED/);
    assert.equal(bad.calls.length, 0);
  }
});
