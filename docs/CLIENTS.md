# AI client support

KMJ CodeBridge is a vendor-neutral Model Context Protocol (MCP) server. Supported
clients use the same gateway, tool definitions, authentication, authorization,
licensing, policy, and audit boundaries.

```text
ChatGPT / Codex ─────────┐
Claude.ai / Claude Code ──┤
VS Code / Copilot ────────┤
Cursor / Cursor CLI ──────┼──► https://kmjtechno.com/mcp
Windsurf / JetBrains ─────┤        │ OAuth · policy · licensing
Gemini CLI ────────────────┤        ▼
Other MCP clients ─────────┘   outbound device agent
                                  ▼
                           authorized project
```

## Current hosted-client state

- **ChatGPT:** CodeBridge tools are callable from the current integration; the
  selected target device must still be online.
- **Claude Code:** a real OAuth login completed against
  `https://kmjtechno.com/mcp`; package validation is also enforced in CI.
- **Claude web:** a real custom-connector OAuth flow completed and CodeBridge tool
  permissions were discovered.
- **Claude Desktop, normal account mode:** uses the same hosted OAuth MCP
  resource; account connector sync depends on the Claude deployment/account.
- **Claude Desktop, third-party inference Gateway mode:** configure CodeBridge
  separately under Inference configuration → Connectors → Managed MCP servers.
  This path is now verified end-to-end: OAuth completed with a public PKCE
  client using an RFC 8252 loopback callback, then Claude inspected the
  authorized writable project through CodeBridge.
- **Codex CLI / IDE extension:** remote Streamable HTTP and OAuth are supported
  by the client; CodeBridge emits both CLI and `config.toml` setup templates.
- **VS Code / GitHub Copilot:** CodeBridge emits both VS Code `.vscode/mcp.json`
  and portable/Copilot MCP configuration formats.
- **Cursor IDE / Cursor CLI:** both use Cursor's `mcp.json` configuration; a
  credential-free remote-OAuth template is generated.
- **Windsurf:** CodeBridge emits Windsurf's required `serverUrl` remote-server
  shape instead of silently reusing another client's incompatible `url` key.
- **Gemini CLI:** CodeBridge emits the `httpUrl` Streamable HTTP form and relies
  on OAuth discovery. KMJ OAuth already supplies PKCE S256, dynamic client
  registration, RFC 9207 authorization-response `iss`, and RFC 9728 protected
  resource metadata.
- **JetBrains AI Assistant:** CodeBridge emits the documented remote HTTP
  `mcpServers.<name>.url` configuration.
- **Generic MCP clients:** Streamable HTTP interoperability is covered by the
  vendor-neutral CI contract.

Client-specific live UI behavior still depends on the client vendor and account
deployment. A generated configuration means the repository has an exact
client-format contract; it is not a claim that every vendor UI has been
independently smoke-tested on every release.

External directory approval is separate from technical connectivity.

## Shared contract

- `src/tools.js` is the canonical tool contract.
- `plugin/skills/codebridge/SKILL.md` is the canonical agent instruction source.
- OpenAI-specific MCP `_meta` extensions live in `src/client-extensions.js`;
  other MCP clients may ignore them.
- KMJ Main Platform remains the account, licensing, and commercial authority.
- Client choice never changes project scope or device authorization.

## Claude Code

### Hosted OAuth endpoint

The shortest direct setup is:

```sh
claude mcp add --transport http --scope user kmj-codebridge https://kmjtechno.com/mcp
```

Run `/mcp`, select `kmj-codebridge`, and complete browser authorization. No
static CodeBridge token belongs in the command or repository.

### Public KMJ plugin

The committed repository marketplace now points at the hosted OAuth endpoint and
contains no credential:

```sh
claude plugin marketplace add kmjtechno/kmj-codebridge
claude plugin install kmj-codebridge@kmj-techno
```

### Self-hosted gateway

Operators may generate an endpoint-specific OAuth package:

```sh
npm run package:claude -- https://YOUR-HOST/mcp
```

For a developer-only gateway that intentionally uses a static bearer credential:

```sh
export KMJ_CODEBRIDGE_TOKEN="$(cat /absolute/private-codebridge-config/client-token.txt)"
npm run package:claude -- https://YOUR-HOST/mcp --auth bearer-env
```

The generated package contains only the environment-variable reference, never the
credential itself.

## Claude web and Claude Desktop

The hosted resource is:

```text
https://kmjtechno.com/mcp
```

For Claude web or normal-account Desktop, add it as a custom remote connector and
complete OAuth. CodeBridge publishes the protected-resource metadata needed to
discover the authorization server. If the plugin's **Connect** control is disabled
or does nothing, use **Customize → Connectors → Add custom connector** with
`https://kmjtechno.com/mcp` instead. Account-level connector authentication is
not guaranteed to launch from the plugin page. Run the read-only
`npm run doctor:claude` to check public OAuth discovery before changing any
OAuth configuration or regenerating clients. No static token is required.

