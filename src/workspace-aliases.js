// Server-side default workspace resolution, fuzzy project aliases, and
// concise response trimming for zero-friction AI coding chats.

export const DEFAULT_PROJECT_ALIASES = Object.freeze({
  codebridge: { project: "kmj-codebridge" },
  "kmj-codebridge": { project: "kmj-codebridge" },
  main: { project: "kmj-main-platform" },
  "main platform": { project: "kmj-main-platform" },
  "kmj-main-platform": { project: "kmj-main-platform" },
  kristi: { project: "kmj-kristi-mobile" },
  "kristi ai": { project: "kmj-kristi-mobile" },
  omnidesk: { project: "kmj-omnidesk" },
  cinecore: { project: "kmj-cinecore" },
  mail: { project: "kmj-mail-engine" },
  "mail engine": { project: "kmj-mail-engine" },
  calibration: { project: "kmj-calibration-studio" },
});

function normalizeAliasKey(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function resolveWorkspaceTarget(args, options = {}) {
  if (!args || typeof args !== "object") return args;
  const defaults = options.defaults || {};
  const aliases = {
    ...DEFAULT_PROJECT_ALIASES,
    ...(options.aliases || {}),
  };
  const next = { ...args };

  if (!next.device && typeof defaults.device === "string" && defaults.device) {
    next.device = defaults.device;
  }
  if (
    !next.project &&
    typeof defaults.project === "string" &&
    defaults.project
  ) {
    next.project = defaults.project;
  }
  if (typeof next.project === "string" && next.project.trim()) {
    const key = normalizeAliasKey(next.project);
    if (Object.hasOwn(aliases, key)) {
      const mapped = aliases[key];
      if (mapped?.project) next.project = mapped.project;
      if (!args.device && mapped?.device) next.device = mapped.device;
    }
  }
  return next;
}

export function formatConciseResponse(
  payload,
  mode = "concise",
  maxArrayItems = 25,
) {
  if (mode === "detailed" || payload === null || typeof payload !== "object") {
    return payload;
  }
  if (Array.isArray(payload)) {
    const sliced = payload
      .slice(0, maxArrayItems)
      .map((item) => formatConciseResponse(item, mode, maxArrayItems));
    if (payload.length > maxArrayItems) {
      return {
        items: sliced,
        truncated: true,
        totalCount: payload.length,
      };
    }
    return sliced;
  }
  const out = {};
  for (const [key, value] of Object.entries(payload)) {
    if (value === null || value === undefined || value === "") continue;
    if (Array.isArray(value) && value.length === 0) continue;
    out[key] = formatConciseResponse(value, mode, maxArrayItems);
  }
  return out;
}
