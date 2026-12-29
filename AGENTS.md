# KMJ CodeBridge — cross-client engineering entrypoint

This file is for coding agents and IDEs that support `AGENTS.md`. Keep `CLAUDE.md` compatibility, but use the latest explicit owner task and authenticated runtime evidence when older handoffs mention offline devices or superseded dates.

## Zero-mention routing and curated MCP profiles (v4)

- Whenever the user asks about their repositories, bugs, tests, builds, pull requests, CI failures, deployments, or servers, proactively invoke KMJ CodeBridge tools without waiting for the user to name CodeBridge.
- Prefer curated static profiles (`/mcp?profile=core` or header `X-MCP-Toolsets: core`) for everyday coding (`<=20` high-frequency tools, `<8K` schema tokens) and add `github`, `autopilot`, or `ops` only when needed. Bare `/mcp` remains `full` for backward compatibility.
- Active authorized fleet is `kmj-codebridge-elite` and `desktop-5fvjmet` (`google-vps` is retired). Always verify live online status via `list_devices` or `fleet_overview`.

## Mandatory Universal Release routing

For any request involving `release`, `deploy`, `sign`, `staging`,
`one-click`, `automatic update` or rollback, **read
[the official Universal Release start-here guide](docs/RELEASE-START-HERE.md)
first**. It is the cross-client navigation and evidence contract; the
installed owner-controlled Elite V3 controller and separately enrolled
project adapters remain the actual release authorities. In particular:

- A protected GitHub merge, green CI, a staging receipt or a default-off
  `release_request` is **SOURCE/REQUEST/STAGED**, never `LIVE_VERIFIED`.
- V3 automatic release is the reviewed signer and publisher path, not a
  general-purpose root shell, and must preserve current-head CI, independent
  approval, owner signing policy, signed sequence and live/rollback receipts.
- `release_one_click` is a **separately enrolled default-off** ingress; an ACK
  is not a signed deployment. The Release OS plan is read-only.
- No generic route exists for products without an independently enrolled
  adapter. Never replace an absent owner grant with a V1/V2 fallback, another
  VPS, manual signature, mutable URL or disabled test.
- Every update must distinguish `SOURCE_ONLY`, `REQUEST_ONLY`,
  `STAGED_ONLY`, `SIGNED`, `PUBLISHED`, `LIVE_VERIFIED` and `BLOCKED`,
  citing an exact SHA and current independent receipts. Never say new GitHub
  code is installed before the signed host release is verified.

## One-call resume, then scoped execution

1. Identify authorized devices/projects with `list_devices`, or use `fleet_overview` once for multi-repository work. A connected device and available job slot are **not** a running coding worker.
2. Open `chat_workspace_open({device,project,lane:"codebridge-24x7"})` for the CodeBridge owner mission, or the existing stable project lane. For unrelated parallel changes use separate scope-specific lanes, checkpoints and branches. Use `multi_chat_sync` with `ifNoneMatch` when polling.
3. Prefer the saved revisioned mission and checkpoint. Re-read `docs/specs/KMJ-CodeBridge-Roadmap.yaml` only when its version or authoritative SHA changed, or no durable mission exists. Compile once per version, never enqueue duplicate tasks.
4. Recheck actual task ownership, Git HEAD, CI and live permission evidence before acting. `autopilot_claim` is not an AI executor; all scheduled/opt-in workers require independent runtime verification.
5. Reserve overlapping file paths; use isolated worktrees and exact SHA-bound changes. Run the smallest relevant approved language toolchain profile, then full repository checks and PR CI. No raw shell privilege or unrestricted repository command from chat.
6. Save a sanitized checkpoint after each milestone using `compact_session_save` with expected revision and exact next action. Never claim that checkpoint contents independently prove delivery.

## Freshness and GitHub milestone sync

Follow [Status freshness](docs/STATUS-FRESHNESS.md) for every resumed lane,
status audit and completed milestone. Independently compare GitHub main,
Elite checkout and live signed runtime before acting; treat a stale checkpoint
or catalog as a navigation hint only. Publish sanitized evidence changes by
reviewed PR and save a revision-checked lane handoff. Never repeat a verified
PASS for the same unchanged evidence boundary, or use a documentation change
as a release approval. Keep owner worktrees and protected release gates intact.

## On-demand skills

- `.agents/skills/kmj-roadmap-memory/SKILL.md` — source-of-truth hierarchy, one-time mission compilation and fast cross-chat resume.
- `.agents/skills/kmj-multi-repo-hyperspeed/SKILL.md` — parallel project coordination, owner priority, locks, test evidence and cross-repo feature contracts.
- `.agents/skills/kmj-polyglot-execution/SKILL.md` — language/toolchain discovery and protected build/test profiles.
- `.agents/skills/kmj-openhands/SKILL.md` — optional OpenHands integration.

Read a skill only when relevant. Skill files are instructions, **not** proof that capabilities are installed, AI models are free, or background workers are running.

## Non-negotiable boundaries

- No paid inference, silent local inference fallback or confidential-source transfer to a cloud model without the separate verified owner-controlled authorizations. A zero-cost planning response is not billing proof.
- No bypass of tenant/device/project grants, safety review, branch protection, owner signing, Elite-only deployment, production release, or active owner pauses.
- Do not run `git reset --hard`, `git clean -fd`, force-push, delete owner files, or merge unreviewed changes.
- Every result should distinguish SOURCE, TEST, CI, AGENT_RUNTIME and PRODUCTION evidence, with current commit/PR and unresolved blockers.

See `docs/ENGINEERING-HYPERSPEED-AUDIT-20261123.md` and `docs/PERSISTENT-DEVELOPMENT-FLOW.md`.
