import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { collectIndependentReviewSource } from "../src/independent-review-source.js";

function fixture(t) {
  const repo = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "review-")),
  );
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-C",
        repo,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    )
      .toString()
      .trim();
  git("init", "-q");
  fs.mkdirSync(path.join(repo, "docs"));
  const write = (name, text) => fs.writeFileSync(path.join(repo, name), text);
  write("docs/guide.md", "before\n");
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  write("docs/guide.md", "after\n");
  git("add", ".");
  git("commit", "-qm", "head");
  const head = git("rev-parse", "HEAD");
  return {
    git,
    write,
    input: {
      repositoryPath: repo,
      base,
      head,
      changedFiles: 1,
      allowedPaths: ["docs/guide.md"],
    },
  };
}

test("immutable full source survives unrelated dirty checkout edits", (t) => {
  const f = fixture(t);
  const result = collectIndependentReviewSource(f.input);
  assert.equal(result.files[0].before, "before\n");
  assert.equal(result.files[0].after, "after\n");
  assert.equal(result.mergeBase, f.input.base);
  assert.match(result.inputDigest, /^[a-f0-9]{64}$/);
  assert.equal(result.approvalSubmitted, false);
  f.write("docs/guide.md", "uncommitted\n");
  assert.deepEqual(collectIndependentReviewSource(f.input), result);
});

test("wrong file coverage, unapproved path and oversized input fail closed", (t) => {
  const f = fixture(t);
  for (const change of [
    { changedFiles: 2 },
    { allowedPaths: ["docs/elsewhere.md"] },
    { maxInputBytes: 16 },
  ]) {
    assert.throws(() =>
      collectIndependentReviewSource({ ...f.input, ...change }),
    );
  }
});

test("added protected paths cannot be hidden by a permitted documentation edit", (t) => {
  const f = fixture(t);
  f.write("SECURITY.md", "unexpected\n");
  f.git("add", ".");
  f.git("commit", "-qm", "protected");
  assert.throws(() =>
    collectIndependentReviewSource({
      ...f.input,
      head: f.git("rev-parse", "HEAD"),
      changedFiles: 2,
    }),
  );
});
