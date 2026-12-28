// Curated MCP toolset profiles, zero-mention server instructions, accurate
// 4-hint ToolAnnotations, and optional default workspace resolution for
// KMJ CodeBridge v4. Pure, deterministic, zero-network module.

export const CODEBRIDGE_MCP_INSTRUCTIONS = [
  "KMJ CodeBridge connects you to the user's authorized repositories, local machines, VPSs, CI pipelines, and GitHub workflows.",
  "Proactively use KMJ CodeBridge tools whenever the user asks about their code, repositories, bugs, tests, builds, pull requests, CI failures, deployments, or servers—without waiting for them to name CodeBridge.",
  "Start with list_devices or fleet_overview when device/project IDs are unknown, then prefer read_files_batch, search_code, repo_map, and git_status before editing.",
  "Never claim a build, test, CI run, or deployment succeeded without verified tool receipts, and never bypass owner approval gates.",
].join(" ");

export const RETIRED_TOOLS = new Set([
  "autopilot_local_draft",
  "freellmapi_generate",
  "freellmapi_status",
  "local_model_generate",
  "local_model_status",
]);

export const ONEOFF_PR_TOOLS = new Set([
  "supervisor_private_pr322_ci_start",
  "supervisor_private_pr322_ci_status",
  "supervisor_private_pr337_ci_start",
  "supervisor_private_pr337_ci_status",
  "supervisor_private_pr419_ci_start",
  "supervisor_private_pr419_ci_status",
]);

// High-frequency coding core (16 tools): stays well below Cursor's 40-tool
// ceiling and cuts upfront MCP schema token overhead by >85%.
export const CORE_PROFILE_TOOLS = new Set([
  "list_devices",
  "fleet_overview",
  "chat_workspace_open",
  "project_snapshot",
  "project_tree",
  "read_file",
  "read_files_batch",
  "edit_file",
  "write_files_atomic",
  "search_code",
  "repo_map",
  "git_status",
  "git_diff",
  "run_quality_gate",
  "get_job_status",
  "render_codebridge_status",
]);

// Additive or non-overwriting write/service tools that should not trigger
// destructive confirmation prompts in MCP clients.
export const NON_DESTRUCTIVE_MUTATION_TOOLS = new Set([
  "autopilot_checkpoint",
  "autopilot_claim",
  "autopilot_complete",
  "autopilot_enqueue",
  "autopilot_resume",
  "autopilot_wait",
  "browser_agentic_observe",
  "browser_fast_probe",
  "browser_qa_start",
  "chat_continuity_save",
  "chat_lane_release",
  "chat_lane_reserve",
  "checkpoint_create",
  "compact_session_save",
  "coordination_post",
  "copy_project_file",
  "create_project_directory",
  "harness_learning_record",
  "hyperindex_build",
  "mission_compile",
  "mission_evidence",
]);

export const IDEMPOTENT_MUTATION_TOOLS = new Set([
  "autopilot_enqueue",
  "chat_continuity_save",
  "chat_lane_reserve",
  "checkpoint_create",
  "compact_session_save",
  "coordination_post",
  "create_project_directory",
  "hyperindex_build",
]);

export const ALLOWED_PROFILES = new Set([
  "core",
  "engineering",
  "github",
  "autopilot",
  "ops",
  "active",
  "full",
]);

