import nodeTest from "node:test";
const test = (name, fn) =>
  nodeTest(
    name,
    {
      skip:
        process.platform === "win32"
          ? "Persistent index awaits Windows ACL verification"
          : false,
    },
    fn,
  );
nodeTest(
  "Windows index fails closed until private ACL verification exists",
  { skip: process.platform !== "win32" },
  () => {
    assert.throws(
      () => new HyperIndex(null, null),
      /INDEX_WINDOWS_ACL_UNVERIFIED/,
    );
  },
);
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProjectFiles } from "../src/policy.js";
import { HyperIndex } from "../src/hyperindex.js";
import { hyperIndexOperation } from "../src/hyperindex-service.js";
function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cb-hyper-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "project");
  const state = path.join(base, "state");
  fs.mkdirSync(root);
  fs.mkdirSync(state, { mode: 0o700 });
  return { root, state, files: new ProjectFiles(root) };
}
test("persistent index synchronizes additions, changes and deletions without stale snippets", (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, "a.js"), "const alpha = 1;\n");
  let index = new HyperIndex(f.files, f.state);
  assert.equal(index.search("alpha").matches.length, 1);
  assert.equal(index.refresh().updated, 0);
  index.close();
  index = new HyperIndex(f.files, f.state);
  t.after(() => index.close());
  fs.writeFileSync(path.join(f.root, "a.js"), "const beta = 2;\n");
  fs.writeFileSync(path.join(f.root, "b.js"), "alpha\n");
  assert.deepEqual(
    index.search("alpha").matches.map((x) => x.path),
    ["b.js"],
  );
  fs.unlinkSync(path.join(f.root, "b.js"));
  assert.equal(index.search("alpha").matches.length, 0);
});
test("policy excludes credentials, hardlinks and symlinks and scopes stored index identity", (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, ".env"), "needle");
  fs.writeFileSync(path.join(f.root, "ok.js"), "needle");
  fs.linkSync(path.join(f.root, "ok.js"), path.join(f.root, "hard.js"));
  fs.symlinkSync("/etc/passwd", path.join(f.root, "escape"));
  const index = new HyperIndex(f.files, f.state);
  assert.equal(index.search("needle").matches.length, 0);
  index.close();
  const other = path.join(path.dirname(f.root), "other");
  fs.mkdirSync(other);
  assert.throws(
    () => new HyperIndex(new ProjectFiles(other), f.state),
    /INDEX_PROJECT_MISMATCH/,
  );
});
test("bounded coverage and limits are explicit; short substring search retains correctness", (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, "a.js"), "aaa\naaa\n");
  const index = new HyperIndex(f.files, f.state);
  t.after(() => index.close());
  const result = index.search("aa", { maxResults: 1 });
  assert.equal(result.matches.length, 1);
  assert.equal(result.truncated, true);
  assert.equal(result.freshness, "reconciled");
  assert.throws(
    () => index.search("x", { maxResults: 101 }),
    /INVALID_SEARCH_LIMIT/,
  );
});
test("unsafe index paths fail closed", (t) => {
  const f = fixture(t);
  const dbPath = path.join(f.state, "hyperindex.sqlite");
  fs.writeFileSync(dbPath, "bad", { mode: 0o644 });
  // writeFileSync's mode is masked by the process umask (e.g. 0o077 in
  // hardened isolated QA). Force the unsafe bits so this test exercises
  // HyperIndex's permission check instead of SQLite's corrupt-file error.
  fs.chmodSync(dbPath, 0o644);
  assert.equal(fs.statSync(dbPath).mode & 0o077, 0o044);
  assert.throws(() => new HyperIndex(f.files, f.state), /INDEX_FILE_UNSAFE/);
});
test("indexed literal matching preserves punctuation, case, unicode and whitespace", (t) => {
  const f = fixture(t);
  const content =
    'Alpha beta\na.b[c] \"quoted\"\nनमस्ते दुनिया\nline\twith tabs\n';
  fs.writeFileSync(path.join(f.root, "a.js"), content);
  const index = new HyperIndex(f.files, f.state);
  t.after(() => index.close());
  for (const query of [
    "Alpha",
    "alpha",
    "a.b",
    "b[c]",
    '"quoted"',
    "नमस्ते",
    "with tabs",
    "line\twith",
  ])
    assert.deepEqual(
      index.search(query).matches,
      f.files.search(query).matches,
      query,
    );
});
test("recognized credentials are not persisted or returned", (t) => {
  const f = fixture(t);
  fs.writeFileSync(
    path.join(f.root, "config.js"),
    'const password = "my-private-password-123";',
  );
  const index = new HyperIndex(f.files, f.state);
  t.after(() => index.close());
  index.search("password");
  assert.equal(index.search("my-private-password-123").matches.length, 0);
  assert.ok(
    !JSON.stringify(
      index.db.prepare("SELECT content FROM files").all(),
    ).includes("my-private-password-123"),
  );
});
test("equivalent project root paths cannot hold index state", (t) => {
  const f = fixture(t);
  fs.chmodSync(f.root, 0o700);
  for (const dir of [f.root, f.root + "/.", f.root + "/"])
    assert.throws(
      () => new HyperIndex(f.files, dir),
      /INDEX_STATE_INSIDE_PROJECT/,
    );
});
test("private key redaction preserves original line numbers and excludes key body", (t) => {
  const f = fixture(t);
  fs.writeFileSync(
    path.join(f.root, "fixture.txt"),
    [
      "before",
      "-----BEGIN " + "RSA PRIVATE KEY-----",
      "private-body",
      "-----END " + "RSA PRIVATE KEY-----",
      "needle",
      "",
    ].join("\n"),
  );
  const index = new HyperIndex(f.files, f.state);
  t.after(() => index.close());
  assert.equal(index.search("needle").matches[0].line, 5);
  assert.equal(index.search("private-body").matches.length, 0);
});

