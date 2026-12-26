# KMJ CodeBridge v5 — 1-Click Setup & Browser AI Guide

KMJ CodeBridge v5 collapses manual supervisor, token, and IDE JSON plumbing into a single CLI command and one HTTPS MCP endpoint (`https://codebridge.kmjtechno.com/mcp?profile=core`).

## 1. Install (No Admin / No Sudo Required)

- **Windows (PowerShell)**:
  ```powershell
  irm https://raw.githubusercontent.com/kmjtechno/kmj-codebridge/main/scripts/install-oneclick.ps1 | iex
  ```
- **macOS / Linux**:
  ```sh
  curl -fsSL https://raw.githubusercontent.com/kmjtechno/kmj-codebridge/main/scripts/install-oneclick.sh | sh
  ```
- **Direct via npx**:
  ```sh
  npx @kmjtechno/codebridge up
  ```

## 2. Pair Your Project Folder

```sh
cd /path/to/your-project
codebridge up
```

`codebridge up` opens your browser for RFC 8628 device-code sign-in, saves credentials in your OS Keychain / Windows DPAPI / `secret-tool`, enrolls the folder outside the repository root, and prints your live MCP endpoint.

## 3. Run Invisibly in the Background

```sh
codebridge service install
codebridge service status
codebridge doctor
```

Uses user-level `systemd --user` (Linux), `LaunchAgents` (macOS), or per-user `ONLOGON` Task Scheduler (Windows) with zero root/Admin UAC prompts.

## 4. Connect Any Browser AI Chat

Open `https://codebridge.kmjtechno.com/connect` and paste `https://codebridge.kmjtechno.com/mcp?profile=core` into:

- **ChatGPT Web**: Settings -> Apps & Connectors -> Create -> paste Core MCP URL -> Sign in with OAuth 2.1.
- **Claude.ai Web**: Settings -> Connectors -> Add Custom Connector -> paste Core MCP URL -> Authorize.
- **Chrome WebMCP Companion**: Load `extensions/webmcp-bridge/` in Chrome for browser chats supporting `navigator.modelContext`.
