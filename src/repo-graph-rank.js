// Deterministic multi-language symbol extraction and PageRank file scoring
// for Aider-style high-signal repo_map context packs (zero native build deps).

import path from "node:path";

const JS_IMPORT_RE =
  /(?:import\s+(?:[^'"]+?\s+from\s+)?|export\s+[^'"]+?\s+from\s+|(?:require|import)\s*\()\s*["']([^"']+)["']/g;
const PY_IMPORT_RE =
  /^(?:from\s+([A-Za-z0-9_.]+)\s+import|import\s+([A-Za-z0-9_.]+))/gm;
const SYMBOL_PATTERNS = [
  /export\s+(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)/g,
  /export\s+(?:const|let|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g,
  /^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)/gm,
  /^class\s+([A-Za-z_][A-Za-z0-9_]*)/gm,
  /^pub\s+(?:async\s+)?(?:fn|struct|enum|trait)\s+([A-Za-z_][A-Za-z0-9_]*)/gm,
  /^func\s+(?:\([^)]*\)\s+)?([A-Za-z_][A-Za-z0-9_]*)/gm,
];

export function extractFileSymbols(filePath, content) {
  const text = String(content || "");
  const symbols = new Set();
  for (const pattern of SYMBOL_PATTERNS) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      if (match[1]) symbols.add(match[1]);
      if (symbols.size >= 40) break;
    }
  }
  const imports = new Set();
  const ext = path.extname(filePath).toLowerCase();
  if ([".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx"].includes(ext)) {
    JS_IMPORT_RE.lastIndex = 0;
    let match;
    while ((match = JS_IMPORT_RE.exec(text)) !== null) {
      if (match[1]) imports.add(match[1]);
    }
  } else if (ext === ".py") {
    PY_IMPORT_RE.lastIndex = 0;
    let match;
    while ((match = PY_IMPORT_RE.exec(text)) !== null) {
      const target = match[1] || match[2];
      if (target) imports.add(target);
    }
  }
  return {
    path: filePath,
    symbols: [...symbols],
    imports: [...imports],
  };
}

function resolveRelativeImport(fromPath, specifier, knownPaths) {
  if (!specifier.startsWith(".")) return null;
  const dir = path.posix.dirname(fromPath.replace(/\\/g, "/"));
  const base = path.posix.normalize(path.posix.join(dir, specifier));
  const candidates = [
    base,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.ts`,
    `${base}/index.js`,
    `${base}/index.ts`,
  ];
  for (const candidate of candidates) {
    if (knownPaths.has(candidate)) return candidate;
  }
  return null;
}

export function rankRepositoryFiles(files, options = {}) {
  const damping = options.damping ?? 0.85;
  const iterations = Math.max(1, Math.min(30, options.iterations ?? 12));
  const normalized = files.map((f) => ({
    path: String(f.path).replace(/\\/g, "/"),
    ...extractFileSymbols(f.path, f.content),
  }));
  const knownPaths = new Set(normalized.map((f) => f.path));
  const outgoing = new Map();
  const incoming = new Map();
  for (const item of normalized) {
    outgoing.set(item.path, new Set());
    incoming.set(item.path, new Set());
  }
  for (const item of normalized) {
    for (const spec of item.imports) {
      const resolved = resolveRelativeImport(item.path, spec, knownPaths);
      if (resolved && resolved !== item.path) {
        outgoing.get(item.path).add(resolved);
        incoming.get(resolved).add(item.path);
      }
    }
  }
  const n = normalized.length || 1;
  let scores = new Map(normalized.map((f) => [f.path, 1 / n]));
  for (let i = 0; i < iterations; i += 1) {
    const next = new Map();
    for (const item of normalized) {
      let sum = 0;
      for (const src of incoming.get(item.path)) {
        const outDegree = outgoing.get(src).size || 1;
        sum += (scores.get(src) || 0) / outDegree;
      }
      next.set(item.path, (1 - damping) / n + damping * sum);
    }
    scores = next;
  }
  return normalized
    .map((item) => ({
      path: item.path,
      rank: Number((scores.get(item.path) || 0).toFixed(6)),
      inDegree: incoming.get(item.path).size,
      outDegree: outgoing.get(item.path).size,
      symbols: item.symbols,
    }))
    .sort((a, b) => b.rank - a.rank || a.path.localeCompare(b.path));
}
