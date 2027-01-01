import assert from "node:assert/strict";
import test from "node:test";
import {
  IncrementalSymbolDependencyIndex,
  SYMBOL_DEPENDENCY_INDEX_VERSION,
  benchmarkSymbolIndexVsLexical,
  detectDynamicImports,
  isTestFilePath,
} from "../src/symbol-dependency-index.js";

const FIXTURE_FILES = [
  {
    path: "src/core/math.js",
    content:
      "export function computeTax(amount) {\n  return amount * 0.18;\n}\n",
  },
  {
    path: "src/services/billing.js",
    content:
      'import { computeTax } from "../core/math.js";\nexport function createInvoice(total) {\n  return total + computeTax(total);\n}\n',
  },
  {
    path: "src/api/checkout.js",
    content:
      'import { createInvoice } from "../services/billing.js";\nexport function runCheckout(cart) {\n  return createInvoice(cart.total);\n}\n',
  },
  {
    path: "tests/checkout.test.js",
    content:
      'import { runCheckout } from "../src/api/checkout.js";\nexport const ok = runCheckout({ total: 100 });\n',
  },
  {
    path: "tests/billing.test.js",
    content:
      'import { createInvoice } from "../src/services/billing.js";\nexport const inv = createInvoice(50);\n',
  },
  {
    path: "src/plugins/loader.js",
    content:
      "export async function loadPlugin(name) {\n  return import(name);\n}\n",
  },
  {
    path: "docs/README.md",
    content: "# Docs\n",
  },
];

test("IncrementalSymbolDependencyIndex maps transitive affected tests and preserves cache hits", () => {
  const index = new IncrementalSymbolDependencyIndex();
  const build = index.buildFromFiles(FIXTURE_FILES);
  assert.equal(build.filesIndexed, FIXTURE_FILES.length);

  const impacted = index.affectedTestsForFiles(["./src\\core\\math.js"]);
  assert.equal(impacted.indexer, SYMBOL_DEPENDENCY_INDEX_VERSION);
  assert.equal(impacted.fullCiStillMandatory, true);
  assert.equal(impacted.failClosedComplete, false);
  assert.deepEqual(impacted.unknownCoverage, [
    { path: "src/plugins/loader.js", reason: "DYNAMIC_IMPORT_DETECTED" },
  ]);
  assert.deepEqual(
    impacted.affectedTests.map((t) => ({
      path: t.path,
      hopDistance: t.hopDistance,
      reason: t.reason,
    })),
    [
      {
        path: "tests/billing.test.js",
        hopDistance: 2,
        reason: "transitive-import",
      },
      {
        path: "tests/checkout.test.js",
        hopDistance: 3,
        reason: "transitive-import",
      },
    ],
  );

  // Unchanged file hits SHA-256 cache without re-parsing.
  const cacheHit = index.updateFile(
    "src/core/math.js",
    FIXTURE_FILES[0].content,
  );
  assert.equal(cacheHit.cacheHit, true);
  assert.equal(cacheHit.updated, false);

  // Modified file updates incrementally.
  const updated = index.updateFile(
    "src/core/math.js",
    "export function computeTax(amount) {\n  return amount * 0.2;\n}\nexport function computeDiscount(x) { return x * 0.1; }\n",
  );
  assert.equal(updated.cacheHit, false);
  assert.equal(updated.updated, true);
  assert.equal(updated.symbolCount, 2);
  assert.ok(index.querySymbol("computeDiscount").includes("src/core/math.js"));
});

test("IncrementalSymbolDependencyIndex fails closed on dynamic imports and unsupported extensions", () => {
  const index = new IncrementalSymbolDependencyIndex();
  index.buildFromFiles(FIXTURE_FILES);

  assert.equal(
    detectDynamicImports("return import(pluginName);", "src/plugins/loader.js"),
    true,
  );
  assert.equal(
    detectDynamicImports('import { x } from "./a.js";', "src/a.js"),
    false,
  );
  assert.equal(isTestFilePath("tests/checkout.test.js"), true);
  assert.equal(isTestFilePath("src/api/checkout.js"), false);

  const impacted = index.affectedTestsForFiles([
    "src/plugins/loader.js",
    "docs/README.md",
    "src/missing.js",
  ]);
  assert.equal(impacted.failClosedComplete, false);
  assert.deepEqual(impacted.unknownCoverage, [
    { path: "docs/README.md", reason: "UNSUPPORTED_EXTENSION" },
    { path: "src/missing.js", reason: "NOT_INDEXED" },
    { path: "src/plugins/loader.js", reason: "DYNAMIC_IMPORT_DETECTED" },
  ]);
});

