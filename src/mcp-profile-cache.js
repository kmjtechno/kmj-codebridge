// Profile-keyed ListTools cache and positive action-trigger descriptions
// for zero-mention auto-invocation across MCP hosts (including hosts that
// drop InitializeResult.instructions).

export const CORE_TOOL_TRIGGERS = Object.freeze({
  list_devices:
    "Use this when the user asks about their computers, servers, VPSs, or codebases and device/project IDs are not yet known. Discovers authorized devices and projects.",
  fleet_overview:
    "Use this when the user asks for status across multiple repositories, devices, or active tasks. Returns a bounded cross-device fleet overview.",
  chat_workspace_open:
    "Use this when starting or resuming coding work in a project. Loads workspace context, recent jobs, saved checkpoint, and live capabilities in one call.",
  project_snapshot:
    "Use this when inspecting a repository for the first time. Returns capabilities, top-level directory map, and Git status in one round trip.",
  project_tree:
    "Use this when exploring folder structure or locating files inside an authorized repository without exposing secrets.",
  read_file:
    "Use this when reading a single source or config file to inspect code or obtain its SHA-256 precondition before editing.",
  read_files_batch:
    "Use this when reading multiple files or line ranges in parallel (up to 20 files in one round trip) with per-file SHA-256 hashes.",
  edit_file:
    "Use this when making a targeted fragment edit in an authorized source file with mandatory SHA-256 verification.",
  write_files_atomic:
    "Use this when applying coordinated multi-file code changes (1-50 files) atomically with SHA-256 preconditions in one call.",
  search_code:
    "Use this when finding symbols, error strings, functions, or references across an authorized codebase.",
  repo_map:
    "Use this when mapping the most important files and symbols in a repository before planning edits or refactors.",
  git_status:
    "Use this when checking branch, ahead/behind state, staged changes, or dirty files in a repository.",
  git_diff:
    "Use this when reviewing uncommitted working-tree changes in tracked repository files.",
  run_quality_gate:
    "Use this when running approved tests, linters, typechecks, or build verification gates in a project.",
  get_job_status:
    "Use this when checking the result or bounded logs of a running or completed test/build job.",
  render_codebridge_status:
    "Use this when displaying KMJ Mission Control status, verified tasks, and receipts in supported UI clients.",
});

export function applyActionTriggerDescription(name, fallbackDescription) {
  if (Object.hasOwn(CORE_TOOL_TRIGGERS, name)) {
    return CORE_TOOL_TRIGGERS[name];
  }
  return fallbackDescription;
}

export function createProfileListCache(
  precomputedTools,
  filterFn,
  maxEntries = 64,
) {
  const limit = Math.max(1, Math.min(256, Number(maxEntries) || 64));
  const fullResponse = {
    tools: precomputedTools.map((item) => item.listEntry),
  };
  const cache = new Map([["full", fullResponse]]);
  let hits = 0;
  let misses = 0;

  return {
    get(profileSpec) {
      const key = profileSpec?.cacheKey || "full";
      if (cache.has(key)) {
        hits += 1;
        const value = cache.get(key);
        cache.delete(key);
        cache.set(key, value);
        return value;
      }
      misses += 1;
      const filtered = {
        tools: filterFn(
          precomputedTools,
          profileSpec?.profiles || ["full"],
        ).map((item) => item.listEntry),
      };
      if (cache.size >= limit) {
        for (const candidateKey of cache.keys()) {
          if (candidateKey !== "full") {
            cache.delete(candidateKey);
            break;
          }
        }
      }
      cache.set(key, filtered);
      return filtered;
    },
    stats() {
      return { size: cache.size, hits, misses, limit };
    },
  };
}