For Claude Desktop running a **third-party inference Gateway** such as a local
model router, account-level plugins/connectors may not be the active connector
source. Configure CodeBridge in:

```text
Inference configuration
→ Connectors
→ Managed MCP servers
→ Add server
→ Blank
```

Use:

```text
Transport: Streamable HTTP
URL: https://kmjtechno.com/mcp
OAuth: Auto-register (dynamic client registration)
```

Then choose **Sign in & test**, complete KMJ authorization, save, and apply the
deployment changes. Do not paste a device credential into this configuration.

If Claude returns `invalid_client` after this connector had previously registered
successfully, do not keep retrying the stale registration. Re-add the connector
and use a freshly registered public OAuth client. Claude Desktop managed MCP can
return to an RFC 8252 loopback URL such as
`http://127.0.0.1:<ephemeral-port>/callback`; CodeBridge accepts the changing
loopback port only when the registered loopback redirect otherwise matches.
Leave the client secret blank for this public PKCE client. Dynamic registration
remains the preferred path when the client correctly refreshes stale
registrations.

Claude Desktop's legacy local `claude_desktop_config.json` is not the path for
this hosted Streamable HTTP service.

## Project-local VS Code and Cursor setup

From a trusted local checkout, an operator can create the credential-free
connection in an existing, trusted project directory:

```sh
node scripts/client-config.js https://kmjtechno.com/mcp --format vscode-json --install-workspace .
node scripts/client-config.js https://kmjtechno.com/mcp --format cursor-json --install-workspace .
```

The first command creates `.vscode/mcp.json`; the second creates
`.cursor/mcp.json`. Neither modifies global settings, installs extensions,
starts the IDE, or grants project access. Existing matching configuration is
left byte-for-byte unchanged. Other existing files (including JSONC, broken
JSON, and different servers) require manual review rather than automatic
replacement or merging. Symlinked workspace/config directories and linked
existing configuration files are refused. The setup is intended for a local
operator-controlled directory, not adversarial or concurrently modified
filesystem trees. If exclusive creation is interrupted, inspect the file
before another attempt.

A `CREATED` or `ALREADY_CONFIGURED` receipt proves only the local configuration,
not an installed extension or a live MCP session. Complete the client's native
OAuth flow and use its authenticated tool interface to verify the device and
project. All other client template formats remain available without the
installation option.

## IDE OAuth sign-in troubleshooting

With the native Streamable HTTP setup at `https://kmjtechno.com/mcp`,
CodeBridge intentionally permits `initialize` and `tools/list` so clients can
discover its scoped tools without receiving credentials. Calling a protected
tool without a valid bearer token returns **HTTP 401** with a
`WWW-Authenticate: Bearer` challenge containing the protected-resource
metadata URL and least-privilege tool scope. A compliant MCP client can then
open KMJ Main Platform OAuth, obtain user consent, and retry the call.

Discovering tools or a server marked "Running" is **not** proof of a signed-in
account. In VS Code / Copilot Agent mode, invoke `list_devices` using the
registered MCP tool interface, **not** a raw `curl`, terminal, or plain HTTP
request: those have no client OAuth token. The first browser approval remains
user-controlled. If `401` persists after consent, inspect the client MCP OAuth
session and server output; never copy credentials into `mcp.json`.

The gateway keeps per-tool security metadata for clients that support OAuth
step-up, and still fails closed for invalid audience, expired tokens, missing
scopes, and unapproved tenant or project grants. This contract must pass
both generic MCP and hosted-client regression tests before deployment.

## OAuth expectations

The hosted flow uses:

- PKCE S256;
- OAuth authorization-server discovery;
- dynamic client registration where the client requires it;
- RFC 9728 protected-resource metadata;
- the MCP resource URL as access-token audience;
- scoped `codebridge:read`, `codebridge:write`, and
  `codebridge:execute` permissions;
- OIDC identity support in KMJ Main Platform for clients that request
  `openid`.

Main Platform source also contains user/device introspection and verifier-bound
device enrollment. Production configuration flags and live infrastructure still
determine whether a specific account/device is currently usable.

## Connector and plugin icon behavior (current Claude limitation)

KMJ CodeBridge ships exactly one locked icon (`assets/icon.png`, alongside
`assets/logo.png`) from `plugin/assets/`, copied byte-for-byte into every
generated client package by `scripts/package-common.js`. What each Claude
surface actually _displays_ for that asset is governed by Anthropic's own
client code, not by anything this repository can override, so this section
records current, confirmed behavior rather than assuming a fix is possible.

