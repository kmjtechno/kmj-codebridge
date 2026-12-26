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
    const cacheKey = `${resolved.cacheKey}|${supportedSet ? supportedSet.size : "all"}|${applyAnnotations ? "ann" : "raw"}`;
    const cached = profileCache.get(cacheKey);
    if (cached && cached.source === allTools) {
      return { ok: true, profiles, tools: cached.tools, cacheHit: true };
    }
    const computed = compute();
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
