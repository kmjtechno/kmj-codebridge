import test from "node:test";
import assert from "node:assert/strict";
import {
  extractFileSymbols,
  rankRepositoryFiles,
} from "../src/repo-graph-rank.js";
import {
  checkPostEditFeedback,
  buildAutoContinuitySnapshot,
} from "../src/post-edit-feedback.js";

test("rankRepositoryFiles ranks imported core hubs above leaf files", () => {
  const files = [
    {
      path: "src/core.js",
      content: "export function verifyHash() {}\nexport const VERSION = '4.0';",
    },
    {
      path: "src/gateway.js",
      content:
        'import { verifyHash } from "./core.js";\nexport function startGateway() {}',
    },
    {
      path: "src/agent.js",
      content:
        'import { verifyHash } from "./core.js";\nexport function startAgent() {}',
    },
    {
      path: "src/leaf.js",
      content:
        'import { startGateway } from "./gateway.js";\nexport function boot() {}',
    },
  ];
  const ranked = rankRepositoryFiles(files);
  assert.equal(ranked[0].path, "src/core.js");
  assert.equal(ranked[0].inDegree, 2);
  assert.ok(ranked[0].symbols.includes("verifyHash"));

  const pySymbols = extractFileSymbols(
    "scripts/release.py",
    "import os\nfrom pathlib import Path\ndef run_release():\n    pass\n",
  );
  assert.ok(pySymbols.symbols.includes("run_release"));
  assert.ok(pySymbols.imports.includes("os"));
});

test("checkPostEditFeedback catches JSON/JS syntax errors and merge markers", () => {
  assert.equal(checkPostEditFeedback("config.json", '{"ok":true}').ok, true);
  const badJson = checkPostEditFeedback("config.json", '{"ok":');
  assert.equal(badJson.ok, false);
  assert.equal(badJson.diagnostics[0].code, "JSON_SYNTAX_ERROR");

  assert.equal(
    checkPostEditFeedback("src/ok.js", "export const x = 1;\n").ok,
    true,
  );
  const badJs = checkPostEditFeedback("src/bad.js", "export function ( {");
  assert.equal(badJs.ok, false);
  assert.equal(badJs.diagnostics[0].code, "JS_SYNTAX_ERROR");

  const conflict = checkPostEditFeedback(
    "README.md",
    "<<<<<<< HEAD\na\n=======\nb\n>>>>>>> main\n",
  );
  assert.equal(conflict.ok, false);
  assert.equal(conflict.diagnostics[0].code, "MERGE_CONFLICT_MARKER");
});

test("buildAutoContinuitySnapshot creates bounded sanitized checkpoint payloads", () => {
  const snap = buildAutoContinuitySnapshot({
    lane: "codebridge-24x7",
    trigger: "write_files_atomic",
    changedPaths: ["src/gateway.js", "tests/interop.test.js"],
    evidence: ["node --test PASS"],
  });
  assert.equal(snap.lane, "codebridge-24x7");
  assert.match(snap.summary, /src\/gateway\.js/);
  assert.equal(snap.nextSteps.length, 1);
  assert.equal(snap.evidence[0], "node --test PASS");
});