**Claude Code plugins.** `claude-plugin/.claude-plugin/plugin.json` sets
`icon: "./assets/icon.png"`. Per the
[plugin manifest reference](https://code.claude.com/docs/en/plugins-reference#directory-listing-fields),
this field is read only for the plugin's listing in Anthropic's own plugin
directory, if and when it is submitted there — "Claude Code doesn't read
it" at load time. There is currently no supported way to make Claude
Code's own `/plugin` panel or plugin list show a custom icon; it falls
back to a letter monogram or generic icon regardless of what a plugin
ships.

**Claude.ai / Claude Desktop custom connectors.** These do not reliably
read MCP `serverInfo`/`Implementation.icons` from the `initialize`
handshake — a confirmed, open gap with no ETA as of this writing
([anthropics/claude-ai-mcp#152](https://github.com/anthropics/claude-ai-mcp/issues/152),
[anthropics/claude-code#95558](https://github.com/anthropics/claude-code/issues/95558)).
Instead, Claude.ai can fall back to a favicon lookup against the **root
domain (eTLD+1) of the connector's URL** through Google's favicon service,
ignoring `/favicon.ico`, `serverInfo.icons` and OAuth `logo_uri` alike.

**What this means for a "wrong icon" report.** This repository commits no
hosted gateway domain — every doc here uses `YOUR-ACTUAL-HOST` because
operators self-host. So the icon Claude.ai shows for a custom-connector
add is strongly influenced by whatever favicon is served at the root
domain the operator points Claude at, which this repository cannot
control. If a gateway is reverse-proxied under the same root domain as
another site (for example the KMJ Main Platform), and that site's own
favicon is still a generic/default one, Claude.ai's lookup can surface
that icon — not anything CodeBridge configures. The Main Platform's own
favicon is out of scope for this phase of work and will be addressed
separately.

**Standards-compliant forward path.** The gateway advertises the existing
approved, commit-pinned CodeBridge PNG through MCP
`initialize.serverInfo.icons`. Registered tools and the public `tools/list`
catalog use distinct embedded PNG category glyphs with the approved logo as
fallback. An explicit validated public HTTPS `iconUrl` retains the existing
uniform branding override. Glyphs identify operations, not success.

ChatGPT and Claude may ignore MCP icons, cache earlier connector metadata, or
display a generic native approval icon. CodeBridge cannot restyle the host's
permission modal or add an `Always allow` control. After an approved gateway
deployment, visually re-test the host; refresh cached connector metadata only
via a supported client flow.

**Approval friction and latency.** An authorized `write_files_atomic` call
can change up to 50 SHA-256-guarded project files in one transaction. It may
reduce dozens of round trips to one tool call but **does not** bypass host
write approval or guarantee just one popup. For read-heavy chat workflows
prefer `fast_context`, `compact_work_brief` and `fast_read_batch`
over repeated large search/read/status calls. CodeBridge does not control
ChatGPT's native chat rendering speed, modal layout or service latency.

## ChatGPT

The OpenAI package is generated from the same canonical plugin source:

```sh
npm run package:plugin -- https://kmjtechno.com/mcp
```

The package contains the MCP resource URL and no user credential. Directory
review/approval remains an external publishing step and must not be confused
with a working private/developer connection.

## Native one-click VS Code setup (Windows, macOS, Linux)

VS Code supports an official MCP installation URI handler, so users can add
CodeBridge from a browser link without editing JSON, running `npx`, or
installing a native helper. Generate an installation link:

```sh
node scripts/client-config.js https://kmjtechno.com/mcp --format vscode-install-url
```

For VS Code Insiders:

```sh
node scripts/client-config.js https://kmjtechno.com/mcp --format vscode-insiders-install-url
```

The result is a `vscode:mcp/install?` (or `vscode-insiders:mcp/install?`)
URI with a percent-encoded **single server object** containing only
`name`, `type=http` and the verified HTTPS MCP endpoint. It does not contain
credentials, install packages, or grant CodeBridge access automatically. The
operating system must have the matching VS Code URI handler registered;
the browser/OS may ask the user to confirm opening VS Code, and VS Code may
ask them to trust the MCP server. KMJ browser OAuth consent is still required
when a protected tool is called. A working install dialog is **not** evidence
that OAuth or a remote device connection succeeded.

For older VS Code builds, blocked custom URI links or environments that do
not register the protocol handler, use the Windows setup below or the existing
`vscode-json` configuration generator on macOS/Linux.

Reference: [Microsoft's official MCP installation URL format](https://code.visualstudio.com/api/extension-guides/ai/mcp#_create-an-mcp-installation-url).

## One-click Windows VS Code / GitHub Copilot setup

For the standard Windows VS Code user profile, download
[`install-vscode-copilot.cmd`](../scripts/install-vscode-copilot.cmd) from this
repository and double-click it. The installer is a **single self-contained
file**; it does not download scripts, install npm wrappers, or require
administrator elevation.

The installer:

- Migrates the existing `kmj-codebridge` entry from the old `mcp-remote`
  stdio wrapper to native Streamable HTTP at
  `https://kmjtechno.com/mcp`.
- Preserves other MCP servers and JSON fields; refuses malformed JSON or
  symlinked configuration files rather than overwriting them.
- Makes a timestamped copy of the old configuration if it changes, then opens
  `%APPDATA%\\Code\\User\\mcp.json` in VS Code.
- Is safe to run repeatedly. It never stores credentials or bypasses OAuth
  approval.

When VS Code opens, select **Start** above the CodeBridge entry or run
**MCP: List Servers → kmj-codebridge → Start**. Complete KMJ OAuth in the
browser when asked. In Copilot Agent mode, select the registered CodeBridge
MCP tool `list_devices`; do not test with `curl` because a raw HTTP
request does not carry VS Code's OAuth session.

**Limits:** A configuration change and tool discovery are not proof of
authentication. The user must approve the browser sign-in, and authorized
device agents must be online before project operations succeed. For Copilot CLI
outside VS Code, use its separate `~/.copilot/mcp-config.json` format rather
than duplicating the same server across both client configuration stores.

## Universal IDE and CLI configuration generator

All generated hosted-client configs are credential-free. OAuth happens in the
client; never paste a long-lived bearer token into a repository config.

```sh
# Generic / portable
npm run client:config -- https://kmjtechno.com/mcp
npm run client:config -- https://kmjtechno.com/mcp --format mcp-json

# Claude
npm run client:config -- https://kmjtechno.com/mcp --format claude-json
npm run client:config -- https://kmjtechno.com/mcp --format claude-cli

# VS Code / GitHub Copilot
npm run client:config -- https://kmjtechno.com/mcp --format vscode-json
npm run client:config -- https://kmjtechno.com/mcp --format copilot-json
npm run client:config -- https://kmjtechno.com/mcp --format copilot-cli

# Cursor IDE + Cursor CLI
npm run client:config -- https://kmjtechno.com/mcp --format cursor-json

# Windsurf
npm run client:config -- https://kmjtechno.com/mcp --format windsurf-json

# Gemini CLI
npm run client:config -- https://kmjtechno.com/mcp --format gemini-json
npm run client:config -- https://kmjtechno.com/mcp --format gemini-cli

# JetBrains AI Assistant
npm run client:config -- https://kmjtechno.com/mcp --format jetbrains-json

# OpenAI Codex CLI + IDE extension
npm run client:config -- https://kmjtechno.com/mcp --format codex-toml
npm run client:config -- https://kmjtechno.com/mcp --format codex-cli
```

### Configuration locations

| Client                 | Recommended configuration                                                   |
| ---------------------- | --------------------------------------------------------------------------- |
| Claude Code            | `claude mcp add --transport http --scope user ...` or the KMJ Claude plugin |
| VS Code                | workspace `.vscode/mcp.json` or portable workspace `.mcp.json`              |
| GitHub Copilot CLI     | `~/.copilot/mcp-config.json` or `copilot mcp add`                           |
| Cursor IDE / CLI       | `.cursor/mcp.json` or `~/.cursor/mcp.json`                                  |
| Windsurf               | `~/.codeium/windsurf/mcp_config.json`                                       |
| Gemini CLI             | `~/.gemini/settings.json` or `gemini mcp add`                               |
| JetBrains AI Assistant | Settings → Tools → AI Assistant → Model Context Protocol                    |
| Codex CLI / IDE        | `~/.codex/config.toml`, project `.codex/config.toml`, or `codex mcp add`    |

For OAuth-capable clients, complete the browser login after adding the server.
Examples include `/mcp` in Claude/Gemini/Copilot where supported,
`cursor-agent mcp login kmj-codebridge` in Cursor CLI, and
`codex mcp login kmj-codebridge` in Codex.

A new client that supports Streamable HTTP and the configured OAuth flow should
not require a second filesystem, policy, licensing, or device implementation.

## Publishing

Anthropic and OpenAI public directory listings are reviewed by those platforms.
Repository packaging, local validation, and a successful private connection do
not imply approval, ranking, or publication.

## Gemini web and official desktop applications (2026)

Gemini CLI and Gemini Code Assist have supported remote MCP OAuth integration.
Consumer Gemini web **Gemini Spark** supports user-added custom MCP Connected
Apps only for eligible US personal accounts, and Google's native Windows/macOS
Gemini desktop apps do **not** have a universally verified custom MCP settings
surface. There is no supported CodeBridge silent install into those vendor apps.

For a current feature/eligibility matrix, safe credential-free one-click-style
Gemini CLI setup, and web onboarding steps, see [GEMINI-CLIENTS.md](GEMINI-CLIENTS.md).
