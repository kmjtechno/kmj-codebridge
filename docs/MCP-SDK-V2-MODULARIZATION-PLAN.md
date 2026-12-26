# KMJ CodeBridge v4 — MCP SDK v2 & `src/tools.js` Modularization Plan

## 1. `@modelcontextprotocol/sdk` v2 (MCP `2026-07-28`) Migration Contract

| Capability  | Current (`v1.32.2`)                                     | Target (`v2` / MCP `2026-07-28`)                                                                         | Security & Compatibility Guard                                              |
| ----------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Transport   | `StreamableHTTPServerTransport` per-request `McpServer` | Stateless Streamable HTTP with profile-keyed server/list cache                                           | Bare `/mcp` stays `full` profile; `?profile=core` + `X-MCP-Toolsets` opt-in |
| Discovery   | 155 flat tools (`~72K+` tokens)                         | `<=20` core tools (`<8K` tokens) + `InitializeResult.instructions`                                       | Retired (5) and one-off PR (6) tools excluded from non-`full` profiles      |
| Annotations | Blanket `destructiveHint: access !== "read"`            | Exact 4-hint `toolAnnotationsFor` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) | Pinned in `tests/interop.test.js` contract suite                            |
| Auth        | Static OAuth / bearer                                   | CIMD OAuth 2.1 + exact redirect URI matching + atomic `invalid_grant` reset                              | Never bypass tenant/device/project grants or audience binding               |
| Long Jobs   | Polling `get_job_status`                                | Native MCP Tasks extension + progress notifications                                                      | Preserve bounded log redaction and slot limits                              |

## 2. `src/tools.js` (6,003 lines) Domain Split Blueprint

Split the monolithic `src/tools.js` into 6 cohesive, independently testable domain modules re-exported by a thin `src/tools.js` barrel:

1. `src/tools/core-files.js` — `read_file*`, `write_file*`, `edit_file*`, `search_code`, `project_tree`, `repo_map`, `repo_intelligence`
2. `src/tools/git-github.js` — `git_*`, `github_*`
3. `src/tools/autopilot-mission.js` — `autopilot_*`, `mission_*`, `chat_*`, `compact_*`, `coordination_*`, `worktree_lane_*`
4. `src/tools/supervisor-ops.js` — `supervisor_*`, `audit_*`, `autoops_*`, `connection_*`
5. `src/tools/browser-qa.js` — `browser_*`, `studio_desktop_evidence_image`
6. `src/tools/legacy-compat.js` — 5 retired stubs + 6 one-off PR tools (kept only in `full` profile for backward compatibility)

## 3. Owner Release Gate

Merging any modularization or SDK v2 PR updates `SOURCE` and `CI` only. Production gateway cutover and fleet rollout on `kmj-codebridge-elite` and `desktop-5fvjmet` remain gated on owner approval and `kmj-fast-release` signing.
