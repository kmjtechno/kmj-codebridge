# KMJ CodeBridge v4 — HyperSpeed & Zero-Mention Auto-Routing Blueprint

> **Current status (`28122026` IST):** Historical blueprint preserved for traceability. Live `main` is `8821840d789013e09cd9a37f1ee013ff4a894379` (version `5.0.0`, PR #1760 adding the 20-tool `engineering` profile and PR #1761 retiring 14 numbered publish workflows). For the current profile table, retired endpoints, and live device limits, see `docs/CAPABILITY-MATRIX.md`.

This document records the Mission Control blueprint (`codebridge-v4-hyperspeed-zero-mention-20261226`) for upgrading KMJ CodeBridge into the fastest, most reliable, smartest, and easiest-to-use MCP coding bridge—with zero-mention automatic tool invocation across ChatGPT, Claude, Gemini, Cursor, Windsurf, and VS Code Copilot.

## P0 — Zero-Mention Auto-Invocation & Catalog Slimming

1. **MCP `InitializeResult.instructions`**: Pass `CODEBRIDGE_MCP_INSTRUCTIONS` from `src/mcp-profiles.js` to `new McpServer(serverInfo, { instructions })` in `src/gateway.js`.
2. **Curated Static Toolset Profiles**: Support `/mcp?profile=core|engineering|github|autopilot|ops|active|full`, `/mcp?toolsets=core,github`, and the `X-MCP-Toolsets` header.
   - `core` exposes **16 high-frequency coding tools**, staying under Cursor's 40-tool ceiling, Windsurf's 100-tool cap, and VS Code Copilot's 128-tool cap while cutting upfront schema token overhead by >85%.
   - `engineering` (PR #1760) exposes **20 tools** (`core` + `fast_read_batch`, `hyperspeed_plan`, `multi_chat_sync`, `skill_recommendations`).
   - Retired stub tools (5) and one-off PR verifier tools (6) are excluded from `core`, `engineering`, `github`, `autopilot`, `ops`, and `active` profiles.
   - `full` remains the default on bare `/mcp` for 100% backward compatibility.
3. **Accurate 4-Hint `ToolAnnotations`**: Use `toolAnnotationsFor()` so non-destructive additive writes (`autopilot_enqueue`, `chat_lane_reserve`, `compact_session_save`, `mission_compile`, `hyperindex_build`, `browser_qa_start`) set `destructiveHint: false`, eliminating confirmation fatigue.
4. **Action-Trigger Core Descriptions**: Lead core tool descriptions with `"Use this when..."` triggers (duplicated outside `InitializeResult.instructions` for hosts such as claude.ai/Claude Desktop that drop server instructions).

## P1 — Speed, Default Workspace & Repo Hygiene

1. **Default Active Workspace & Aliases**: Wire `resolveWorkspaceDefaults()` so core tools resolve omitted `device` / `project` from user defaults and project aliases (e.g., `main-platform` -> `kmj-elite-main-platform/kmj-main-platform`).
2. **Unified Core Facades & Concise Output**: Consolidate overlapping file reads (5 -> 1), edits (4 -> 1), and status/context calls (10 -> 2) with `response_format: "concise"` default.
3. **Workflow & Fleet Hygiene**: Unify numbered `publish-signed-stable*.yml` workflows into one reusable parameterized workflow (**14 numbered workflows retired in PR #1761**), add concurrency guards across remaining CI workflows, refresh `CLAUDE.md`, and prune retired `google-vps` grants.

## P2 — Semantic Intelligence & Zero-Friction Memory

1. **Tree-sitter + PageRank `repo_map` & Optional LSP**: Upgrade `src/repo-intelligence.js` beyond regex `bounded-lexical-v1` to AST symbol maps and optional local LSP definitions/references/diagnostics.
2. **Auto-Lint Feedback & Lifecycle-Hook Continuity**: Return post-edit lint/typecheck diagnostics automatically and update lane continuity on edit/test/commit hooks without manual checkpoint prompts.

## P3 — MCP `2026-07-28` SDK v2 & 60-Second Onboarding

1. **Stateless Streamable HTTP & Modular `src/tools/`**: Upgrade `@modelcontextprotocol/sdk` to v2 (`Mcp-Method`/`Mcp-Name` header routing, `ttlMs`/`cacheScope` cache hints, CIMD OAuth 2.1, Tasks extension) and split `src/tools.js` into domain modules.
2. **One-Command Multi-Client Installer**: Ship `npx @kmjtechno/codebridge setup` + `doctor` to auto-configure Claude Code, Codex, Cursor, Windsurf, and Gemini CLI on `/mcp?profile=core`.
