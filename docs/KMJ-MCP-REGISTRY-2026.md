# KMJ CodeBridge — 2026 GitHub MCP Registry & Ecosystem Runbook

Checklist to publish and maintain `io.github.kmjtechno/kmj-codebridge` in the official GitHub / Model Context Protocol Registry (`registry.modelcontextprotocol.io`) at **$0/month cost**:

## 1. Protocol Alignment (MCP 2026-07-28)

- **Transport**: Streamable HTTP (stateless core; HTTP+SSE deprecated).
- **Auth**: OAuth 2.1 + OIDC discovery with issuer validation (RFC 9207) and incremental scope consent.
- **Interactive UI**: Expose Mission Control status as a sandboxed `ui://` MCP App resource for chat-native rendering.
- **Async HITL Tasks**: Align long-running CodeBridge autopilot jobs with `tasks/get`, `tasks/update`, and `input_required` states.

## 2. Zero-Cost Registry Publishing Steps

1. Verify root `server.json` matches the `io.github.kmjtechno/kmj-codebridge` namespace and public GitHub repository ownership.
2. Run `mcp-publisher publish` from an authorized maintainer workstation.
3. Verify live listing:
   `https://registry.modelcontextprotocol.io/v0/servers?search=io.github.kmjtechno/kmj-codebridge`
4. Keep `concurrency:` (`cancel-in-progress: true` on non-deploy CI) and explicit `timeout-minutes` on all GitHub Actions workflows.
