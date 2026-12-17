import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProjectFiles, hash } from "../src/policy.js";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-large-search-"));
  fs.mkdirSync(path.join(root, "tests"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, files: new ProjectFiles(root) };
}

test("search_code can locate a Qt test in a Studio-sized source above 256 KiB", (t) => {
  const { root, files } = fixture(t);
  const rows = Array.from(
    { length: 9100 },
    (_, i) => `void ApprovedDesktopCheck_${i}() {}\n`,
  );
  rows[4200] =
    "void DesktopChecks::workspacesShareApprovedVisualLanguage() {}\n";
  const content = rows.join("");
  const filename = path.join(root, "tests", "UiSmoke.cpp");
  fs.writeFileSync(filename, content);
  assert.ok(Buffer.byteLength(content) > 262144);
  const before = fs.readFileSync(filename);
  const found = files.search("workspacesShareApprovedVisualLanguage", {
    pathPrefix: "tests",
    extensions: [".cpp"],
    maxResults: 3,
  });
  assert.equal(found.truncated, false);
  assert.deepEqual(
    found.matches.map(({ path: file, line }) => [file, line]),
    [["tests/UiSmoke.cpp", 4201]],
  );
  assert.equal(found.matches[0].text, rows[4200].trimEnd());
  const ci = files.search("WORKSPACESSHAREAPPROVEDVISUALLANGUAGE", {
    pathPrefix: "tests",
    extensions: [".cpp"],
    caseSensitive: false,
    maxResults: 3,
  });
  assert.equal(ci.matches.length, 1);
  assert.equal(hash(fs.readFileSync(filename)), hash(before));
});

test("unsearched files larger than the guarded 2 MiB per-file cap report partial coverage", (t) => {
  const { root, files } = fixture(t);
  fs.writeFileSync(
    path.join(root, "tests", "too-large.cpp"),
    "x".repeat(2 * 1024 * 1024 + 1),
  );
  const result = files.search("workspacesShareApprovedVisualLanguage", {
    pathPrefix: "tests",
    extensions: [".cpp"],
  });
  assert.deepEqual(result.matches, []);
  assert.equal(result.truncated, true);
});

test("a search scan still respects the global 8 MiB candidate byte cap", (t) => {
  const { root, files } = fixture(t);
  for (let i = 0; i < 6; i++) {
    fs.writeFileSync(
      path.join(root, "tests", `unit-${i}.cpp`),
      "bounded no-match\n".repeat(110000),
    );
  }
  const result = files.search("not-in-these-fixtures", {
    pathPrefix: "tests",
    extensions: [".cpp"],
  });
  assert.deepEqual(result.matches, []);
  assert.equal(result.truncated, true);
});
