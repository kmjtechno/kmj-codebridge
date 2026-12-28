#!/usr/bin/env node
// Single-command multi-client MCP setup & doctor for KMJ CodeBridge v4.
// Configures Claude Code, Cursor, Windsurf, Codex, and Gemini CLI with the
// curated /mcp?profile=core endpoint while preserving existing MCP servers.

import { validateEndpoint } from "./package-common.js";
import { ALLOWED_PROFILES } from "../src/mcp-profiles.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_GATEWAY_URL = "https://kmjtechno.com/mcp";

export const SUPPORTED_CLIENTS = Object.freeze({
  claude: {
    label: "Claude Code",
    relativePath: ".claude.json",
    rootKey: "mcpServers",
    transportType: "http",
  },
  cursor: {
    label: "Cursor",
    relativePath: path.join(".cursor", "mcp.json"),
    rootKey: "mcpServers",
    transportType: "http",
  },
  windsurf: {
    label: "Windsurf",
    relativePath: path.join(".codeium", "windsurf", "mcp_config.json"),
    rootKey: "mcpServers",
    transportType: "http",
  },
  gemini: {
    label: "Gemini CLI",
    relativePath: path.join(".gemini", "settings.json"),
    rootKey: "mcpServers",
    transportType: "http",
  },
  codex: {
    label: "OpenAI Codex CLI",
    relativePath: path.join(".codex", "mcp.json"),
    rootKey: "mcpServers",
    transportType: "http",
  },
});

export function buildProfileUrl(
  baseUrl = DEFAULT_GATEWAY_URL,
  profile = "core",
) {
  if (!ALLOWED_PROFILES.has(profile)) throw Error("INVALID_MCP_PROFILE");
  const url = validateEndpoint(baseUrl);
  if (profile && profile !== "full") {
    url.searchParams.set("profile", profile);
  }
  return url.toString();
}

export function buildClientConfigEntry(client, options = {}) {
  const spec = Object.hasOwn(SUPPORTED_CLIENTS, client)
    ? SUPPORTED_CLIENTS[client]
    : null;
  if (!spec) {
    throw new Error(`Unsupported client: ${client}`);
  }
  const endpoint = buildProfileUrl(
    options.url || DEFAULT_GATEWAY_URL,
    options.profile || "core",
  );
  if (client === "gemini") return { httpUrl: endpoint };
  if (client === "windsurf") return { serverUrl: endpoint };
  if (client === "cursor") return { url: endpoint };
  return {
    type: spec.transportType,
    url: endpoint,
  };
}

export function mergeJsonMcpConfig(
  existingObj,
  client,
  entry,
  serverName = "kmj-codebridge",
) {
  const spec = Object.hasOwn(SUPPORTED_CLIENTS, client)
    ? SUPPORTED_CLIENTS[client]
    : null;
  const base =
    existingObj &&
    typeof existingObj === "object" &&
    !Array.isArray(existingObj)
      ? { ...existingObj }
      : {};
  const currentServers =
    base[spec.rootKey] &&
    typeof base[spec.rootKey] === "object" &&
    !Array.isArray(base[spec.rootKey])
      ? { ...base[spec.rootKey] }
      : {};
  currentServers[serverName] = entry;
  base[spec.rootKey] = currentServers;
  return base;
}

export function runSetup(options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const apply = options.apply === true;
  const profile = options.profile || "core";
  const url = options.url || DEFAULT_GATEWAY_URL;
  const clients =
    !options.client || options.client === "all"
      ? Object.keys(SUPPORTED_CLIENTS)
      : [options.client];

  const results = [];
  for (const client of clients) {
    const spec = Object.hasOwn(SUPPORTED_CLIENTS, client)
      ? SUPPORTED_CLIENTS[client]
      : null;
    if (!spec) {
      throw new Error(`Unsupported client: ${client}`);
    }
    if (client === "codex") {
      const endpoint = buildProfileUrl(url, profile);
      results.push({
        client,
        label: spec.label,
        applied: false,
        endpoint,
        action: "USE_CODEX_CLI",
        args: ["mcp", "add", "kmj-codebridge", "--url", endpoint],
      });
      continue;
    }
    const configPath = path.join(homeDir, spec.relativePath);
    let existing = {};
    let existed = false;
    if (fs.existsSync(configPath)) {
      existed = true;
      existing = JSON.parse(fs.readFileSync(configPath, "utf8"));
    }
    const entry = buildClientConfigEntry(client, { url, profile });
    const merged = mergeJsonMcpConfig(existing, client, entry);
    if (apply) {
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(
        configPath,
        `${JSON.stringify(merged, null, 2)}\n`,
        "utf8",
      );
    }
    results.push({
      client,
      label: spec.label,
      configPath,
      existed,
      applied: apply,
      endpoint: entry.url ?? entry.httpUrl ?? entry.serverUrl,
    });
  }
  return results;
}

function parseCliArgs(argv) {
  const out = {
    client: "all",
    profile: "core",
    url: DEFAULT_GATEWAY_URL,
    apply: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--apply") out.apply = true;
    else if (arg === "--dry-run") out.apply = false;
    else if (arg === "--client" && argv[i + 1]) out.client = argv[++i];
    else if (arg === "--profile" && argv[i + 1]) out.profile = argv[++i];
    else if (arg === "--url" && argv[i + 1]) out.url = argv[++i];
  }
  return out;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const opts = parseCliArgs(process.argv.slice(2));
  const results = runSetup(opts);
  process.stdout.write(
    `${JSON.stringify({ ok: true, mode: opts.apply ? "apply" : "dry-run", results }, null, 2)}\n`,
  );
}
