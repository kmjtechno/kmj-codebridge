const DEFAULT_GATEWAY = "https://codebridge.kmjtechno.com";

export function buildWebMcpToolDescriptors(gatewayUrl = DEFAULT_GATEWAY) {
  const base = gatewayUrl.replace(/\/+$/, "");
  return [
    {
      name: "kmj_codebridge_connect_status",
      description:
        "Inspect KMJ CodeBridge gateway health, MCP endpoint URL, and OAuth 2.1 browser-client readiness.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: async () => {
        const res = await fetch(`${base}/api/v5/connect-status`, {
          credentials: "omit",
        });
        if (!res.ok) {
          throw new Error(`CODEBRIDGE_STATUS_HTTP_${res.status}`);
        }
        return res.json();
      },
    },
  ];
}

export function registerWebMcpBridge(
  modelContext = globalThis.navigator?.modelContext,
  gatewayUrl = DEFAULT_GATEWAY,
) {
  if (!modelContext || typeof modelContext.registerTool !== "function") {
    return { registered: false, reason: "webmcp_unavailable", count: 0 };
  }
  const tools = buildWebMcpToolDescriptors(gatewayUrl);
  for (const tool of tools) {
    modelContext.registerTool(tool);
  }
  return { registered: true, count: tools.length };
}

if (typeof globalThis.navigator !== "undefined") {
  registerWebMcpBridge();
}
