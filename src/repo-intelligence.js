import path from "node:path";

const CODE_LANGUAGES = new Map([
  [".js", "javascript"],
  [".jsx", "javascript"],
  [".mjs", "javascript"],
  [".cjs", "javascript"],
  [".ts", "typescript"],
  [".tsx", "typescript"],
  [".py", "python"],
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
      if (!name || seen.has(name) || (identifier !== null && name !== identifier))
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
  const pattern = js
    ? /^\s*(?:import\s+(?:[^;\r\n"']+\s+from\s+)?|export\s+[^;\r\n"']+\s+from\s+)["'](\.\.?\/[A-Za-z0-9_./-]+)["']/gm
    : /^\s*#\s*include\s*"([A-Za-z0-9_./-]+)"/gm;
  const hints = new Set();
  for (const match of content.matchAll(pattern)) {
    hints.add(match[1]);
    if (hints.size >= 32) break;
  }
  return [...hints];
}

export function buildRelativeDependencyGraph(files) {
  const visible = new Set(files.map((file) => file.path));
  const edges = [];
  let truncated = false;
  for (const file of files) {
    const targets = new Set();
    if (file.dependencyHints.length === 32) truncated = true;
    for (const hint of file.dependencyHints) {
      const target = path.posix.normalize(
        path.posix.join(path.posix.dirname(file.path), hint),
      );
      if (target === file.path || !visible.has(target) || targets.has(target))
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
    adapter: "bounded-relative-dependency-hints-v1",
    scope: "selected_files_only",
    verifiedRuntimeCalls: false,
    edges,
    truncated,
  };
}
