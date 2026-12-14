import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProjectFiles } from "../src/policy.js";
import {
  extractLexicalSymbols,
  findIdentifierLocations,
  GraphMetadataCache,
  contextSourceParity,
  graphContentMatch,
  graphFileMatches,
  graphMicroExcerptLimit,
  graphQueryTerms,
  graphTermScore,
  languageForExtension,
  prioritizeGraphContext,
  REPO_INTELLIGENCE_ADAPTER,
  selectGraphFiles,
} from "../src/repo-intelligence.js";

test("lexical adapter extracts symbols and exact identifier boundaries", () => {
  const source = [
    "export async function authenticate(user) { return user; }",
    "const authenticateUser = authenticate;",
    "authenticate('alice');",
    "",
  ].join("\n");
  assert.deepEqual(extractLexicalSymbols(source), [
    { kind: "function", name: "authenticate", line: 1 },
  ]);
  assert.deepEqual(findIdentifierLocations(source, "authenticate"), [
    { line: 1, column: 23 },
    { line: 2, column: 26 },
    { line: 3, column: 1 },
  ]);
  assert.equal(languageForExtension(".TS"), "typescript");
  assert.equal(languageForExtension(".txt"), null);
});

test("project repo intelligence is bounded, metadata-only and skips denied trees", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-intel-"));
  try {
    fs.mkdirSync(path.join(root, "src"));
    fs.mkdirSync(path.join(root, "node_modules"));
    fs.writeFileSync(
      path.join(root, "src", "auth.ts"),
      [
        "export async function authenticate(user: string) { return user; }",
        "export function login() { return authenticate('alice'); }",
        "",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(root, "src", "other.ts"),
      "export const authenticateUser = true;\n",
    );
    fs.writeFileSync(
      path.join(root, "node_modules", "ignored.js"),
      "function authenticate() {}\n",
    );
    fs.writeFileSync(path.join(root, ".env"), "AUTH_SECRET=must-not-appear\n");

    const files = new ProjectFiles(root);
    const result = files.repoIntelligence("authenticate", "both", 10, 20);
    assert.equal(result.adapter, REPO_INTELLIGENCE_ADAPTER);
    assert.equal(result.fallback, true);
    assert.equal(result.identifier, "authenticate");
    assert.equal(result.files.length, 1);
    assert.equal(result.files[0].path, "src/auth.ts");
    assert.deepEqual(result.files[0].definitions, [
      { kind: "function", name: "authenticate", line: 1 },
    ]);
    assert.equal(result.files[0].references.length, 2);
    assert.equal(result.files[0].references[0].isDefinition, true);
    assert.equal(result.files[0].references[1].isDefinition, false);
    assert.ok(!JSON.stringify(result).includes("must-not-appear"));
    assert.ok(!JSON.stringify(result).includes("node_modules"));
    assert.ok(!JSON.stringify(result).includes("return authenticate"));
    assert.equal(typeof result.scannedBytes, "number");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("project repo intelligence fails closed on unsafe identifiers and caps results", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-intel-bounds-"));
  try {
    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(
      path.join(root, "src", "many.js"),
      "function target() {}\n" + "target();\n".repeat(20),
    );
    const files = new ProjectFiles(root);
    const result = files.repoIntelligence("target", "references", 10, 3);
    assert.equal(result.resultCount, 3);
    assert.equal(result.truncated, true);
    assert.throws(
      () => files.repoIntelligence("../target", "both", 10, 10),
      /INVALID_REPO_INTELLIGENCE/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("targeted definition lookup reaches past the first hundred symbols", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-intel-target-"));
  try {
    const content =
      Array.from({ length: 150 }, (_, i) => "function fn" + i + "() {}").join(
        "\n",
      ) + "\nfunction target() {}\ntarget();\n";
    fs.writeFileSync(path.join(root, "a.js"), content);
    const files = new ProjectFiles(root);
    const result = files.repoIntelligence("target", "both", 10, 1);
    assert.equal(result.resultCount, 1);
    assert.equal(result.files[0].definitions[0].line, 151);
    assert.equal(result.files[0].references.length, 0);
    assert.equal(result.truncated, true);
    const refs = files.repoIntelligence("target", "references", 10, 2);
    assert.equal(refs.files[0].references[0].isDefinition, true);
    assert.equal(refs.files[0].references[1].isDefinition, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("repository graph contains only bounded policy-visible relative dependencies", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-intel-graph-"));
  try {
    fs.mkdirSync(path.join(root, "src"));
    fs.mkdirSync(path.join(root, "node_modules"));
    fs.writeFileSync(
      path.join(root, "src", "api.js"),
      [
        'import { run } from "./worker.js";',
        'import "./worker.js";',
        'import "../.env";',
        'import "../node_modules/ignored.js";',
        'import "../../outside.js";',
        "",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(root, "src", "worker.js"),
      "export function run() {}\n",
    );
    fs.writeFileSync(
      path.join(root, "src", "native.cpp"),
      '#include "native.hpp"\n',
    );
    fs.writeFileSync(
      path.join(root, "src", "native.hpp"),
      "class Native {};\n",
    );
    fs.writeFileSync(path.join(root, ".env"), "secret=test-value\n");
    fs.writeFileSync(
      path.join(root, "node_modules", "ignored.js"),
      "export {};\n",
    );
    const result = new ProjectFiles(root).repoMap("", 20, 10);
    assert.deepEqual(result.dependencyGraph.edges, [
      { from: "src/api.js", to: "src/worker.js" },
      { from: "src/native.cpp", to: "src/native.hpp" },
    ]);
    assert.equal(result.dependencyGraph.verifiedRuntimeCalls, false);
    assert.ok(!JSON.stringify(result).includes("node_modules"));
    assert.ok(!JSON.stringify(result).includes("test-value"));
    assert.ok(!JSON.stringify(result).includes("outside.js"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("context ranking keeps changed files first, then direct graph neighbors", () => {
  const map = {
    files: [
      { path: "a.js", symbols: [{ name: "authenticate" }] },
      { path: "unrelated.js", symbols: [] },
      { path: "dependency.js", symbols: [] },
      { path: "caller.js", symbols: [] },
    ],
    dependencyGraph: {
      edges: [
        { from: "a.js", to: "dependency.js" },
        { from: "caller.js", to: "a.js" },
      ],
    },
  };
  assert.deepEqual(
    prioritizeGraphContext(map, ["changed.js"], "authenticate"),
    ["changed.js", "a.js", "dependency.js", "caller.js", "unrelated.js"],
  );
  assert.deepEqual(prioritizeGraphContext(map, [], ""), [
    "a.js",
    "unrelated.js",
    "dependency.js",
    "caller.js",
  ]);
});

test("warm graph metadata is isolated and cannot survive changed or denied files", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-graph-cache-"));
  try {
    const src = path.join(root, "a.js");
    const target = path.join(root, "b.js");
    fs.writeFileSync(src, 'import "./b.js";\nfunction oldName() {}\n');
    fs.writeFileSync(target, "function target() {}\n");
    const files = new ProjectFiles(root);
    const first = files.repoMap();
    assert.equal(first.dependencyGraph.edges.length, 1);
    assert.deepEqual(files.repoMap(), first);
    first.files[0].symbols.length = 0;
    assert.ok(files.repoMap().files[0].symbols.length > 0);
    fs.writeFileSync(src, "function newName() {}\n");
    const changed = files.repoMap();
    assert.equal(changed.dependencyGraph.edges.length, 0);
    assert.ok(JSON.stringify(changed).includes("newName"));
    assert.ok(!JSON.stringify(changed).includes("oldName"));
    fs.renameSync(src, path.join(root, ".env"));
    const denied = files.repoMap();
    assert.ok(!JSON.stringify(denied).includes("newName"));
    fs.unlinkSync(target);
    assert.equal(files.repoMap().files.length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("metadata cache is bounded, content-keyed and returns independent copies", () => {
  const cache = new GraphMetadataCache();
  const other = new GraphMetadataCache();
  const first = {
    sha256: "a".repeat(64),
    content: "function first() {}\n",
  };
  const result = cache.summarize(first, "javascript", 12);
  result.symbols[0].name = "mutated";
  assert.equal(
    cache.summarize(first, "javascript", 12).symbols[0].name,
    "first",
  );
  assert.equal(cache.status().hits, 1);
  other.summarize(first, "javascript", 12);
  assert.equal(other.status().hits, 0);
  cache.summarize(first, "javascript", 1);
  assert.equal(cache.status().misses, 1);
  assert.equal(cache.status().hits, 2);
  for (let i = 0; i < 1100; i++) {
    cache.summarize(
      {
        sha256: i.toString(16).padStart(64, "0"),
        content: "function fn" + i + "() {}",
      },
      "javascript",
      12,
    );
  }
  assert.ok(cache.status().entries <= 1000);
  assert.ok(cache.status().metadataBytes <= 2 * 1024 * 1024);
});

test("graph map includes unique extensionless dependencies beyond initial rank", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-graph-rank-"));
  try {
    fs.writeFileSync(
      path.join(root, "api.ts"),
      'import { work } from "./z-worker";\nfunction api() {}\n',
    );
    fs.writeFileSync(path.join(root, "aaa.ts"), "function unrelated() {}\n");
    fs.writeFileSync(path.join(root, "z-worker.ts"), "function work() {}\n");
    const files = new ProjectFiles(root);
    const result = files.repoMap("api", 2, 8);
    assert.deepEqual(
      result.files.map((file) => file.path),
      ["api.ts", "z-worker.ts"],
    );
    assert.deepEqual(result.dependencyGraph.edges, [
      { from: "api.ts", to: "z-worker.ts" },
    ]);
    // The competing candidate is outside the returned two-file map.
    // Ambiguity must still suppress the edge, rather than guess.
    fs.writeFileSync(path.join(root, "z-worker.js"), "function work() {}\n");
    const ambiguous = files.repoMap("api", 2, 8);
    assert.deepEqual(ambiguous.dependencyGraph.edges, []);
    assert.deepEqual(
      ambiguous.files.map((file) => file.path),
      ["api.ts", "aaa.ts"],
    );
    fs.unlinkSync(path.join(root, "z-worker.js"));
    fs.unlinkSync(path.join(root, "z-worker.ts"));
    fs.mkdirSync(path.join(root, "z-worker"));
    fs.writeFileSync(
      path.join(root, "z-worker", "index.ts"),
      "function work() {}\n",
    );
    assert.deepEqual(files.repoMap("api", 2, 8).dependencyGraph.edges, [
      { from: "api.ts", to: "z-worker/index.ts" },
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("graph metadata never reuses a cache entry for a missing content digest", () => {
  const cache = new GraphMetadataCache();
  const first = cache.summarize(
    { sha256: null, content: "function first() {}\n" },
    "javascript",
    12,
  );
  const second = cache.summarize(
    { sha256: null, content: "function second() {}\n" },
    "javascript",
    12,
  );
  assert.equal(first.symbols[0].name, "first");
  assert.equal(second.symbols[0].name, "second");
  assert.equal(cache.status().entries, 0);
  assert.equal(cache.status().hits, 0);
});

test("content-addressed metadata reuses wider budgets without expanding small responses", () => {
  const cache = new GraphMetadataCache();
  const file = {
    sha256: "b".repeat(64),
    content: "function one() {}\nfunction two() {}\nfunction three() {}\n",
  };
  assert.equal(cache.summarize(file, "javascript", 1).symbols.length, 1);
  assert.equal(cache.summarize(file, "javascript", 3).symbols.length, 3);
  assert.equal(cache.summarize(file, "javascript", 2).symbols.length, 2);
  assert.equal(cache.status().entries, 1);
  assert.equal(cache.status().misses, 2);
  assert.equal(cache.status().hits, 1);
  assert.equal(cache.summarize(file, "javascript", 1).symbols[0].name, "one");
});

test("repository graph reports partial coverage and keeps readable neighbors", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-graph-partial-"));
  try {
    fs.writeFileSync(path.join(root, "a.mts"), 'import "./z.cts";\n');
    fs.writeFileSync(path.join(root, "z.cts"), "function target() {}\n");
    fs.writeFileSync(path.join(root, "b.py"), "def hidden(): pass\n");
    const files = new ProjectFiles(root);
    const read = files.read.bind(files);
    files.read = (relative, ...args) => {
      if (relative === "b.py") throw Error("fixture unavailable");
      return read(relative, ...args);
    };
    const result = files.repoMap("", 20, 10);
    assert.equal(result.truncated, true);
    assert.equal(result.dependencyGraph.truncated, true);
    assert.deepEqual(result.dependencyGraph.edges, [
      { from: "a.mts", to: "z.cts" },
    ]);
    assert.equal(result.files.length, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("multi-word context preserves a delta while surfacing strongly relevant metadata", () => {
  const map = {
    files: [
      { path: "src/unrelated.js", symbols: [] },
      {
        path: "src/mission-worker.js",
        symbols: [{ name: "recoverTaskLease" }],
      },
      { path: "src/other.js", symbols: [{ name: "task" }] },
    ],
  };
  const changes = ["first.js", "second.js", "third.js"];
  const query = "mission task lease recovery";
  const terms = graphQueryTerms(query);
  assert.ok(graphTermScore(map.files[1], terms) > 0);
  assert.equal(graphTermScore(map.files[2], terms), 0);
  assert.deepEqual(prioritizeGraphContext(map, changes, query), [
    "first.js",
    "src/mission-worker.js",
    "second.js",
    "third.js",
    "src/unrelated.js",
    "src/other.js",
  ]);
  assert.deepEqual(
    prioritizeGraphContext(map, changes, "nothing matches here"),
    [...changes, ...map.files.map((file) => file.path)],
  );
  assert.deepEqual(graphQueryTerms("task TASK lease"), ["task", "lease"]);
});

test("multi-word repository ranking finds a relevant file outside the initial alphabetical rank", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-query-rank-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "aaa.js"), "function unrelated() {}\n");
  fs.writeFileSync(
    path.join(root, "z-mission.js"),
    "function recoverTaskLease() {}\n",
  );
  const result = new ProjectFiles(root).repoMap(
    "mission task lease recovery",
    1,
    8,
  );
  assert.deepEqual(
    result.files.map((file) => file.path),
    ["z-mission.js"],
  );
});

test("normalized identifier queries find content-only registry keys", (t) => {
  const terms = graphQueryTerms("contextPack");
  assert.deepEqual(terms, ["context", "pack"]);
  assert.deepEqual(graphQueryTerms("HTTP-status / context_pack"), [
    "http",
    "status",
    "context",
    "pack",
  ]);
  assert.equal(graphContentMatch("contextual packaging", terms), null);
  assert.equal(graphContentMatch("context\npack", terms), null);
  assert.deepEqual(
    graphContentMatch("unrelated\n  context_pack: { enabled: true }", terms),
    { matchedTerms: 2, line: 2, identifierMatch: true },
  );
  assert.deepEqual(
    graphContentMatch("context pack in prose\ncontext_pack: true", terms),
    { matchedTerms: 2, line: 2, identifierMatch: true },
  );
  const prose = {
    path: "README.md",
    symbols: [],
    queryMatch: graphContentMatch("context pack in prose", terms),
  };
  const code = {
    path: "src/tools.js",
    symbols: [],
    queryMatch: graphContentMatch("context_pack: true", terms),
  };
  assert.ok(graphTermScore(code, terms) > graphTermScore(prose, terms));
  assert.equal(
    graphTermScore({ path: "contextual-packaging.js", symbols: [] }, terms),
    0,
  );
  assert.equal(graphFileMatches(code, "contextPack"), true);
  assert.equal(
    graphMicroExcerptLimit(4096, true, "delta.js", "src/tools.js"),
    2048,
  );
  assert.equal(
    graphMicroExcerptLimit(2048, false, "src/tools.js", "src/tools.js"),
    2048,
  );
  assert.equal(graphMicroExcerptLimit(4096, true, "delta.js", undefined), 4096);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-content-rank-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "aaa.js"), "function unrelated() {}\n");
  fs.writeFileSync(
    path.join(root, "z-registry.js"),
    "// unrelated\n".repeat(60) + "const registry = { context_pack: true };\n",
  );
  const map = new ProjectFiles(root).repoMap("contextPack", 1, 4);
  assert.equal(map.files[0].path, "z-registry.js");
  assert.deepEqual(map.files[0].queryMatch, {
    matchedTerms: 2,
    line: 61,
    identifierMatch: true,
  });
  assert.deepEqual(
    prioritizeGraphContext(map, ["first.js", "second.js"], "contextPack"),
    ["first.js", "z-registry.js", "second.js"],
  );
});

test("versioned registry-key query selects exact source over README, not partial V2", (t) => {
  const query = "supervisor_codebridge_v3_exact_request";
  const terms = graphQueryTerms(query);
  assert.deepEqual(terms, [
    "supervisor",
    "codebridge",
    "v3",
    "exact",
    "request",
  ]);
  assert.deepEqual(
    graphContentMatch("  supervisor_codebridge_v3_exact_request: {}", terms),
    { matchedTerms: 5, line: 1, identifierMatch: true },
  );
  assert.equal(
    graphContentMatch("  supervisor_codebridge_v2_exact_request: {}", terms)
      ?.identifierMatch,
    undefined,
  );
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cb-version-identifier-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(
    path.join(root, "README.md"),
    "Use supervisor_codebridge_v3_exact_request for approved release.\n",
  );
  fs.writeFileSync(
    path.join(root, "src", "tools.js"),
    "const tools = { supervisor_codebridge_v3_exact_request: {} };\n",
  );
  fs.writeFileSync(
    path.join(root, "src", "wrong.js"),
    "const tools = { supervisor_codebridge_v2_exact_request: {} };\n",
  );
  const map = new ProjectFiles(root).repoMap(query, 1, 8);
  assert.deepEqual(
    map.files.map((file) => file.path),
    ["src/tools.js"],
  );
  assert.deepEqual(map.files[0].queryMatch, {
    matchedTerms: 5,
    line: 1,
    identifierMatch: true,
  });
});

test("exact identifier anchors retain source before docs and preserve other anchors", () => {
  const candidates = [
    {
      path: "README.md",
      manifest: true,
      symbols: [],
      score: 250,
      dependencyHints: [],
      queryMatch: { matchedTerms: 5, line: 1, identifierMatch: true },
    },
    {
      path: "src/tools.js",
      manifest: false,
      symbols: [],
      score: 230,
      dependencyHints: [],
      queryMatch: { matchedTerms: 5, line: 1, identifierMatch: true },
    },
    {
      path: "src/wrong.js",
      manifest: false,
      symbols: [],
      score: 105,
      dependencyHints: [],
      queryMatch: { matchedTerms: 4, line: 1 },
    },
  ];
  assert.deepEqual(
    selectGraphFiles(
      candidates,
      "supervisor_codebridge_v3_exact_request",
      2,
    ).map((file) => file.path),
    ["src/tools.js", "README.md"],
  );
  assert.deepEqual(
    selectGraphFiles(candidates, "", 2).map((file) => file.path),
    ["README.md", "src/tools.js"],
  );
});

test("context provenance rejects stale or dirty unsigned checkout as exact runtime", () => {
  const revision = "a".repeat(40);
  const signedMarker = { commit: revision, source: "release-marker" };
  assert.equal(
    contextSourceParity(true, revision, false, signedMarker),
    "CLEAN_RUNTIME_MARKER_MATCH",
  );
  assert.equal(
    contextSourceParity(true, revision, true, signedMarker),
    "CHECKOUT_NOT_RUNTIME_MARKER",
  );
  assert.equal(
    contextSourceParity(true, "b".repeat(40), false, signedMarker),
    "CHECKOUT_NOT_RUNTIME_MARKER",
  );
  assert.equal(
    contextSourceParity(true, revision, false, {
      commit: revision,
      source: "git-branch",
    }),
    "RUNTIME_MARKER_UNVERIFIED",
  );
  assert.equal(
    contextSourceParity(true, revision, false, {}),
    "RUNTIME_MARKER_UNVERIFIED",
  );
  assert.equal(
    contextSourceParity(false, null, true, signedMarker),
    "GIT_UNAVAILABLE",
  );
});