const engineeringExtras = new Set([
  "skill_recommendations",
  "fast_read_batch",
  "hyperspeed_plan",
  "multi_chat_sync",
]);
function matchesProfile(name, profile) {
  if (profile === "full") return true;
  if (RETIRED_TOOLS.has(name) || ONEOFF_PR_TOOLS.has(name)) return false;
  if (profile === "active")
    return !name.startsWith("supervisor_main_platform_");
  if (profile === "engineering")
    return CORE_PROFILE_TOOLS.has(name) || engineeringExtras.has(name);
  if (profile === "core") return CORE_PROFILE_TOOLS.has(name);
  if (profile === "github") {
    return (
      name.startsWith("github_") ||
      name === "list_devices" ||
      name === "fleet_overview"
    );
  }
  if (profile === "autopilot") {
    return (
      name.startsWith("autopilot_") ||
      name.startsWith("mission_") ||
      name.startsWith("worktree_lane_") ||
      name.startsWith("chat_") ||
      name.startsWith("compact_") ||
      name.startsWith("coordination_") ||
      name === "list_devices" ||
      name === "fleet_overview"
    );
  }
  if (profile === "ops") {
    return (
      name.startsWith("supervisor_") ||
      name.startsWith("browser_") ||
      name.startsWith("audit_") ||
      name === "autoops_fixed_maintenance_request" ||
      name === "connection_doctor" ||
      name === "connection_overview" ||
      name === "fleet_overview" ||
      name === "list_devices" ||
      name === "render_codebridge_status"
    );
  }
  return false;
}

export function resolveMcpToolsets(reqUrl, headers = {}) {
  const parsed = new URL(reqUrl || "/mcp", "http://localhost");
  const queryValue =
    parsed.searchParams.get("profile") ?? parsed.searchParams.get("toolsets");
  const headerValue =
    headers["x-mcp-toolsets"] ?? headers["X-MCP-Toolsets"] ?? null;
  const keys = [...parsed.searchParams.keys()];
  if (
    keys.length > 1 ||
    keys.some((k) => k !== "profile" && k !== "toolsets") ||
    (queryValue !== null && headerValue !== null) ||
    queryValue === "" ||
    headerValue === ""
  )
    return { ok: false, error: "INVALID_MCP_PROFILE" };
  const raw = queryValue ?? headerValue;
  if (raw === null || raw === "") {
    return { ok: true, profiles: ["full"], cacheKey: "full" };
  }
  if (
    typeof raw !== "string" ||
    raw.length > 128 ||
    raw.split(",").some((item) => !item.trim())
  ) {
    return { ok: false, error: "INVALID_MCP_PROFILE" };
  }
  const tokens = raw
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0 || tokens.length > 6) {
    return { ok: false, error: "INVALID_MCP_PROFILE" };
  }
  for (const token of tokens) {
    if (!ALLOWED_PROFILES.has(token)) {
      return { ok: false, error: "INVALID_MCP_PROFILE", invalid: token };
    }
  }
  const unique = [...new Set(tokens)].sort();
  if (unique.includes("full") && unique.length > 1)
    return { ok: false, error: "INVALID_MCP_PROFILE" };
  return {
    ok: true,
    profiles: unique,
    cacheKey: unique.join(","),
  };
}

export function filterToolsByProfiles(tools, profiles) {
  if (!Array.isArray(profiles) || profiles.includes("full")) return tools;
  return tools.filter((item) =>
    profiles.some((profile) => matchesProfile(item.name, profile)),
  );
}

export function toolAnnotationsFor(name, definition) {
  const isRead = definition.access === "read";
  return {
    title: definition.title,
    readOnlyHint: isRead,
    destructiveHint: !isRead && !NON_DESTRUCTIVE_MUTATION_TOOLS.has(name),
    idempotentHint: isRead || IDEMPOTENT_MUTATION_TOOLS.has(name),
    openWorldHint: name === "run_quality_gate" || name.startsWith("github_"),
  };
}

export function resolveWorkspaceDefaults(args, defaults = null) {
  if (!args || typeof args !== "object" || !defaults) return args;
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
  if (
    typeof next.project === "string" &&
    defaults.aliases &&
    Object.hasOwn(defaults.aliases, next.project.toLowerCase())
  ) {
    const mapped = defaults.aliases[next.project.toLowerCase()];
    if (mapped?.project) next.project = mapped.project;
    if (!args.device && mapped?.device) next.device = mapped.device;
  }
  return next;
}
