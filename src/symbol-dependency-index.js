// Incremental symbol dependency index, affected-test mapper, and reproducible
// lexical-vs-symbol benchmark (P1-06, zero external build dependencies).

import crypto from "node:crypto";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { extractFileSymbols } from "./repo-graph-rank.js";

export const SYMBOL_DEPENDENCY_INDEX_VERSION = "incremental-symbol-graph-v1";

export const SUPPORTED_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".py",
  ".go",
  ".rs",
]);

const EXTENSION_LANGUAGE = new Map([
  [".js", "javascript"],
  [".mjs", "javascript"],
  [".cjs", "javascript"],
  [".jsx", "javascript"],
  [".ts", "typescript"],
  [".tsx", "typescript"],
  [".py", "python"],
  [".go", "go"],
  [".rs", "rust"],
]);

const JS_CALL_IMPORT_RE = /\b(?:import|require)\s*\(([^)]*)\)/g;
const STATIC_JS_CALL_ARGUMENT_RE = /^\s*(?:"[^"\\\r\n]+"|'[^'\\\r\n]+')\s*$/;
const DYNAMIC_PY_IMPORT_RE = /\b(?:importlib\.import_module|__import__)\s*\(/;

export function normalizeIndexPath(filePath) {
  return String(filePath || "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "");
}

export function isTestFilePath(filePath) {
  const normalized = normalizeIndexPath(filePath).toLowerCase();
  if (!normalized) return false;
  if (
    normalized.startsWith("tests/") ||
    normalized.startsWith("test/") ||
    normalized.includes("/__tests__/")
  ) {
    return true;
  }
  const base = path.posix.basename(normalized);
  return (
    /\.(?:test|spec)\.[a-z0-9]+$/.test(base) ||
    /_test\.[a-z0-9]+$/.test(base) ||
    /^test_.*\.py$/.test(base)
  );
}

export function detectDynamicImports(content, filePath) {
  const text = String(content || "");
  const ext = path.posix.extname(normalizeIndexPath(filePath)).toLowerCase();
  if ([".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx"].includes(ext)) {
    return [...text.matchAll(JS_CALL_IMPORT_RE)].some(
      (match) => !STATIC_JS_CALL_ARGUMENT_RE.test(match[1]),
    );
  }
  if (ext === ".py") {
    return DYNAMIC_PY_IMPORT_RE.test(text);
  }
  return false;
}

function sha256Text(text) {
  return crypto
    .createHash("sha256")
    .update(String(text || ""), "utf8")
    .digest("hex");
}

function resolveImportTarget(fromPath, specifier, knownPaths) {
  if (!specifier) return null;
  if (specifier.startsWith(".")) {
    const dir = path.posix.dirname(fromPath);
    const base = path.posix.normalize(path.posix.join(dir, specifier));
    const candidates = [
      base,
      `${base}.js`,
      `${base}.mjs`,
      `${base}.cjs`,
      `${base}.ts`,
      `${base}.tsx`,
      `${base}.jsx`,
      `${base}.py`,
      `${base}/index.js`,
      `${base}/index.ts`,
      `${base}/__init__.py`,
    ];
    for (const candidate of candidates) {
      if (knownPaths.has(candidate)) return candidate;
    }
    return null;
  }
  const ext = path.posix.extname(fromPath).toLowerCase();
  if (ext === ".py") {
    const rel = specifier.replace(/\./g, "/");
    for (const candidate of [`${rel}.py`, `${rel}/__init__.py`]) {
      if (knownPaths.has(candidate)) return candidate;
    }
  }
  return null;
}

function languageFamily(filePath) {
  const language = EXTENSION_LANGUAGE.get(
    path.posix.extname(filePath).toLowerCase(),
  );
  return language === "typescript" ? "javascript" : language;
}

export class IncrementalSymbolDependencyIndex {
  constructor() {
    this.files = new Map();
    this.outgoing = new Map();
    this.incoming = new Map();
    this.symbolIndex = new Map();
  }

  _clearFileEdges(filePath) {
    const prevOut = this.outgoing.get(filePath);
    if (prevOut) {
      for (const target of prevOut) {
        this.incoming.get(target)?.delete(filePath);
      }
      prevOut.clear();
    }
    const prevRecord = this.files.get(filePath);
    if (prevRecord) {
      for (const sym of prevRecord.symbols) {
        const set = this.symbolIndex.get(sym);
        if (set) {
          set.delete(filePath);
          if (set.size === 0) this.symbolIndex.delete(sym);
        }
      }
    }
  }

  _linkFileEdges(filePath) {
    const record = this.files.get(filePath);
    if (!record) return;
    if (!this.outgoing.has(filePath)) this.outgoing.set(filePath, new Set());
    if (!this.incoming.has(filePath)) this.incoming.set(filePath, new Set());
    const outSet = this.outgoing.get(filePath);
    for (const target of outSet) {
      this.incoming.get(target)?.delete(filePath);
    }
    outSet.clear();
    for (const spec of record.imports) {
      const target = resolveImportTarget(filePath, spec, this.files);
      if (target && target !== filePath) {
        outSet.add(target);
        if (!this.incoming.has(target)) this.incoming.set(target, new Set());
        this.incoming.get(target).add(filePath);
      }
    }
    for (const sym of record.symbols) {
      if (!this.symbolIndex.has(sym)) this.symbolIndex.set(sym, new Set());
      this.symbolIndex.get(sym).add(filePath);
    }
  }

  updateFile(filePath, content, precomputedSha256 = null) {
    const started = performance.now();
    const normalized = normalizeIndexPath(filePath);
    const text = String(content || "");
    const sha256 = precomputedSha256 || sha256Text(text);
    const existing = this.files.get(normalized);
    if (existing && existing.sha256 === sha256) {
      return {
        path: normalized,
        updated: false,
        cacheHit: true,
        supported: existing.supported,
        dynamicImportDetected: existing.dynamicImportDetected,
        symbolCount: existing.symbols.length,
        importCount: existing.imports.length,
        durationMs: Number((performance.now() - started).toFixed(3)),
      };
    }

    const isNewFile = !existing;
    this._clearFileEdges(normalized);

    const ext = path.posix.extname(normalized).toLowerCase();
    const supported = SUPPORTED_EXTENSIONS.has(ext);
    const extracted = supported
      ? extractFileSymbols(normalized, text)
      : { path: normalized, symbols: [], imports: [] };
    const dynamicImportDetected = supported
      ? detectDynamicImports(text, normalized)
      : false;

    this.files.set(normalized, {
      path: normalized,
      sha256,
      ext,
      language: EXTENSION_LANGUAGE.get(ext) || null,
      supported,
      dynamicImportDetected,
      symbols: extracted.symbols,
      imports: extracted.imports,
    });

    this._linkFileEdges(normalized);
    if (isNewFile) {
      for (const otherPath of this.files.keys()) {
        if (otherPath !== normalized) this._linkFileEdges(otherPath);
      }
    }

    return {
      path: normalized,
      updated: true,
      cacheHit: false,
      supported,
      dynamicImportDetected,
      symbolCount: extracted.symbols.length,
      importCount: extracted.imports.length,
      durationMs: Number((performance.now() - started).toFixed(3)),
    };
  }

  removeFile(filePath) {
    const normalized = normalizeIndexPath(filePath);
    if (!this.files.has(normalized)) return false;
    this._clearFileEdges(normalized);
    const prevIn = this.incoming.get(normalized);
    if (prevIn) {
      for (const src of prevIn) {
        this.outgoing.get(src)?.delete(normalized);
      }
    }
    this.outgoing.delete(normalized);
    this.incoming.delete(normalized);
    this.files.delete(normalized);
    // Removing a preferred resolution can expose another candidate.
    for (const otherPath of this.files.keys()) {
      this._linkFileEdges(otherPath);
    }
    return true;
  }

  buildFromFiles(files) {
    const started = performance.now();
    // The input is an authoritative snapshot, not an incremental update.
    this.files.clear();
    for (const file of files || []) {
      const normalized = normalizeIndexPath(file.path);
      const text = String(file.content || "");
      const sha256 = file.sha256 || sha256Text(text);
      const ext = path.posix.extname(normalized).toLowerCase();
      const supported = SUPPORTED_EXTENSIONS.has(ext);
      const extracted = supported
        ? extractFileSymbols(normalized, text)
        : { path: normalized, symbols: [], imports: [] };
      const dynamicImportDetected = supported
        ? detectDynamicImports(text, normalized)
        : false;
      this.files.set(normalized, {
        path: normalized,
        sha256,
        ext,
        language: EXTENSION_LANGUAGE.get(ext) || null,
        supported,
        dynamicImportDetected,
        symbols: extracted.symbols,
        imports: extracted.imports,
      });
    }
    this.outgoing.clear();
    this.incoming.clear();
    this.symbolIndex.clear();
    for (const filePath of this.files.keys()) {
      this._linkFileEdges(filePath);
    }
    return {
      filesIndexed: this.files.size,
      symbolsIndexed: this.symbolIndex.size,
      durationMs: Number((performance.now() - started).toFixed(3)),
    };
  }

  languagesCovered() {
    const langs = new Set();
    for (const rec of this.files.values()) {
      if (rec.language) langs.add(rec.language);
    }
    return [...langs].sort();
  }

  querySymbol(symbolName, limit = 10) {
    const query = String(symbolName || "").trim();
    if (!query) return [];
    const scores = new Map();
    const bump = (filePath, delta) => {
      scores.set(filePath, (scores.get(filePath) || 0) + delta);
    };

    const exactDefs = this.symbolIndex.get(query);
    if (exactDefs) {
      for (const defPath of exactDefs) {
        bump(defPath, 100);
        for (const importer of this.incoming.get(defPath) || []) {
          bump(importer, 60);
          for (const secondHop of this.incoming.get(importer) || []) {
            bump(secondHop, 30);
          }
        }
      }
    }

    const lower = query.toLowerCase();
    for (const [sym, paths] of this.symbolIndex.entries()) {
      if (sym !== query && sym.toLowerCase().includes(lower)) {
        for (const filePath of paths) {
          bump(filePath, 40);
          for (const importer of this.incoming.get(filePath) || []) {
            bump(importer, 20);
          }
        }
      }
    }

    return [...scores.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, Math.max(1, limit))
      .map(([filePath]) => filePath);
  }

  affectedTestsForFiles(changedFiles, options = {}) {
    const maxDepth = Math.max(1, Math.min(20, options.maxDepth ?? 10));
    const visited = new Map();
    const unknownMap = new Map();
    const queue = [];
    const changedLanguages = new Set();

    for (const rawPath of changedFiles || []) {
      const normalized = normalizeIndexPath(rawPath);
      if (!normalized) continue;
      const language = languageFamily(normalized);
      if (language) changedLanguages.add(language);
      const rec = this.files.get(normalized);
      if (!rec) {
        unknownMap.set(normalized, "NOT_INDEXED");
        continue;
      }
      if (!rec.supported) {
        unknownMap.set(normalized, "UNSUPPORTED_EXTENSION");
      } else if (rec.dynamicImportDetected) {
        unknownMap.set(normalized, "DYNAMIC_IMPORT_DETECTED");
      }
      if (!visited.has(normalized)) {
        visited.set(normalized, {
          path: normalized,
          hopDistance: 0,
          reason: "changed-file",
        });
        queue.push({ path: normalized, depth: 0 });
      }
    }

    // An unresolved or dynamic importer can hide an edge to any changed file
    // in the same language family. Do not infer completeness from reachability.
    // Go/Rust symbols are available, but compiler/module edges are not yet known.
    for (const [filePath, rec] of this.files) {
      const language = languageFamily(filePath);
      if (!changedLanguages.has(language) || unknownMap.has(filePath))
        continue;
      if (rec.dynamicImportDetected) {
        unknownMap.set(filePath, "DYNAMIC_IMPORT_DETECTED");
      } else if (language === "go" || language === "rust") {
        unknownMap.set(filePath, "LANGUAGE_DEPENDENCIES_UNVERIFIED");
      } else if (
        rec.imports.some(
          (specifier) =>
            !(language === "javascript" && specifier.startsWith("node:")) &&
            !resolveImportTarget(filePath, specifier, this.files),
        )
      ) {
        unknownMap.set(filePath, "UNRESOLVED_IMPORT");
      }
    }

    while (queue.length > 0) {
      const current = queue.shift();
      if (current.depth >= maxDepth) continue;
      const importers = this.incoming.get(current.path);
      if (!importers) continue;
      for (const importer of importers) {
        const rec = this.files.get(importer);
        if (rec?.dynamicImportDetected && !unknownMap.has(importer)) {
          unknownMap.set(importer, "DYNAMIC_IMPORT_DETECTED");
        }
        if (!visited.has(importer)) {
          const nextDepth = current.depth + 1;
          visited.set(importer, {
            path: importer,
            hopDistance: nextDepth,
            reason: nextDepth === 1 ? "direct-import" : "transitive-import",
          });
          queue.push({ path: importer, depth: nextDepth });
        }
      }
    }

    // Depth limiting is an advisory latency budget, never proof of coverage.
    for (const [filePath, item] of visited) {
      if (
        item.hopDistance >= maxDepth &&
        [...(this.incoming.get(filePath) || [])].some(
          (importer) => !visited.has(importer),
        ) &&
        !unknownMap.has(filePath)
      ) {
        unknownMap.set(filePath, "DEPTH_LIMIT_REACHED");
      }
    }

    const affectedFiles = [...visited.values()].sort(
      (a, b) => a.hopDistance - b.hopDistance || a.path.localeCompare(b.path),
    );
    const affectedTests = affectedFiles.filter((item) =>
      isTestFilePath(item.path),
    );
    const unknownCoverage = [...unknownMap.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([filePath, reason]) => ({ path: filePath, reason }));

    return {
      indexer: SYMBOL_DEPENDENCY_INDEX_VERSION,
      affectedFiles,
      affectedTests,
      unknownCoverage,
      failClosedComplete: unknownCoverage.length === 0,
      fullCiStillMandatory: true,
    };
  }
}

function lexicalTopK(files, symbol, limit = 10) {
  const needle = String(symbol || "").toLowerCase();
  if (!needle) return [];
  const hits = [];
  for (const file of files) {
    const text = String(file.content || "").toLowerCase();
    let count = 0;
    let pos = 0;
    while ((pos = text.indexOf(needle, pos)) !== -1) {
      count += 1;
      pos += needle.length;
    }
    if (count > 0) {
      hits.push({ path: normalizeIndexPath(file.path), count });
    }
  }
  return hits
    .sort((a, b) => b.count - a.count || a.path.localeCompare(b.path))
    .slice(0, limit)
    .map((h) => h.path);
}

export function benchmarkSymbolIndexVsLexical(files, queries, options = {}) {
  const normalizedFiles = (files || []).map((f) => ({
    path: normalizeIndexPath(f.path),
    content: String(f.content || ""),
  }));
  const index = new IncrementalSymbolDependencyIndex();
  const buildStats = index.buildFromFiles(normalizedFiles);

  let lexicalExpectedTotal = 0;
  let lexicalMatchedTotal = 0;
  let lexicalFalseNegatives = 0;
  const lexStart = performance.now();
  for (const q of queries || []) {
    const expected = new Set((q.expectedFiles || []).map(normalizeIndexPath));
    const hits = new Set(lexicalTopK(normalizedFiles, q.symbol, 10));
    lexicalExpectedTotal += expected.size;
    for (const exp of expected) {
      if (hits.has(exp)) lexicalMatchedTotal += 1;
      else lexicalFalseNegatives += 1;
    }
  }
  const lexicalDurationMs = Number((performance.now() - lexStart).toFixed(3));

  let graphExpectedTotal = 0;
  let graphMatchedTotal = 0;
  let graphFalseNegatives = 0;
  const graphStart = performance.now();
  for (const q of queries || []) {
    const expected = new Set((q.expectedFiles || []).map(normalizeIndexPath));
    const ranked = new Set(index.querySymbol(q.symbol, 10));
    if (q.changedFile) {
      const impacted = index.affectedTestsForFiles([q.changedFile]);
      for (const item of impacted.affectedFiles) {
        if (ranked.size < 10) ranked.add(item.path);
      }
    }
    graphExpectedTotal += expected.size;
    for (const exp of expected) {
      if (ranked.has(exp)) graphMatchedTotal += 1;
      else graphFalseNegatives += 1;
    }
  }
  const graphDurationMs = Number((performance.now() - graphStart).toFixed(3));

  let incrementalUpdateMs = 0;
  if (normalizedFiles.length > 0) {
    const sample = normalizedFiles[0];
    const upd = index.updateFile(
      sample.path,
      `${sample.content}\n// benchmark-incremental-probe\n`,
    );
    incrementalUpdateMs = upd.durationMs;
  }

  const lexicalRecall =
    lexicalExpectedTotal > 0
      ? Number((lexicalMatchedTotal / lexicalExpectedTotal).toFixed(4))
      : 1;
  const graphRecall =
    graphExpectedTotal > 0
      ? Number((graphMatchedTotal / graphExpectedTotal).toFixed(4))
      : 1;

  return {
    date: options.date || "01012027",
    sourceSha: options.sourceSha || "HEAD",
    indexer: SYMBOL_DEPENDENCY_INDEX_VERSION,
    languagesCovered: index.languagesCovered(),
    filesIndexed: buildStats.filesIndexed,
    buildDurationMs: buildStats.durationMs,
    incrementalUpdateMs,
    lexical: {
      top10Recall: lexicalRecall,
      falseNegatives: lexicalFalseNegatives,
      durationMs: lexicalDurationMs,
    },
    symbolGraph: {
      top10Recall: graphRecall,
      falseNegatives: graphFalseNegatives,
      durationMs: graphDurationMs,
    },
    costProof: "ZERO_ADDITIONAL_COST",
    limitations: [
      "Deterministic regex/import graph without full compiler type-checking or SCIP cross-repo emission.",
      "Dynamic imports and unsupported extensions fail closed into unknownCoverage rather than being marked unaffected.",
      "Change-aware test selection accelerates local feedback only; full CI remains mandatory for merge/release.",
    ],
  };
}
