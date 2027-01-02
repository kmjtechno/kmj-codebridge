# KMJ-elite Hyperspeed Engineering Factory Roadmap

Additive, zero-additional-cost architecture for transforming the underutilized `KMJ-elite` Linux server into a 12-core cgroup-isolated autonomous engineering factory for the KMJ TECHNO ecosystem (`kmj-codebridge`, `kmj-main-platform`, `kmj-kristi`, `kmj-mail-engine`, `kmj-cloudos`, `kmj-omnidesk`, `kmj-calibration-studio`, `kmj-cinecore`).

## Live Baseline (`2027-01-02`)

- **Host**: `KMJ-elite` (`linux` `x64`, Node `v24.21.0`)
- **CPU**: 16 vCPUs, 1-min load average `0.17` (`1.06%` utilized — `98.9%` idle)
- **RAM**: `30.38 GiB` total, `24.24 GiB` free (`79.8%` free)
- **Disk**: `1.008 TiB` total, `758.9 GiB` free (`75.3%` free)
- **Fleet Backlog**: `419` queued / `279` waiting tasks across 9 projects; 3 co-located agents (`kmj-kristi`, `kmj-mail-engine`, `kmj-cloudos`) throttled to `1` slot each; 8 of 9 agents on stale release markers.

## Systemd cgroup v2 Isolation Templates

Protect live production (`Main Platform Nginx/PHP-FPM`, `Kristi AI`, `Postfix`, `Root Supervisor`) inside `prod.slice` while capping dev/CI bursts inside `ci.slice` and `qa-browser.slice`:

```ini
# /etc/systemd/system/prod.slice
[Slice]
CPUAccounting=yes
MemoryAccounting=yes
IOAccounting=yes
CPUWeight=1000
IOWeight=1000
MemoryLow=8G
```

```ini
# /etc/systemd/system/ci.slice
[Slice]
CPUAccounting=yes
MemoryAccounting=yes
IOAccounting=yes
CPUWeight=50
IOWeight=50
CPUQuota=1200%
CPUQuotaPeriodSec=10ms
MemoryHigh=12G
MemoryMax=16G
TasksMax=4096
```

```ini
# /etc/systemd/system/qa-browser.slice
[Slice]
Slice=ci.slice
CPUQuota=600%
MemoryHigh=5G
MemoryMax=6G
```

## 3-Tier Hybrid AI Routing & Private-Code ZDR Policy

- **Tier 0 (Deterministic, $0, <1s)**: Tree-sitter AST repo-map (`<= 14` compact MCP tools to avoid `11.5k`-token schema bloat), native `ripgrep`, `Oxlint`, `Biome`, `Ruff`, `node --test --test-concurrency=8`, `ParaTest`.
- **Tier 1A (Local CPU, $0, 100% Private)**: `llama-server --flash-attn on -ctk q8_0 -ctv q8_0` strictly for `1.7B–4B` dense (`15–30 tok/s`) or `30B-A3B` MoE (`Q4_0`, ~3B active params). **Never** run dense `8B–32B` models on CPU-only (DRAM-bandwidth trap: `3.5–10 tok/s`).
- **Tier 1B (Free Cloud, $0, Public/OSS Only)**: Groq Free (`10 RPM`, opt-in ZDR toggle), OpenRouter `:free` (`1,000 RPD` with `$10` credit), Gemini Free (`5–15 RPM`, trains on input — **forbidden for private KMJ code**).
- **Tier 2A (Private Frontier, ZDR + Prompt Caching)**: OpenRouter `provider.zdr: true`, Mistral Codestral/Devstral ZDR, or Gemini Paid Tier 1 (`41–90%` caching discount).
- **Tier 2B (Public Heavy, Cached)**: DeepSeek V4.1-Flash (`$0.003–$0.006/M` cached off-peak/peak) or Cerebras Dev (always set explicit `max_completion_tokens`). Note: GitHub Models was retired July 30, 2026.

## 4-Phase Execution Plan

1. **Phase 1 (Days 1–3) — Isolation & Slot Unlock**: Install `prod.slice` + `ci.slice` + `qa-browser.slice`, raise `kmj-kristi` / `kmj-mail-engine` / `kmj-cloudos` from `1 -> 4` slots, sync all stale fleet agents to latest `main`.
2. **Phase 2 (Days 4–10) — Pre-Warmed Worktree Pool & Local Pre-PR Gate**: Run `4–6` heavy or `8` light worktree lanes + `2–3` warm spares with disjoint path leases, `/proc` zombie reaping (`SIGINT -> 5s -> SIGKILL`), `MAX_ITERATIONS=3` self-healing CI cap, `pnpm` store, `Oxlint`/`Biome`, `node:test`, and `ParaTest`.
3. **Phase 3 (Days 11–21) — Hybrid AI Router & Compact Context**: Benchmark `Qwen3 4B` and `Qwen3-Coder-30B-A3B Q4_0` on `KMJ-elite`; wire `src/hyperspeed-pool-and-guard.js` into ModelFabric & Autopilot workers with ZDR enforcement.
4. **Phase 4 (Days 22–30) — Split QA Farm & Private Ephemeral CI**: Run Lightpanda 1.0 (`20–40` DOM smoke sessions) + `BrowserCdpSessionOrchestrator` (`4–6` headless Chromium `--remote-debugging-pipe` tabs) inside `qa-browser.slice`; keep public repos strictly on GitHub-hosted runners.

## Implementation Module

- `src/hyperspeed-pool-and-guard.js` + `tests/hyperspeed-pool-and-guard.test.js`: Zero-dependency hardware-aware worker budgeter, systemd slice renderer, pre-warmed worktree pool with disjoint path lease locking & stale reaping, 3-tier ZDR-safe hybrid AI router, and split Lightpanda/Chromium QA budgeter.