nodeTest(
  "lexical fallback verifies one file once for many matching lines",
  (t) => {
    const f = fixture(t);
    fs.writeFileSync(path.join(f.root, "many.js"), "needle\n".repeat(30));
    const read = f.files.read.bind(f.files);
    let reads = 0;
    f.files.read = (...args) => {
      reads++;
      return read(...args);
    };
    const result = hyperIndexOperation("hyperindex_search", {
      files: f.files,
      stateDir: null,
      project: "fixture",
      query: "needle",
      maxResults: 100,
    });
    assert.equal(result.fallback, true);
    assert.equal(result.matches.length, 30);
    assert.equal(reads, 2);
    assert.equal(result.matches[29].line, 30);
  },
);

test("unreadable indexed files cannot be reported as complete coverage", (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, "a.js"), "needle");
  fs.writeFileSync(path.join(f.root, "b.js"), "needle");
  const index = new HyperIndex(f.files, f.state);
  t.after(() => index.close());
  assert.equal(index.search("needle").matches.length, 2);
  const read = f.files.read.bind(f.files);
  f.files.read = (relative, ...args) => {
    if (relative === "b.js") throw Error("fixture read unavailable");
    return read(relative, ...args);
  };
  const result = index.search("needle");
  assert.equal(result.truncated, true);
  assert.equal(result.coverage.skipped, 1);
  assert.deepEqual(
    result.matches.map((row) => row.path),
    ["a.js"],
  );
});

test("duplicate or orphaned FTS rows never produce extra or complete hits", (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, "a.js"), "needle");
  const index = new HyperIndex(f.files, f.state);
  t.after(() => index.close());
  index.refresh();
  const insert = index.db.prepare("INSERT INTO search VALUES (?,?)");
  insert.run("a.js", "needle");
  insert.run("missing.js", "needle");
  const result = index.search("needle");
  assert.equal(result.truncated, true);
  assert.deepEqual(
    result.matches.map((row) => row.path),
    ["a.js"],
  );
});

