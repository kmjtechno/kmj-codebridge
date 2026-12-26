# KMJ CodeBridge — Claude engineering guide

You are working on a security-sensitive, customer-device MCP product. Follow existing repository policy, tests, PR conventions, and user authorization rules. **Do not interpret this document as permission to bypass security checks or to run unrestricted shell.**

## Active owner-priority mission (2026-12-26)

**KMJ CodeBridge v4 HyperSpeed & Zero-Mention Upgrade (P0–P3):** reduce default AI tool surface from 155 tools to a curated 16-tool `core` profile, enable zero-mention auto-routing via `InitializeResult.instructions` and positive action triggers, add server-side default workspace/alias resolution, upgrade repo intelligence with PageRank + post-edit feedback, and ship a single-command multi-client setup CLI while keeping bare `/mcp` (`full` profile) 100% backward compatible.

Read and follow the authoritative contracts:

- [docs/V4-HYPERSPEED-ZERO-MENTION-BLUEPRINT.md](docs/V4-HYPERSPEED-ZERO-MENTION-BLUEPRINT.md)
- [docs/MCP-SDK-V2-MODULARIZATION-PLAN.md](docs/MCP-SDK-V2-MODULARIZATION-PLAN.md)
- [docs/UNIVERSAL-LOCAL-DEVELOPMENT-ENGINE.md](docs/UNIVERSAL-LOCAL-DEVELOPMENT-ENGINE.md)

### Active fleet & retired hosts

- **Active devices:** `kmj-codebridge-elite` (Linux primary, 16 slots) and `kmj-kmj-codebridge-desktop-5fvjmet` (Windows desktop, 1 slot).
- **Retired:** `google-vps` is decommissioned — never target it or assume it is online.

### Zero-mention auto-routing rules

When the user asks to read, search, edit, test, review, check Git status/diff, or inspect CI/PRs in an authorized KMJ project, call the appropriate read-only KMJ CodeBridge tool directly without waiting for the user to say "use CodeBridge". Always verify device/project authorization first (`list_devices` / `chat_workspace_open`), preserve SHA-256 preconditions on every write, and keep production cutovers, GitHub merges without explicit permission, and `kmj-fast-release` signing strictly owner-gated.

**Persistent CodeBridge capability onboarding:** For a new CodeBridge-related
chat or a request to "resume / continue / use all features", use
`chat_workspace_open` with the authorized device/project and stable lane
`codebridge-24x7` (or the project's existing saved lane) before asking the
owner to repeat feature lists. Read its current `capabilities.liveCatalog`
when supported: this is a read-only, device-scoped policy inventory with
runtime/model/worker hints, **not** a grant or proof every listed tool works.
On an older gateway that does not expose this field or tool, fall back to
`policy_catalog`, `inspect_project`, `chat_continuity_read` and live
worker/model/updater status; save only a bounded sanitized handoff using
`chat_continuity_save` with revision precondition. Do not promise native
ChatGPT memory, access to past chats, live 24/7 inference, or unrestricted root
permissions from a catalog listing. Recheck protected operations on every
action, not just once per chat.

### Safety, cost and honesty

- Prefer native CodeBridge MCP tools: `inspect_project`, `project_environment`, `policy_catalog`, `git_status`, hash-precondition edits, `run_quality_gate`, `get_job_status`.
- All writes scoped to project, grants and expected SHA. Never reveal or persist API tokens in PRs/logs.
- Do not presume unrestricted shell, OS admin rights, external paid APIs, code-signing certificates, Docker, Android SDK or Mac/Xcode. Detect and report missing prerequisites.
- No paid CI upgrade, privileged service restart, unreviewed production deployment, DNS change, real payment, destructive reset or release publication solely because the owner approved engineering development.
- Do not falsify live device status, token usage, installer readiness, end-to-end GUI tests or release completion.
- Report each slice as `repo / PR / head SHA / device / exact commands or gate / test PASS/FAIL / CI / artifact hashes / blockers / next step`. Continue only while this session has tools and explicit authorization.

This is a project handoff, **not an instruction to autonomously spend money or bypass release approvals**.

### Merging pull requests (owner-approved 2026-11-08)

The owner approved Claude merging **its own** PRs in this repo so routine work does not wait on a human click. Bounded conditions, all required:

1. The PR was opened by Claude in this session, is not a draft, and is not a change to `CLAUDE.md`, `SECURITY.md`, branch protection, or any file that widens Claude's own permissions. Those are merged by the owner.
2. Immediately before merging, re-read every check run for the **exact head SHA**: all must be completed and successful (re-run a flaky failure and record it; never merge on a failing or pending check).
3. Signed-release metadata PRs (`releases/stable/**`, `publish-signed-stable*.yml`) merge only after the owner's own `Get-FileHash` of the signed manifest matched the bytes rebuilt in the PR. That owner signing step is the release approval.
4. Method: prefer `github_merge_pull_request` when the connector has write access; otherwise REST with the head pinned: `gh api -X PUT repos/<owner>/<repo>/pulls/<n>/merge -f sha=<head> -f merge_method=squash`. If the head moved, GitHub refuses it. GraphQL is unavailable in Claude Code sessions.
5. Never force-merge, never change branch protection or repository settings, never merge PRs authored by others without the owner, and never treat a merge as a deployment: publishing to the origin, config promotion and updater triggers stay owner-run.
6. Afterwards verify the merge commit on `main` and the result of any workflow it triggers; report both.
