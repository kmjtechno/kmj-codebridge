# KMJ CodeBridge v5 — 1-Click Setup & Browser AI Guide

## Connect an approved device

Use only a package with independent signed distribution evidence. The artifacts produced by the portable QA workflow are **STAGED_ONLY**. They cannot authorize installation. The existing [Universal Release V3 guide](RELEASE-START-HERE.md) governs approval, signing and deployment.

Keep the unpacked package in a permanent, private local folder outside your project. Open **Connect.cmd** on Windows, **Connect.command** on macOS or **Connect.sh** on Linux. Select one project directory. On a terminal, pass an absolute path to the launcher on Linux. The bundled Node runtime runs CodeBridge. Individual project build tools, including Git, may still need installation.

Approve the device and project in the browser. Initial personal enrollment requests read access only. CodeBridge checks the scoped grant and stores credentials separately from the project list. It registers the agent under your account with systemd, launchd or a Windows logon task. No system-wide service takeover or change of grants is implied. Confirm the active identity and a fresh authenticated RPC in the owner panel before declaring a device live.

## Existing trusted CLI

- `codebridge up <project>` attempts scoped enrollment and user startup. A missing enrollment API may leave browser access only. Do not interpret successful project configuration as a running agent.
- `codebridge up <project> --no-service` retains browser-only setup.
- `codebridge service status` reports OS registration. An existing unknown, inactive or managed registration needs its original repair route. Do not overwrite it.
- `codebridge doctor` checks local configuration and gateway availability.
- `codebridge update --check` queries the enrolled signed service. The request `codebridge update` can wake that fixed Linux updater only if allowed. Acknowledgement is not rollout evidence. Personal devices without an enrolled adapter need separate provisioning. Windows retains its guarded native transaction. macOS needs a verified native updater before unattended updates can be claimed.

## Update scheduling and acceptance

Enrolled Linux hosts may opt in locally with `KMJ_SIGNED_UPDATE_HINTS=1` after owner review. An authenticated HTTPS poll can carry a newer installed sequence in a header. A job response takes priority. At idle the agent may request only the fixed signed check. No key, command or download address is taken from the hint. Repeated receipts are coalesced. Failed requests use bounded backoff. The existing signed timer remains available. Do not install another timer.

The signed controller needs independent approval, expected channel, exact source and a verified health receipt. For a failed activation require a confirmed rollback heartbeat. Pilot clean setup and repeated setup, reboot, offline reconnect, active jobs, corrupted downloads and crash recovery separately on each OS. Record time to first hint and idle time to verified activation separately. No measured production latency is claimed.

## Connect Any Browser AI Chat

Open `https://kmjtechno.com/connect` and paste `https://kmjtechno.com/mcp?profile=core` into:

- **ChatGPT Web**: Settings -> Apps & Connectors -> Create -> paste Core MCP URL -> Sign in with OAuth 2.1.
- **Claude.ai Web**: Settings -> Connectors -> Add Custom Connector -> paste Core MCP URL -> Authorize.
- **Chrome WebMCP Companion**: Load `extensions/webmcp-bridge/` in Chrome for browser chats supporting `navigator.modelContext`.
