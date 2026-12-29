const MAX_LOG_LINES = 40;
const MAX_LINE_CHARS = 240;

const SECRET_PATTERNS = [
  /(authorization\s*[:=]\s*(?:bearer|basic)\s+)[^\s"'`]+/gi,
  /((?:password|passwd|secret|token|api[_-]?key|private[_-]?key)\s*[:=]\s*)[^\s"',;]+/gi,
  /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{16,}\b/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /-----BEGIN [A-Z ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+ PRIVATE KEY-----/g,
];

export const KMJ_PRODUCT_DEBUG_PROFILES = Object.freeze({
  "kmj-codebridge": Object.freeze({
    stack: "node",
    runtimeChecks: Object.freeze(["node_version", "git_status", "lockfile"]),
    isolatedGates: Object.freeze(["test", "lint", "build"]),
    readOnlyLogSources: Object.freeze(["agent_journal", "gateway_journal"]),
  }),
  "kmj-main-platform": Object.freeze({
    stack: "php-laravel-node",
    runtimeChecks: Object.freeze([
      "php_version",
      "node_version",
      "git_status",
      "continuity_preflight",
    ]),
    isolatedGates: Object.freeze([
      "ui_check",
      "ui_types",
      "ui_build",
      "php_test",
    ]),
    readOnlyLogSources: Object.freeze([
      "laravel_error_classes",
      "nginx_error_classes",
    ]),
  }),
  "kmj-cloudos": Object.freeze({
    stack: "node-web",
    runtimeChecks: Object.freeze(["node_version", "git_status", "lockfile"]),
    isolatedGates: Object.freeze(["test", "lint", "build"]),
    readOnlyLogSources: Object.freeze(["cloudos_agent_journal"]),
  }),
  "kmj-kristi": Object.freeze({
    stack: "node-ai",
    runtimeChecks: Object.freeze(["node_version", "git_status", "lockfile"]),
    isolatedGates: Object.freeze(["test", "lint"]),
    readOnlyLogSources: Object.freeze(["kristi_service_journal"]),
  }),
  "kmj-mail-engine": Object.freeze({
    stack: "node-mail",
    runtimeChecks: Object.freeze(["node_version", "git_status", "mail_health"]),
    isolatedGates: Object.freeze(["test", "lint"]),
    readOnlyLogSources: Object.freeze(["mail_engine_error_classes"]),
  }),
  "kmj-omnidesk": Object.freeze({
    stack: "electron-node",
    runtimeChecks: Object.freeze(["node_version", "git_status", "lockfile"]),
    isolatedGates: Object.freeze(["test", "typecheck", "build"]),
    readOnlyLogSources: Object.freeze(["dev_console_error_classes"]),
  }),
  "kmj-calibration-studio": Object.freeze({
    stack: "qt-cpp-python",
    runtimeChecks: Object.freeze(["python_version", "git_status"]),
    isolatedGates: Object.freeze(["qa_verify", "build"]),
    readOnlyLogSources: Object.freeze(["studio_qa_receipts"]),
  }),
  "kmj-cinecore": Object.freeze({
    stack: "desktop-media",
    runtimeChecks: Object.freeze(["git_status", "lockfile"]),
    isolatedGates: Object.freeze(["test", "build"]),
    readOnlyLogSources: Object.freeze(["cinecore_error_classes"]),
  }),
});

export function redactDebugText(input) {
  let out = String(input ?? "");
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match, prefix) =>
      typeof prefix === "string" ? `${prefix}[REDACTED]` : "[REDACTED]",
    );
  }
  return out;
}

export function redactDebugLines(lines, { maxLines = MAX_LOG_LINES } = {}) {
  const cap = Number(maxLines) || MAX_LOG_LINES;
  const limit = Math.max(1, Math.min(MAX_LOG_LINES, cap));
  const raw = Array.isArray(lines) ? lines : String(lines ?? "").split(/\r?\n/);
  const cleaned = [];
  for (const entry of raw) {
    const line = redactDebugText(entry)
      .replace(/[\r\n]+/g, " ")
      .trim();
    if (!line) continue;
    const bounded =
      line.length > MAX_LINE_CHARS
        ? `${line.slice(0, MAX_LINE_CHARS)}...`
        : line;
    cleaned.push(bounded);
    if (cleaned.length >= limit) break;
  }
  const nonEmptyCount = raw.filter(
    (x) => String(x ?? "").trim().length > 0,
  ).length;
  return {
    lines: cleaned,
    truncated: nonEmptyCount > cleaned.length,
    secretRedacted: true,
  };
}

/**
 * Build a deterministic, fail-closed development debugging plan for an
 * allowlisted KMJ product. Never accepts arbitrary shell commands, paths,
 * or production mutation flags.
 */
export function buildProductDebugPlan(
  productId,
  { includeLogs = true, isolatedGate = null } = {},
) {
  const valid =
    typeof productId === "string" && productId in KMJ_PRODUCT_DEBUG_PROFILES;
  if (!valid) {
    throw new Error("UNSUPPORTED_KMJ_PRODUCT_DEBUG_PROFILE");
  }
  const profile = KMJ_PRODUCT_DEBUG_PROFILES[productId];
  if (isolatedGate !== null) {
    if (
      typeof isolatedGate !== "string" ||
      !profile.isolatedGates.includes(isolatedGate)
    ) {
      throw new Error("UNSUPPORTED_PRODUCT_DEBUG_GATE");
    }
  }
  return {
    schema: "KMJ_PRODUCT_DEV_DEBUG_PLAN_V1",
    productId,
    stack: profile.stack,
    mode: "DEV_DIAGNOSTIC_ONLY",
    isolatedWorktreeRequired: isolatedGate !== null,
    selectedGate: isolatedGate,
    runtimeChecks: [...profile.runtimeChecks],
    logSources: includeLogs ? [...profile.readOnlyLogSources] : [],
    productionMutationAllowed: false,
    secretAccessAllowed: false,
  };
}
