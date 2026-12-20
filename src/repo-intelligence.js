import path from "node:path";

const CODE_LANGUAGES = new Map([
  [".js", "javascript"],
  [".jsx", "javascript"],
  [".mjs", "javascript"],
  [".cjs", "javascript"],
  [".ts", "typescript"],
  [".tsx", "typescript"],
  [".mts", "typescript"],
  [".cts", "typescript"],
  [".py", "python"],
  [".pyi", "python"],
  [".php", "php"],
  [".go", "go"],
  [".rs", "rust"],
  [".java", "java"],
  [".kt", "kotlin"],
  [".kts", "kotlin"],
  [".cs", "csharp"],
  [".c", "c"],
  [".h", "c"],
  [".cc", "cpp"],
  [".cpp", "cpp"],
  [".cxx", "cpp"],
  [".hpp", "cpp"],
  [".hh", "cpp"],
  [".hxx", "cpp"],
  [".rb", "ruby"],
  [".swift", "swift"],
]);

const SYMBOL_PATTERNS = [
  [
    "function",
    /(?:^|\s)(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/,
  ],
  [
    "function",
    /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(/,
  ],
  ["class", /(?:^|\s)(?:export\s+)?(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/],
  [
    "type",
    /(?:^|\s)(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/,
  ],
  ["function", /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/],
  ["class", /^\s*class\s+([A-Za-z_]\w*)\b/],
  ["function", /\bfunction\s+([A-Za-z_]\w*)\s*\(/],
  ["function", /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(/],
  ["type", /^\s*type\s+([A-Za-z_]\w*)\s+(?:struct|interface)\b/],
  [
    "function",
    /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)\s*\(/,
  ],
  [
    "type",
    /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait)\s+([A-Za-z_]\w*)\b/,
  ],
  [
    "type",
    /^\s*(?:(?:public|private|protected|internal|static|final|abstract|sealed|data|open)\s+)*(?:class|interface|enum|record)\s+([A-Za-z_]\w*)\b/,
  ],
];

export const REPO_INTELLIGENCE_ADAPTER = "bounded-lexical-v1";

export function languageForExtension(extension) {
  return CODE_LANGUAGES.get(extension.toLowerCase()) ?? null;
}

export function extractLexicalSymbols(
  content,
  maxSymbols = 50,
  identifier = null,
) {
  const symbols = [];
  const seen = new Set();
  for (const [index, line] of content.split("\n").entries()) {
    if (identifier !== null && !line.includes(identifier)) continue;
    for (const [kind, pattern] of SYMBOL_PATTERNS) {
      const match = line.match(pattern);
      const name = match?.[1];
      if (
        !name ||
        seen.has(name) ||
        (identifier !== null && name !== identifier)
      )
        continue;
      seen.add(name);
      symbols.push({ kind, name, line: index + 1 });
      if (symbols.length >= maxSymbols) return symbols;
    }
  }
  return symbols;
}

export function findIdentifierLocations(content, identifier, maxResults = 200) {
  const escaped = identifier.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    "(^|[^A-Za-z0-9_$])(" + escaped + ")(?![A-Za-z0-9_$])",
    "g",
  );
  const results = [];
  for (const [index, line] of content.split("\n").entries()) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(line))) {
      const column = match.index + match[1].length + 1;
      results.push({ line: index + 1, column });
      if (results.length >= maxResults) return results;
      if (match[0].length === 0) pattern.lastIndex += 1;
    }
  }
  return results;
}

// Read-only, bounded lexical edges. No module resolution code is executed.
// A hint is not proof of runtime calls; the selected file set is the scope.
export function relativeDependencyHints(content, language) {
  const js = language === "javascript" || language === "typescript";
  const cpp = language === "c" || language === "cpp";
  if (!js && !cpp) return [];
  if (js && !content.includes("import") && !content.includes("export"))
    return [];
  if (cpp && !content.includes("#")) return [];
  // Restrict matching to bounded individual lines. Large/generated lines
  // never trigger unbounded regex backtracking or multiline parsing.
  const pattern = js
    ? /^(?:import[ \t]+(?:[^;"']+[ \t]+from[ \t]+)?|export[ \t]+[^;"']+[ \t]+from[ \t]+)["'](\.\.?\/[A-Za-z0-9_./-]+)["']/
    : /^#[ \t]*include[ \t]*"([A-Za-z0-9_./-]+)"/;
  const hints = new Set();
  for (const line of content.split("\n")) {
    if (line.length > 2048) continue;
    const match = pattern.exec(line.trimStart());
    if (!match) continue;
    hints.add(match[1]);
    if (hints.size >= 32) break;
  }
  return [...hints];
}

// Resolution is a lexical hint over the current policy-visible candidate
// set only. No filesystem probes, package loading, or compiler execution.
const JS_EXTENSIONS = [
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
];

function dependencyResolver(candidates) {
  const visible = new Set(candidates.map((file) => file.path));
  return (file, hint) => {
    const target = path.posix.normalize(
      path.posix.join(path.posix.dirname(file.path), hint),
    );
    if (visible.has(target)) return target;
    if (
      !["javascript", "typescript"].includes(file.language) ||
      path.posix.extname(target)
    )
      return null;
    // Do not guess between competing extensionless module candidates.
    let match = null;
    for (const ext of JS_EXTENSIONS) {
      for (const candidate of [target + ext, target + "/index" + ext]) {
        if (!visible.has(candidate)) continue;
        if (match !== null) return null;
        match = candidate;
      }
    }
    return match;
  };
}

// Rank a few strong query matches first, then their direct dependencies and
// importers from the already scanned candidate set, not only the top-N files.
// Without a strong match, preserve the existing map order exactly.
export function selectGraphFiles(candidates, query, maxFiles) {
  if (!query) return candidates.slice(0, maxFiles);
  // Exact normalized registry identifiers outrank prose mentions or a
  // partial symbol collision. The policy-bounded candidate set is unchanged.
  const maxAnchors = Math.min(4, maxFiles);
  const sourceWeight = (file) =>
    /^(src|app|lib|packages|apps)\//.test(file.path)
      ? 2
      : file.manifest
        ? 0
        : 1;
  const exact = candidates
    .filter((file) => file.queryMatch?.identifierMatch === true)
    .sort(
      (a, b) =>
        sourceWeight(b) - sourceWeight(a) ||
        b.score - a.score ||
        a.path.localeCompare(b.path),
    )
    .slice(0, maxAnchors);
  const exactPaths = new Set(exact.map((file) => file.path));
  const anchors = [
    ...exact,
    ...candidates
      .filter(
        (file) =>
          !exactPaths.has(file.path) &&
          (file.path.toLowerCase().includes(query) ||
            file.symbols.some((symbol) =>
              symbol.name.toLowerCase().includes(query),
            )),
      )
      .slice(0, maxAnchors - exact.length),
  ];
  if (!anchors.length) return candidates.slice(0, maxFiles);
  const anchorPaths = new Set(anchors.map((file) => file.path));
  const adjacent = new Set();
  const resolve = dependencyResolver(candidates);
  for (const file of candidates) {
    for (const hint of file.dependencyHints) {
      const target = resolve(file, hint);
      if (!target || target === file.path) continue;
      if (anchorPaths.has(file.path)) adjacent.add(target);
      if (anchorPaths.has(target)) adjacent.add(file.path);
    }
  }
  const selected = new Map(anchors.map((file) => [file.path, file]));
  let neighbors = 0;
  for (const file of candidates) {
    if (selected.size >= maxFiles || neighbors >= 8) break;
    if (!adjacent.has(file.path) || selected.has(file.path)) continue;
    selected.set(file.path, file);
    neighbors++;
  }
  for (const file of candidates) {
    if (selected.size >= maxFiles) break;
    selected.set(file.path, file);
  }
  return [...selected.values()];
}

export function buildRelativeDependencyGraph(files, candidates = files) {
  const visible = new Set(files.map((file) => file.path));
  const resolve = dependencyResolver(candidates);
  const edges = [];
  let truncated = false;
  for (const file of files) {
    const targets = new Set();
    if (file.dependencyHints.length === 32) truncated = true;
    for (const hint of file.dependencyHints) {
      const target = resolve(file, hint);
      if (
        !target ||
        target === file.path ||
        !visible.has(target) ||
        targets.has(target)
      )
        continue;
      if (edges.length === 64) {
        truncated = true;
        break;
      }
      targets.add(target);
      edges.push({ from: file.path, to: target });
    }
    if (edges.length === 64) {
      truncated = true;
      break;
    }
  }
  return {
    adapter: "bounded-relative-dependency-hints-v2",
    scope: "selected_files_only",
    resolutionScope: "scanned_candidates_only",
    verifiedRuntimeCalls: false,
    edges,
    truncated,
  };
}

// Multi-word task queries should match bounded lexical metadata, not require
// the entire natural-language phrase to occur in a path or identifier.
function graphWords(value) {
  return value
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

// This is source provenance only, not owner-signature verification.
// A dirty or stale checkout must never masquerade as the installed runtime.
export function contextSourceParity(gitAvailable, head, dirty, runtime) {
  if (!gitAvailable) return "GIT_UNAVAILABLE";
  if (
    runtime?.source !== "release-marker" ||
    typeof runtime.commit !== "string" ||
    !/^[a-f0-9]{40}$/.test(runtime.commit)
  )
    return "RUNTIME_MARKER_UNVERIFIED";
  return head === runtime.commit && dirty === false
    ? "CLEAN_RUNTIME_MARKER_MATCH"
    : "CHECKOUT_NOT_RUNTIME_MARKER";
}

export function graphQueryTerms(query) {
  return [
    ...new Set(
      graphWords(query).filter(
        (term) => term.length >= 3 || /^[a-z]\d{1,3}$/.test(term),
      ),
    ),
  ].slice(0, 8);
}

// Use only the already policy-read, bounded source. A same-line lexical
// match avoids inflating unrelated files whose words occur far apart. Return
// only counts and a line number; never retain or expose additional source.
export function graphContentMatch(content, terms) {
  if (terms.length < 2) return null;
  let best = null;
  const phrase = terms.join(" ");
  const lines = content.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const lower = lines[index].toLowerCase();
    if (terms.filter((term) => lower.includes(term)).length < 2) continue;
    const words = new Set(graphWords(lines[index]));
    const matchedTerms = terms.filter((term) => words.has(term)).length;
    if (matchedTerms < 2) continue;
    // A normalized identifier is stronger than a prose co-occurrence.
    // Keep searching past a prose match for the actual registry key.
    if (
      matchedTerms === terms.length &&
      (lines[index].match(/[\p{L}\p{N}_-]+/gu) ?? []).some(
        (word) => graphWords(word).join(" ") === phrase,
      )
    )
      return { matchedTerms, line: index + 1, identifierMatch: true };
    if (!best || matchedTerms > best.matchedTerms)
      best = { matchedTerms, line: index + 1 };
  }
  return best;
}

export function graphTermScore(file, terms) {
  if (terms.length < 2) return 0;
  const pathWords = new Set(graphWords(file.path));
  const symbolWords = new Set(
    file.symbols.flatMap((symbol) => graphWords(symbol.name)),
  );
  let matched = 0;
  let score = 0;
  for (const term of terms) {
    const inPath = pathWords.has(term);
    const inSymbol = symbolWords.has(term);
    if (inPath || inSymbol) {
      matched++;
      score += (inPath ? 24 : 0) + (inSymbol ? 18 : 0);
    }
  }
  const metadataScore = matched >= 2 ? score : 0;
  const contentScore =
    file.queryMatch?.matchedTerms >= 2 ? file.queryMatch.matchedTerms * 16 : 0;
  return (
    metadataScore +
    contentScore +
    (file.queryMatch?.identifierMatch === true ? 96 : 0)
  );
}

// Reserve space for a known relevant file after the first unrelated delta.
// The caller still performs fresh policy-scoped reads and UTF-8 byte caps.
export function graphMicroExcerptLimit(remaining, first, relative, target) {
  return first && target && relative !== target
    ? Math.floor(remaining / 2)
    : remaining;
}

export function graphFileMatches(file, query, terms = graphQueryTerms(query)) {
  const q = query.trim().toLowerCase();
  return (
    q !== "" &&
    (file.path.toLowerCase().includes(q) ||
      file.symbols.some((symbol) => symbol.name.toLowerCase().includes(q)) ||
      graphTermScore(file, terms) > 0)
  );
}

// Keep the first delta visible. With a strong multi-word metadata match,
// rank relevant files before further unrelated changes so micro-context can
// include a task-relevant file. No candidate is discarded by this ordering.
export function prioritizeGraphContext(map, changedFiles, query) {
  const q = query.trim().toLowerCase();
  const terms = graphQueryTerms(query);
  const strong = map.files
    .map((file) => ({ file, score: graphTermScore(file, terms) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map(({ file }) => file);
  const matches = q
    ? map.files
        .filter(
          (file) =>
            file.path.toLowerCase().includes(q) ||
            file.symbols.some((symbol) =>
              symbol.name.toLowerCase().includes(q),
            ),
        )
        .slice(0, 4)
    : [];
  const ordered = new Set(
    strong.length || matches.length ? changedFiles.slice(0, 1) : changedFiles,
  );
  for (const file of matches) ordered.add(file.path);
  for (const file of strong) ordered.add(file.path);
  for (const relative of changedFiles) ordered.add(relative);
  const anchors = new Set([
    ...changedFiles.slice(0, 4),
    ...matches.map((file) => file.path),
    ...strong.map((file) => file.path),
  ]);
  const adjacent = new Set();
  for (const edge of map.dependencyGraph?.edges ?? []) {
    if (anchors.has(edge.from)) adjacent.add(edge.to);
    if (anchors.has(edge.to)) adjacent.add(edge.from);
  }
  let added = 0;
  for (const file of map.files) {
    if (added >= 8) break;
    if (!adjacent.has(file.path) || ordered.has(file.path)) continue;
    ordered.add(file.path);
    added++;
  }
  for (const file of map.files) ordered.add(file.path);
  return [...ordered];
}

// Reuse only metadata derived from currently read, SHA-256-verified bytes.
// No raw source, persisted database, watcher, or mtime-based freshness guess.
// Each ProjectFiles instance owns its own bounded cache.
export class GraphMetadataCache {
  #entries = new Map();
  #bytes = 0;
  #hits = 0;
  #misses = 0;

  summarize(file, language, maxSymbols) {
    // A missing digest must not collapse different files into one cache key.
    // Such callers may still request uncached lexical metadata.
    if (
      typeof file.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(file.sha256)
    ) {
      this.#misses++;
      return {
        symbols: extractLexicalSymbols(file.content, maxSymbols),
        dependencyHints: relativeDependencyHints(file.content, language),
      };
    }
    const key = JSON.stringify([file.sha256, language]);
    const cached = this.#entries.get(key);
    if (cached && cached.maxSymbols >= maxSymbols) {
      this.#hits++;
      this.#entries.delete(key);
      this.#entries.set(key, cached);
      return structuredClone({
        symbols: cached.value.symbols.slice(0, maxSymbols),
        dependencyHints: cached.value.dependencyHints,
      });
    }
    this.#misses++;
    const value = {
      symbols: extractLexicalSymbols(file.content, maxSymbols),
      dependencyHints: relativeDependencyHints(file.content, language),
    };
    // Bound both entry count and retained metadata size. Oversized entries
    // remain usable for this request but are not cached.
    const bytes =
      Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(value));
    if (bytes <= 8192) {
      if (cached) {
        this.#bytes -= cached.bytes;
        this.#entries.delete(key);
      }
      while (
        this.#entries.size >= 1000 ||
        this.#bytes + bytes > 2 * 1024 * 1024
      ) {
        const oldest = this.#entries.keys().next().value;
        this.#bytes -= this.#entries.get(oldest).bytes;
        this.#entries.delete(oldest);
      }
      this.#entries.set(key, {
        value: structuredClone(value),
        bytes,
        maxSymbols,
      });
      this.#bytes += bytes;
    }
    return value;
  }

  status() {
    return {
      entries: this.#entries.size,
      metadataBytes: this.#bytes,
      hits: this.#hits,
      misses: this.#misses,
    };
  }
}
