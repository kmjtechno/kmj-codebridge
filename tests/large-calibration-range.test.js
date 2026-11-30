import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { ProjectFiles } from "../src/policy.js";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-large-range-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, files: new ProjectFiles(root) };
}

test("large calibration range streams digest but never partial oversized lines", (t) => {
  const { root, files } = fixture(t);
  const name = "project.kjcalib";
  const data = Buffer.from(
    "first\n" + "x".repeat(13 * 1024 * 1024) + "\nlast\n",
  );
  fs.writeFileSync(path.join(root, name), data);
  const read = files.readRange(name, 1, 3);
  assert.equal(read.bytes, data.length);
  assert.equal(read.sha256, createHash("sha256").update(data).digest("hex"));
  assert.equal(read.totalLines, 4);
  assert.equal(read.inspectionOnly, true);
  assert.equal(read.contentTruncated, true);
  assert.equal(read.omittedLines, 1);
  assert.deepEqual(read.returnedLineNumbers, [1, 3]);
  assert.equal(read.content, "first\nlast");
  assert.equal(files.readRange(name, 3, 1).content, "last");
  assert.throws(() => files.read(name), /FILE_TOO_LARGE/);
  assert.throws(() => files.readForLargeEdit(name), /FILE_TOO_LARGE/);
});

test("large inspection checks UTF-8 throughout the file and preserves path policy", (t) => {
  const { root, files } = fixture(t);
  const name = "map.json";
  const data = Buffer.concat([Buffer.alloc(300000, 97), Buffer.from([0xff])]);
  fs.writeFileSync(path.join(root, name), data);
  assert.throws(() => files.readRange(name, 1, 1), /BINARY_FILE/);
  fs.writeFileSync(path.join(root, ".env"), Buffer.alloc(300000, 97));
  assert.throws(() => files.readRange(".env", 1, 1), /PATH_DENIED/);
  fs.truncateSync(path.join(root, name), 32 * 1024 * 1024 + 1);
  assert.throws(() => files.readRange(name, 1, 1), /FILE_TOO_LARGE/);
});

test("large inspection handles UTF-8 across buffer boundaries", (t) => {
  const { root, files } = fixture(t);
  const name = "map.txt";
  const data = Buffer.from(
    "x".repeat(65535) + "ह\n" + "y".repeat(300000) + "\nready\n",
  );
  fs.writeFileSync(path.join(root, name), data);
  const read = files.readRange(name, 3, 1);
  assert.equal(read.content, "ready");
  assert.equal(read.contentTruncated, false);
  assert.equal(read.sha256, createHash("sha256").update(data).digest("hex"));
});