test("explicit index build verifies physical and logical integrity and repairs missing derived rows", (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, "a.js"), "const uniqueNeedle = 1;");
  const options = { files: f.files, stateDir: f.state, project: "fixture" };
  const built = hyperIndexOperation("hyperindex_build", options);
  assert.equal(built.integrityVerified, true);
  assert.equal(built.derivedRowsRepaired, false);
  assert.equal(built.integrityScope, "SQLITE_AND_FTS_RECONCILED_SNAPSHOT");
  const privateDir = path.join(f.state, "hyperindex");
  const index = new HyperIndex(
    f.files,
    path.join(privateDir, fs.readdirSync(privateDir)[0]),
  );
  try {
    index.db.exec("DELETE FROM search;");
    const incomplete = index.search("uniqueNeedle");
    assert.equal(incomplete.indexConsistencyVerified, false);
    assert.equal(incomplete.truncated, true);
  } finally {
    index.close();
  }
  const recovered = hyperIndexOperation("hyperindex_search", {
    ...options,
    query: "uniqueNeedle",
  });
  assert.equal(recovered.fallback, true);
  assert.equal(recovered.matches.length, 1);
  const repaired = hyperIndexOperation("hyperindex_build", options);
  assert.equal(repaired.integrityVerified, true);
  assert.equal(repaired.derivedRowsRepaired, true);
  const hit = hyperIndexOperation("hyperindex_search", {
    ...options,
    query: "uniqueNeedle",
  });
  assert.equal(hit.fallback, false);
  assert.equal(hit.indexConsistencyVerified, true);
  assert.equal(hit.matches.length, 1);
  const status = hyperIndexOperation("hyperindex_status", options);
  assert.equal(status.state, "present_unverified");
  assert.equal(status.integrityVerified, false);
});

test("missing FTS candidates fail closed even when content rows agree", (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, "a.js"), "uniqueNeedle");
  const index = new HyperIndex(f.files, f.state);
  t.after(() => index.close());
  assert.equal(index.search("uniqueNeedle").matches.length, 1);
  assert.equal(index.rowParity(), true);
  const db = index.db;
  // Simulate an incomplete posting-list result without mutating SQLite's
  // internal tables or the indexed project.
  index.db = {
    exec: db.exec.bind(db),
    prepare(sql) {
      if (sql.includes("WHERE search MATCH ?")) return { all: () => [] };
      return db.prepare(sql);
    },
    close: db.close.bind(db),
  };
  assert.equal(index.rowParity(), true);
  const result = index.search("uniqueNeedle");
  assert.equal(result.matches.length, 0);
  assert.equal(result.indexConsistencyVerified, false);
  assert.equal(result.truncated, true);
  const absent = index.search("notPresent");
  assert.equal(absent.indexConsistencyVerified, true);
  assert.equal(absent.truncated, false);
});

test("index traversal stops globally when a nested directory reaches its budget", (t) => {
  const f = fixture(t);
  const directories = Array.from({ length: 8 }, (_, n) => ({
    name: "dir-" + n,
    type: "directory",
  }));
  const entries = Array.from({ length: 500 }, (_, n) => ({
    name: "file-" + n + ".js",
    type: "file",
  }));
  let reads = 0;
  let listed = 0;
  f.files.list = (dir) => {
    listed++;
    return { entries: dir === "" ? directories : entries, truncated: false };
  };
  f.files.read = () => {
    reads++;
    return { bytes: 6, sha256: "a".repeat(64), content: "needle" };
  };
  const index = new HyperIndex(f.files, f.state);
  t.after(() => index.close());
  const coverage = index.refresh();
  assert.equal(coverage.visited, 2000);
  assert.equal(coverage.truncated, true);
  assert.equal(coverage.bytes, reads * 6);
  assert.equal(listed, 5);
  assert.equal(reads, 1996);
  assert.equal(index.rowParity(), true);
});

test("index raw byte budget never persists a file that crosses the cap", (t) => {
  const f = fixture(t);
  let reads = 0;
  f.files.list = () => ({
    entries: [
      { name: "first.js", type: "file" },
      { name: "large.js", type: "file" },
      { name: "later.js", type: "file" },
    ],
    truncated: false,
  });
  f.files.read = (name) => {
    reads++;
    return {
      bytes: name === "first.js" ? 6 : 8 * 1024 * 1024,
      sha256: "a".repeat(64),
      content: "needle",
    };
  };
  const index = new HyperIndex(f.files, f.state);
  t.after(() => index.close());
  const coverage = index.refresh();
  assert.equal(coverage.truncated, true);
  assert.equal(coverage.bytes, 6);
  assert.equal(reads, 2);
  assert.deepEqual(
    index.db
      .prepare("SELECT path FROM files ORDER BY path")
      .all()
      .map((row) => row.path),
    ["first.js"],
  );
});
