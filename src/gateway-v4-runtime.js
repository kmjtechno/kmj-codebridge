import { applyActionTriggerDescription } from "./mcp-profile-cache.js";

const EXTRA_HINTS = Object.freeze({
  skill_recommendations:
    "Use this when a coding task needs an engineering workflow. Include relevant paths or failure evidence. Recommendations do not authorize actions.",
  fast_read_batch:
    "Use this when up to eight independent read-only checks can share one request. Prefer compact results for status.",
  hyperspeed_plan:
    "Use this when planning parallel coding, review and QA tasks with dependencies and file conflicts. Simulation only, no execution.",
  multi_chat_sync:
    "Use this when resuming work across chats or refreshing checkpoints, Git state and leases. Reuse the last revision for an unchanged response.",
});
import {
  CODEBRIDGE_MCP_INSTRUCTIONS,
  filterToolsByProfiles,
  resolveMcpToolsets,
  toolAnnotationsFor,
} from "./mcp-profiles.js";
import {
  formatConciseResponse,
  resolveWorkspaceTarget,
} from "./workspace-aliases.js";

export function buildV4ServerInitOptions(baseOptions = {}) {
  const next = { ...(baseOptions || {}) };
  if (
    typeof next.instructions !== "string" ||
    next.instructions.trim() === ""
  ) {
    next.instructions = CODEBRIDGE_MCP_INSTRUCTIONS;
  }
  return next;
}

export function resolveV4ToolCatalog({
  allTools = [],
  reqUrl = "/mcp",
  headers = {},
  agentSupportedTools = null,
  profileCache = null,
  applyAnnotations = false,
} = {}) {
  const resolved = resolveMcpToolsets(reqUrl, headers);
  if (!resolved.ok) {
    return {
      ok: false,
      error: resolved.error || "INVALID_MCP_PROFILE",
      profiles: [],
      tools: [],
      cacheHit: false,
    };
  }

  const profiles = resolved.profiles;
  const supportedSet =
    agentSupportedTools instanceof Set
      ? agentSupportedTools
      : Array.isArray(agentSupportedTools)
        ? new Set(agentSupportedTools)
        : null;

  const compute = () => {
    let list = filterToolsByProfiles(allTools, profiles);
    if (supportedSet) {
      list = list.filter((tool) => supportedSet.has(tool.name));
    }
    if (profiles.includes("engineering")) {
      list = list.map((tool) => {
        const hint = Object.hasOwn(EXTRA_HINTS, tool.name)
          ? EXTRA_HINTS[tool.name]
          : applyActionTriggerDescription(tool.name, null);
        if (!hint) return tool;
        return { ...tool, description: hint + " " + (tool.description ?? "") };
      });
    }
    if (applyAnnotations) {
      list = list.map((tool) => ({
        ...tool,
        annotations: tool.annotations || toolAnnotationsFor(tool.name, tool),
      }));
    }
    return list;
  };

  if (
    profileCache &&
    typeof profileCache.get === "function" &&
    typeof profileCache.set === "function"
  ) {
    const cacheKey = `${resolved.cacheKey}|${supportedSet ? JSON.stringify([...supportedSet].sort()) : "all"}|${applyAnnotations ? "ann" : "raw"}`;
    const cached = profileCache.get(cacheKey);
    if (cached && cached.source === allTools) {
      return { ok: true, profiles, tools: cached.tools, cacheHit: true };
    }
    const computed = compute();
    if (profileCache.size >= 64 && !profileCache.has(cacheKey))
      profileCache.delete(profileCache.keys().next().value);
    profileCache.set(cacheKey, { source: allTools, tools: computed });
    return { ok: true, profiles, tools: computed, cacheHit: false };
  }

  return { ok: true, profiles, tools: compute(), cacheHit: false };
}

export function applyV4WorkspaceDefaults(args, options = {}) {
  return resolveWorkspaceTarget(args, options);
}

export function formatV4ToolResponse(payload, options = {}) {
  const mode = options.responseFormat || "detailed";
  const maxArrayItems =
    typeof options.maxArrayItems === "number" && options.maxArrayItems > 0
      ? options.maxArrayItems
      : 25;
  return formatConciseResponse(payload, mode, maxArrayItems);
}
