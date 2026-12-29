# KMJ CodeBridge Capability Matrix

**Synced snapshot:** `29122026` (IST) against `main` `2f186c2dfbeff800773ddd0c0afd75b7ae8df2e2` (after PR #1778 and PR #1779).
**Source of truth:** `src/mcp-profiles.js` (profiles, retired tools, one-off PR tools, annotations).

## Curated MCP profiles

| Profile       | Selector                       | Purpose                                                                                                                                                                               | Notes                                    |
| ------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `core`        | `?profile=core`                | 16 high-frequency repository, editing, and test tools                                                                                                                                 | Excludes retired and one-off PR tools    |
| `engineering` | `?profile=engineering`         | `core` plus `fast_read_batch`, `hyperspeed_plan`, `multi_chat_sync`, `skill_recommendations` (20 tools)                                                                               | Added in PR #1760                        |
| `github`      | `?profile=github`              | `github_*` plus `list_devices`, `fleet_overview`                                                                                                                                      | Excludes retired and one-off PR tools    |
| `autopilot`   | `?profile=autopilot`           | `autopilot_*`, `mission_*`, `worktree_lane_*`, `chat_*`, `compact_*`, `coordination_*`, `list_devices`, `fleet_overview`                                                              | Excludes retired and one-off PR tools    |
| `ops`         | `?profile=ops`                 | `supervisor_*`, `browser_*`, `audit_*`, `autoops_fixed_maintenance_request`, `connection_doctor`, `connection_overview`, `fleet_overview`, `list_devices`, `render_codebridge_status` | Excludes retired and one-off PR tools    |
| `active`      | `?profile=active`              | All active tools excluding `supervisor_main_platform_*`, retired endpoints, and one-off PR tools                                                                                      | Isolates Main Platform-specific controls |
| `full`        | bare `/mcp` or `?profile=full` | Complete compatibility catalog                                                                                                                                                        | Default for backward compatibility       |

Profiles can also be combined via `?toolsets=core,github` or the `X-MCP-Toolsets` header (never both at once).

## Retired compatibility endpoints (ModelFabric-only runtime)

These 5 tools are listed in `RETIRED_TOOLS` in `src/mcp-profiles.js`, excluded from all curated profiles, and return retired responses at runtime:

- `autopilot_local_draft`
- `freellmapi_generate`
- `freellmapi_status`
- `local_model_generate`
- `local_model_status`

See `docs/NATIVE-MODELFABRIC-CODING.md` for the active ModelFabric route and `docs/FREELLMAPI-LOCAL-DEVELOPMENT.md` for historical context.

## Legacy one-off PR verifier tools

These 6 tools are listed in `ONEOFF_PR_TOOLS` in `src/mcp-profiles.js` and excluded from all curated profiles:

- `supervisor_private_pr322_ci_start` / `supervisor_private_pr322_ci_status`
- `supervisor_private_pr337_ci_start` / `supervisor_private_pr337_ci_status`
- `supervisor_private_pr419_ci_start` / `supervisor_private_pr419_ci_status`

## Workflow and release hygiene

- **PR #1779** (`2f186c2dfbeff800773ddd0c0afd75b7ae8df2e2`) updated `DEFAULT_UPDATE_FEED_URL` in `src/v5-updater.js` to `https://kmjtechno.com/codebridge/releases/stable/latest/release-manifest.json`.
- **PR #1778** (`ad9d7c64b3403759dee9040bc18b8df9385e94a0`) published owner-signed stable `seq 175` (`345f69c84a65b83c82fe3bb51c10aff776d61066`).
- **PR #1761** (`0ce467482d1bbf1cfbba1fd77142bc67179f7fa1`) retired 14 sequence-specific publish workflows while preserving historical pin tests.
- **PR #1760** (`8821840d789013e09cd9a37f1ee013ff4a894379`) added multilingual routing, the `engineering` 20-tool profile, and scoped HTTP catalog support.
- `elite_fast_release.py` remains frozen by historical self-SHA pin tests (PR #1762 closed cleanly).

## Live runtime snapshots (`28122026` IST)

| Surface                  | Device                                      | Verified state                                                                                        |
| ------------------------ | ------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `worktree_lane_status`   | `kmj-codebridge-elite`                      | `limit: 8`, `lanes: []`                                                                               |
| `worktree_lane_status`   | `kmj-kmj-codebridge-desktop-5fvjmet` (P520) | `limit: 4`, 4 preserved lanes (`3` dirty, `1` clean)                                                  |
| `model_inventory`        | `kmj-codebridge-elite`                      | `configured: 0`, `models: []`, `costProof: NOT_PROVEN`                                                |
| `browser_runtime_status` | `kmj-codebridge-elite`                      | `chromium_cdp` and `moli 1.1.18` installed (`launchVerified: false`); `browsentic_mcp 0.9.0` disabled |
| `hyperindex_status`      | `kmj-codebridge-elite`                      | `state: present_unverified`, `51490816` bytes, `integrityVerified: false`                             |

**Known static doc drift (pending local checkout edit):** `src/tools.js:1272` still describes `worktree_lane_status` as `"List at most four detached..."` even though live Elite reports `limit: 8`. `src/tools.js` (`265,621` bytes) exceeds the `256 KiB` remote single-file GitHub API update limit and must be updated via an isolated local checkout PR.

## Owner-gated roadmap boundaries

- **Zero additional cost:** verified-free cloud only; local LLM and paid fallback remain OFF.
- **P0-01 (`seq 175`):** **DONE** — signed on P520 (`kmj-release-2026`), published at `https://kmjtechno.com/codebridge/releases/stable/latest/` (`HTTP/2 200`), and live `KMJ-elite` MCP gateway promoted to `seq 175` (`345f69c84a65b83c82fe3bb51c10aff776d61066`, `MainPID=42632`).
- **P0-02 (Windows P520):** keep all 4 P520 worktrees untouched; disposable second-PC update/rollback test pending.
- **P0-03 (ModelFabric fixture):** **DONE** — `agent.json` synced to `modelfabric-auto` (`FREE_ADMISSION_VERIFIED_AT_CHECK`).
- **P0-04 (Hindi/Hinglish eval):** **MEASURED LIVE** on P520 (`ad9d7c64`) via `node scripts/eval-multilingual-routing.mjs --check`: `38/40` exact (`recall=1`, `precision=0.9649`, `wrongWrites=0`), Hindi `8/8`, Hinglish `7/7`, Unrelated `8/8`, English `15/17`.