test("benchmarkSymbolIndexVsLexical outperforms lexical baseline on transitive test recall with zero cost proof", () => {
  const receipt = benchmarkSymbolIndexVsLexical(
    FIXTURE_FILES,
    [
      {
        name: "transitive-tax-change",
        symbol: "computeTax",
        changedFile: "src/core/math.js",
        expectedFiles: [
          "src/core/math.js",
          "src/services/billing.js",
          "tests/billing.test.js",
          "tests/checkout.test.js",
        ],
      },
    ],
    {
      date: "01012027",
      sourceSha: "96dc577739bacb01169ff01df49795451ab7c355",
    },
  );

  assert.equal(receipt.indexer, SYMBOL_DEPENDENCY_INDEX_VERSION);
  assert.equal(receipt.costProof, "ZERO_ADDITIONAL_COST");
  assert.equal(receipt.date, "01012027");
  assert.ok(receipt.languagesCovered.includes("javascript"));
  assert.equal(receipt.lexical.top10Recall, 0.5);
  assert.equal(receipt.lexical.falseNegatives, 2);
  assert.equal(receipt.symbolGraph.top10Recall, 1);
  assert.equal(receipt.symbolGraph.falseNegatives, 0);
  assert.ok(receipt.limitations.length >= 2);
});

test("literal dynamic imports and spaced require calls create edges", () => {
  const index = new IncrementalSymbolDependencyIndex();
  index.buildFromFiles([
    { path: "src/value.js", content: "export const value = 1;" },
    {
      path: "tests/literal.test.js",
      content: 'const value = import( "./../src/value.js" );',
    },
    {
      path: "tests/require.test.cjs",
      content: 'const value = require ( "../src/value.js" );',
    },
  ]);
  const result = index.affectedTestsForFiles(["src/value.js"]);
  assert.equal(result.failClosedComplete, true);
  assert.deepEqual(
    result.affectedTests.map((entry) => entry.path),
    ["tests/literal.test.js", "tests/require.test.cjs"],
  );
  assert.equal(
    detectDynamicImports('import( "./value.js" );', "src/test.js"),
    false,
  );
});

test("replacement snapshot drops deleted files, symbols and edges", () => {
  const index = new IncrementalSymbolDependencyIndex();
  index.buildFromFiles(FIXTURE_FILES);
  index.buildFromFiles([
    { path: "src/new.js", content: "export const x = 1;" },
  ]);
  assert.equal(index.files.size, 1);
  assert.deepEqual(index.querySymbol("computeTax"), []);
  assert.equal(
    index.affectedTestsForFiles(["src/core/math.js"]).failClosedComplete,
    false,
  );
});

test("relink and removal maintain reverse edges and alternate resolutions", () => {
  const index = new IncrementalSymbolDependencyIndex();
  index.buildFromFiles([
    { path: "src/value.js", content: "export const value = 1;" },
    {
      path: "tests/value.test.js",
      content: 'import { value } from "../src/value";',
    },
  ]);
  assert.ok(index.incoming.get("src/value.js").has("tests/value.test.js"));
  index.updateFile("src/value", "alternative");
  assert.ok(!index.incoming.get("src/value.js").has("tests/value.test.js"));
  assert.ok(index.incoming.get("src/value").has("tests/value.test.js"));
  index.removeFile("src/value");
  assert.ok(index.incoming.get("src/value.js").has("tests/value.test.js"));
  assert.ok(index.outgoing.get("tests/value.test.js").has("src/value.js"));
});

test("depth truncation and unresolved aliases cannot report complete coverage", () => {
  const index = new IncrementalSymbolDependencyIndex();
  index.buildFromFiles([
    { path: "src/a.js", content: "export const a = 1;" },
    { path: "src/b.js", content: 'import { a } from "./a.js";' },
    { path: "tests/a.test.js", content: 'import "../src/b.js";' },
    { path: "tests/alias.test.js", content: 'import "@/a";' },
  ]);
  const result = index.affectedTestsForFiles(["src/a.js"], { maxDepth: 1 });
  assert.equal(result.failClosedComplete, false);
  assert.deepEqual(result.unknownCoverage, [
    { path: "src/b.js", reason: "DEPTH_LIMIT_REACHED" },
    { path: "tests/alias.test.js", reason: "UNRESOLVED_IMPORT" },
  ]);
});

test("Go and Rust symbol extraction does not imply verified module edges", () => {
  const index = new IncrementalSymbolDependencyIndex();
  index.buildFromFiles([
    { path: "src/main.go", content: "package main\nfunc Run() {}" },
    { path: "src/lib.rs", content: "pub fn run() {}" },
  ]);
  const result = index.affectedTestsForFiles(["src/main.go", "src/lib.rs"]);
  assert.equal(result.failClosedComplete, false);
  assert.deepEqual(result.unknownCoverage, [
    { path: "src/lib.rs", reason: "LANGUAGE_DEPENDENCIES_UNVERIFIED" },
    { path: "src/main.go", reason: "LANGUAGE_DEPENDENCIES_UNVERIFIED" },
  ]);
});
