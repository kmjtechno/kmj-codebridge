import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tryFileSymlink } from "./windows-symlink-capability.js";
import os from "node:os";
import path from "node:path";
import { ProjectFiles } from "../src/policy.js";
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-files-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "hello.txt"), "hello\nworld\n");
  return { root, files: new ProjectFiles(root) };
}
test("reads bounded text and returns content hash", (t) => {
  const { files } = fixture(t);
  const r = files.read("hello.txt");
  assert.equal(r.content, "hello\nworld\n");
  assert.match(r.sha256, /^[a-f0-9]{64}$/);
});
for (const p of [
  "../outside",
  "/etc/passwd",
  "a/../../outside",
  "C:\\Windows\\system.ini",
  "a\\..\\secret",
])
  test("rejects unsafe path " + p, (t) => {
    const { files } = fixture(t);
    assert.throws(() => files.read(p), /PATH/);
  });
for (const p of [
  ".env",
  ".env.local",
  ".git/config",
  "key.pem",
  "id_rsa",
  "credentials.json",
  "token.txt",
])
  test("rejects sensitive path " + p, (t) => {
    const { root, files } = fixture(t);
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), "private");
    assert.throws(() => files.read(p), /DENIED/);
  });
test("rejects symlink files", (t) => {
  const { root, files } = fixture(t);
  if (!tryFileSymlink(t, path.join(root, "hello.txt"), path.join(root, "link")))
    return t.skip("Windows file-symlink privilege unavailable");
  assert.throws(() => files.read("link"), /SYMLINK/);
});
test("rejects symlink parents", (t) => {
  const { root, files } = fixture(t);
  fs.mkdirSync(path.join(root, "dir"));
  fs.symlinkSync(
    path.join(root, "dir"),
    path.join(root, "alias"),
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.throws(() => files.write("alias/file", "x", null), /SYMLINK/);
});
test("preview has no side effect; stale patch cannot overwrite", (t) => {
  const { root, files } = fixture(t);
  const before = files.read("hello.txt");
  assert.equal(
    files.preview("hello.txt", "updated", before.sha256).changed,
    true,
  );
  assert.equal(files.read("hello.txt").content, before.content);
  fs.writeFileSync(path.join(root, "hello.txt"), "someone else");
  assert.throws(
    () => files.write("hello.txt", "mine", before.sha256),
    /CONFLICT/,
  );
  assert.equal(files.read("hello.txt").content, "someone else");
});
test("write requires expected hash and supports explicit create", (t) => {
  const { files } = fixture(t);
  assert.throws(() => files.write("hello.txt", "oops", null), /CONFLICT/);
  const r = files.write("new.txt", "new", null);
  assert.equal(files.read("new.txt").sha256, r.sha256);
  const old = files.read("hello.txt");
  files.write("hello.txt", "safe", old.sha256);
  assert.equal(files.read("hello.txt").content, "safe");
});
test("rejects oversized and binary files", (t) => {
  const { root, files } = fixture(t);
  fs.writeFileSync(path.join(root, "big.txt"), "x".repeat(262145));
  assert.throws(() => files.read("big.txt"), /TOO_LARGE/);
  fs.writeFileSync(path.join(root, "binary"), Buffer.from([0, 255]));
  assert.throws(() => files.read("binary"), /BINARY/);
});
test("search excludes secrets and reports line matches", (t) => {
  const { root, files } = fixture(t);
  fs.writeFileSync(path.join(root, ".env"), "hello secret");
  const r = files.search("hello");
  assert.equal(r.matches.length, 1);
  assert.equal(r.matches[0].path, "hello.txt");
  assert.equal(r.matches[0].line, 1);
});
test("hardlinked files cannot be read or replaced", (t) => {
  const { root, files } = fixture(t);
  fs.linkSync(path.join(root, "hello.txt"), path.join(root, "hard"));
  assert.throws(() => files.read("hard"), /HARDLINK/);
});

test("large-file editor uses exact SHA and bounded fragments without exposing a whole file", (t) => {
  const { root, files } = fixture(t);
  const original = "start\n" + "x".repeat(310000) + "\nunique-anchor\nend\n";
  fs.writeFileSync(path.join(root, "large.txt"), original);
  assert.throws(() => files.read("large.txt"), /FILE_TOO_LARGE/);
  const inspected = files.inspectLarge("large.txt");
  assert.equal(inspected.bytes, Buffer.byteLength(original));
  assert.equal(inspected.contentReturned, false);
  assert.equal(Object.hasOwn(inspected, "content"), false);
  const slice = files.readLargeRange("large.txt", 3, 1);
  assert.equal(slice.sha256, inspected.sha256);
  assert.equal(slice.content, "unique-anchor");
  assert.throws(
    () => files.readLargeRange("large.txt", 2, 1),
    /RANGE_TOO_LARGE/,
  );
  const changed = files.editLarge(
    "large.txt",
    "unique-anchor",
    "updated-anchor",
    inspected.sha256,
    () => true,
  );
  assert.notEqual(changed.sha256, inspected.sha256);
  assert.equal(files.inspectLarge("large.txt").sha256, changed.sha256);
  assert.throws(
    () =>
      files.editLarge(
        "large.txt",
        "updated-anchor",
        "again",
        inspected.sha256,
        () => true,
      ),
    /CONTENT_CONFLICT/,
  );
});

test("large-file editor rejects ambiguous, binary, overlimit and protected changes", (t) => {
  const { root, files } = fixture(t);
  fs.writeFileSync(
    path.join(root, "large.txt"),
    "x".repeat(300000) + "repeat\nrepeat\n",
  );
  const initial = files.inspectLarge("large.txt");
  assert.throws(
    () =>
      files.editLarge("large.txt", "repeat", "new", initial.sha256, () => true),
    /EDIT_TEXT_AMBIGUOUS/,
  );
  assert.throws(
    () =>
      files.editLarge(
        "large.txt",
        "repeat\nrepeat",
        "new",
        initial.sha256,
        () => false,
      ),
    /SENSITIVE_CONTENT_PROTECTED/,
  );
  assert.equal(files.inspectLarge("large.txt").sha256, initial.sha256);
  fs.writeFileSync(path.join(root, "binary.bin"), Buffer.from([0, 1, 2]));
  assert.throws(() => files.inspectLarge("binary.bin"), /BINARY_FILE/);
  fs.writeFileSync(path.join(root, "huge.txt"), "x".repeat(2097153));
  assert.throws(() => files.inspectLarge("huge.txt"), /FILE_TOO_LARGE/);
  assert.throws(() => files.inspectLarge("../elsewhere"), /INVALID_PATH/);
});

test("read handles short reads without returning a partial content hash", (t) => {
  const { files } = fixture(t);
  const expected = files.read("hello.txt");
  const original = fs.readSync;
  t.mock.method(fs, "readSync", (fd, buffer, offset, length, position) =>
    original(fd, buffer, offset, Math.min(length, 2), position),
  );
  assert.deepEqual(files.read("hello.txt"), expected);
  assert.deepEqual(files.read("hello.txt", { includeHash: false }), {
    ...expected,
    sha256: null,
  });
});

for (const [name, mutate, error] of [
  [
    "growth",
    (file) => fs.appendFileSync(file, "changed"),
    /CONTENT_CONFLICT/,
  ],
  ["shrink", (file) => fs.truncateSync(file, 2), /CONTENT_CONFLICT/],
  [
    "oversize growth",
    (file) => fs.appendFileSync(file, "x".repeat(262145)),
    /FILE_TOO_LARGE/,
  ],
]) {
  test("read rejects concurrent " + name, (t) => {
    const { root, files } = fixture(t);
    const original = fs.readSync;
    let changed = false;
    t.mock.method(fs, "readSync", (...args) => {
      if (!changed) {
        changed = true;
        mutate(path.join(root, "hello.txt"));
      }
      return original(...args);
    });
    assert.throws(() => files.read("hello.txt"), error);
    assert.equal(changed, true);
  });
}

test("read preserves empty and exact-limit file contracts", (t) => {
  const { root, files } = fixture(t);
  fs.writeFileSync(path.join(root, "empty.txt"), "");
  fs.writeFileSync(path.join(root, "limit.txt"), "x".repeat(262144));
  assert.equal(files.read("empty.txt").bytes, 0);
  assert.equal(files.read("limit.txt").bytes, 262144);
});
