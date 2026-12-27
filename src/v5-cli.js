#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createCredentialStore } from "./v5-credential-store.js";
import { runDeviceCodeLogin } from "./v5-device-auth.js";
import { createServiceManager } from "./v5-service-manager.js";
import { DEFAULT_UPDATE_FEED_URL, runSelfUpdate } from "./v5-updater.js";

const DEFAULT_GATEWAY_URL = "https://kmjtechno.com";
const DEFAULT_PROFILE = "core";

function sanitizeProjectId(dirPath) {
  const base = path.basename(path.resolve(dirPath)) || "project";
  return (
    base
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "project"
  );
}

export function defaultConfigPath(homeDir = os.homedir()) {
  return path.join(homeDir, ".config", "kmj-codebridge", "agent.json");
}

function isInsideDirectory(candidate, parentDir) {
  const rel = path.relative(path.resolve(parentDir), path.resolve(candidate));
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

function readAgentConfig(configPath, gatewayUrl) {
  if (!fs.existsSync(configPath)) {
    return {
      schemaVersion: 1,
      gatewayUrl,
      deviceId: `dev-${os
        .hostname()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .slice(0, 48)}`,
      projects: [],
    };
  }
  return JSON.parse(fs.readFileSync(configPath, "utf8"));
}

function writeAgentConfig(configPath, config) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
  const tmpPath = `${configPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(config, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tmpPath, configPath);
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(configPath, 0o600);
    } catch {
      // Best-effort mode lock.
    }
  }
}

export function enrollProjectFolder({
  dir = process.cwd(),
  name = null,
  configPath = defaultConfigPath(),
  gatewayUrl = DEFAULT_GATEWAY_URL,
} = {}) {
  const resolvedRoot = path.resolve(dir);
  if (
    !fs.existsSync(resolvedRoot) ||
    !fs.statSync(resolvedRoot).isDirectory()
  ) {
    throw new Error(`PROJECT_DIR_NOT_FOUND:${resolvedRoot}`);
  }
  if (isInsideDirectory(configPath, resolvedRoot)) {
    throw new Error("AGENT_CONFIG_INSIDE_PROJECT_FORBIDDEN");
  }
  const config = readAgentConfig(configPath, gatewayUrl);
  const projectId = sanitizeProjectId(name || resolvedRoot);
  const existing = (config.projects ?? []).find(
    (p) => path.resolve(p.root) === resolvedRoot || p.id === projectId,
  );
  if (existing) {
    existing.root = resolvedRoot;
  } else {
    config.projects = [
      ...(config.projects ?? []),
      { id: projectId, root: resolvedRoot },
    ];
  }
  writeAgentConfig(configPath, config);
  return {
    ok: true,
    projectId,
    root: resolvedRoot,
    configPath,
    totalProjects: config.projects.length,
  };
}

export async function runDoctor({
  gatewayUrl = DEFAULT_GATEWAY_URL,
  configPath = defaultConfigPath(),
  credentialStore = createCredentialStore(),
  fetchImpl = globalThis.fetch,
} = {}) {
  const checks = [];
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  checks.push({
    name: "node_runtime",
    ok: nodeMajor >= 18,
    detail: `Node ${process.versions.node}`,
  });

  const creds = credentialStore.load();
  checks.push({
    name: "credentials",
    ok: Boolean(creds.found),
    detail: creds.found
      ? `Stored in ${creds.backend}`
      : "Not logged in (run: codebridge login)",
  });

  const hasConfig = fs.existsSync(configPath);
  let projectCount = 0;
  if (hasConfig) {
    try {
      const cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
      projectCount = Array.isArray(cfg.projects) ? cfg.projects.length : 0;
    } catch {
      projectCount = -1;
    }
  }
  checks.push({
    name: "agent_config",
    ok: hasConfig && projectCount >= 0,
    detail: hasConfig
      ? `${configPath} (${projectCount} projects)`
      : "Not initialized (run: codebridge up)",
  });

  const base = gatewayUrl.replace(/\/+$/, "");
  try {
    let healthUrl = `${base}/api/v5/connect-status`;
    let healthRes = await fetchImpl(healthUrl);
    if (!healthRes.ok) {
      const fallbackUrl = `${base}/healthz`;
      const fallbackRes = await fetchImpl(fallbackUrl);
      if (fallbackRes.ok) {
        healthUrl = fallbackUrl;
        healthRes = fallbackRes;
      }
    }
    checks.push({
      name: "gateway_health",
      ok: healthRes.ok,
      detail: `${healthUrl} -> HTTP ${healthRes.status}`,
    });
  } catch (err) {
    checks.push({
      name: "gateway_health",
      ok: false,
      detail: `Unreachable (${err.message})`,
    });
  }

  try {
    const oauthRes = await fetchImpl(
      `${base}/.well-known/oauth-protected-resource/mcp`,
    );
    checks.push({
      name: "oauth_rfc9728",
      ok: oauthRes.ok,
      detail: `RFC 9728 metadata -> HTTP ${oauthRes.status}`,
    });
  } catch (err) {
    checks.push({
      name: "oauth_rfc9728",
      ok: false,
      detail: `Unreachable (${err.message})`,
    });
  }

  return {
    ok: checks.every((c) => c.ok),
    gatewayUrl: base,
    mcpUrl: `${base}/mcp?profile=${DEFAULT_PROFILE}`,
    checks,
  };
}

export function buildMcpEndpoint(
  gatewayUrl = DEFAULT_GATEWAY_URL,
  profile = DEFAULT_PROFILE,
) {
  const base = gatewayUrl.replace(/\/+$/, "");
  const safeProfile = profile === "full" ? "full" : "core";
  return `${base}/mcp?profile=${safeProfile}`;
}

export function defaultOpenBrowser(
  url,
  { platform = process.platform, spawnImpl = spawn } = {},
) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { opened: false, reason: "INVALID_URL" };
  }
  const allowed =
    parsed.protocol === "https:" ||
    (parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1"));
  if (!allowed) {
    return { opened: false, reason: "UNSAFE_URL" };
  }
  try {
    let child;
    if (platform === "win32") {
      child = spawnImpl("cmd", ["/c", "start", "", url], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
    } else if (platform === "darwin") {
      child = spawnImpl("open", [url], { detached: true, stdio: "ignore" });
    } else {
      child = spawnImpl("xdg-open", [url], { detached: true, stdio: "ignore" });
    }
    child?.unref?.();
    return { opened: true, platform };
  } catch (err) {
    return { opened: false, reason: err?.message ?? "SPAWN_FAILED" };
  }
}

export function defaultConnectClients({
  apply = true,
  endpoint = buildMcpEndpoint(),
  homeDir = os.homedir(),
} = {}) {
  const targets = [
    {
      client: "cursor",
      dir: path.join(homeDir, ".cursor"),
      file: path.join(homeDir, ".cursor", "mcp.json"),
    },
    {
      client: "windsurf",
      dir: path.join(homeDir, ".codeium", "windsurf"),
      file: path.join(homeDir, ".codeium", "windsurf", "mcp_config.json"),
    },
  ];
  const results = [];
  for (const target of targets) {
    if (!fs.existsSync(target.dir)) {
      results.push({
        client: target.client,
        status: "not_installed",
        path: target.file,
      });
      continue;
    }
    let existing = {};
    if (fs.existsSync(target.file)) {
      try {
        existing = JSON.parse(fs.readFileSync(target.file, "utf8"));
      } catch {
        results.push({
          client: target.client,
          status: "skipped_invalid_json",
          path: target.file,
        });
        continue;
      }
    }
    const next = {
      ...existing,
      mcpServers: {
        ...(existing.mcpServers ?? {}),
        "kmj-codebridge": { url: endpoint },
      },
    };
    if (apply) {
      const tmp = `${target.file}.tmp-${process.pid}`;
      fs.writeFileSync(
        tmp,
        `${JSON.stringify(next, null, 2)}
`,
        "utf8",
      );
      fs.renameSync(tmp, target.file);
    }
    results.push({
      client: target.client,
      status: apply ? "configured" : "dry_run",
      path: target.file,
    });
  }
  results.push({
    client: "claude-code",
    status: "command",
    command: `claude mcp add --transport http kmj-codebridge ${endpoint}`,
  });
  results.push({
    client: "codex",
    status: "command",
    command: `codex mcp add kmj-codebridge --url ${endpoint}`,
  });
  return results;
}

export async function runV5Cli(argv = process.argv.slice(2), deps = {}) {
  const command = argv[0] ?? "help";
  const gatewayUrl = deps.gatewayUrl ?? DEFAULT_GATEWAY_URL;
  const configPath = deps.configPath ?? defaultConfigPath(deps.homeDir);
  const credentialStore =
    deps.credentialStore ?? createCredentialStore({ homeDir: deps.homeDir });
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const log = deps.log ?? ((line) => console.log(line));

  if (command === "--help" || command === "-h" || command === "help") {
    const usage = [
      "KMJ CodeBridge v5 — 1-Click CLI",
      "",
      "Commands:",
      "  codebridge up [dir]        Sign in, enroll folder, configure AI clients",
      "  codebridge login           Browser OAuth device-code sign-in",
      "  codebridge add [dir]       Enroll a local project folder",
      "  codebridge connect         Configure Claude/Cursor/Windsurf/Gemini/Codex",
      "  codebridge doctor          Verify runtime, credentials, and gateway OAuth",
      "  codebridge service <cmd>   Manage background service (install|status|uninstall)",
      "  codebridge status          Show enrolled projects and live MCP endpoint",
      "  codebridge update [--check] [--feed <url>]  Check or apply signed self-update",
      "  codebridge logout          Remove stored credentials from OS keychain",
    ].join("\n");
    log(usage);
    return { ok: true, command: "help", usage };
  }

  if (command === "login") {
    const openBrowserFn =
      deps.openBrowser ??
      (deps.noOpenBrowser || deps.fetchImpl ? undefined : defaultOpenBrowser);
    const loginResult = await runDeviceCodeLogin({
      authBaseUrl: gatewayUrl,
      fetchImpl,
      openBrowser: openBrowserFn,
      onCode: (auth) => {
        const link = auth.verification_uri_complete || auth.verification_uri;
        log(`Open ${link}`);
        log(`Verification code: ${auth.user_code}`);
      },
      sleepImpl: deps.sleepImpl,
      maxPolls: deps.maxPolls,
    });
    const saved = credentialStore.save({
      gatewayUrl,
      accessToken: loginResult.token.access_token,
      scope: loginResult.token.scope ?? "",
      savedAt: new Date().toISOString(),
    });
    log(`Signed in. Credentials stored in ${saved.backend}.`);
    return { ok: true, command: "login", backend: saved.backend };
  }

  if (command === "logout") {
    const cleared = credentialStore.clear();
    log(`Logged out (${cleared.backend}).`);
    return { ok: true, command: "logout", backend: cleared.backend };
  }

  if (command === "add") {
    const targetDir = argv[1] ?? process.cwd();
    const enrolled = enrollProjectFolder({
      dir: targetDir,
      configPath,
      gatewayUrl,
    });
    log(`Enrolled project '${enrolled.projectId}' (${enrolled.root}).`);
    return { ok: true, command: "add", ...enrolled };
  }

  if (command === "connect") {
    const profileIdx = argv.indexOf("--profile");
    const profile =
      profileIdx !== -1 && argv[profileIdx + 1]
        ? argv[profileIdx + 1]
        : DEFAULT_PROFILE;
    const endpoint = buildMcpEndpoint(gatewayUrl, profile);
    const apply = !argv.includes("--dry-run");
    const connectFn =
      deps.connectClients ??
      ((opts) => defaultConnectClients({ ...opts, homeDir: deps.homeDir }));
    const results = await connectFn({ apply, profile, endpoint });
    for (const item of results) {
      if (item.status === "configured" || item.status === "dry_run") {
        log(`[${item.client}] ${item.status}: ${item.path}`);
      } else if (item.status === "command" && item.command) {
        log(`[${item.client}] ${item.command}`);
      }
    }
    log(`MCP endpoint ready: ${endpoint}`);
    return { ok: true, command: "connect", endpoint, apply, results };
  }

  if (command === "doctor") {
    const report = await runDoctor({
      gatewayUrl,
      configPath,
      credentialStore,
      fetchImpl,
    });
    for (const check of report.checks) {
      log(`[${check.ok ? "PASS" : "FAIL"}] ${check.name}: ${check.detail}`);
    }
    return { ...report, command: "doctor" };
  }

  if (command === "service") {
    const sub = argv[1] ?? "status";
    const mgr =
      deps.serviceManager ??
      createServiceManager({
        homeDir: deps.homeDir,
        configPath,
      });
    if (sub === "install") {
      const res = mgr.install();
      log(`Background service installed (${res.manager}).`);
      return { ...res, command: "service", subcommand: "install" };
    }
    if (sub === "uninstall") {
      const res = mgr.uninstall();
      log(`Background service removed (${res.manager}).`);
      return { ...res, command: "service", subcommand: "uninstall" };
    }
    if (sub === "status") {
      const res = mgr.status();
      log(
        `Background service: installed=${res.installed} active=${res.active}`,
      );
      return { ...res, command: "service", subcommand: "status" };
    }
    throw new Error(`UNKNOWN_SERVICE_SUBCOMMAND:${sub}`);
  }

  if (command === "status") {
    const creds = credentialStore.load();
    const cfg = fs.existsSync(configPath)
      ? JSON.parse(fs.readFileSync(configPath, "utf8"))
      : { projects: [] };
    const endpoint = buildMcpEndpoint(gatewayUrl, DEFAULT_PROFILE);
    log(`Signed in: ${creds.found ? `yes (${creds.backend})` : "no"}`);
    log(`Projects: ${(cfg.projects ?? []).length}`);
    log(`MCP URL: ${endpoint}`);
    return {
      ok: true,
      command: "status",
      signedIn: creds.found,
      backend: creds.backend,
      projects: cfg.projects ?? [],
      endpoint,
    };
  }

  if (command === "update") {
    const dryRun = argv.includes("--check") || argv.includes("--dry-run");
    const feedIdx = argv.indexOf("--feed");
    const feedUrl =
      feedIdx !== -1 && argv[feedIdx + 1]
        ? argv[feedIdx + 1]
        : (deps.feedUrl ?? DEFAULT_UPDATE_FEED_URL);
    const updaterFn = deps.runSelfUpdate ?? runSelfUpdate;
    const res = await updaterFn({
      currentVersion: deps.currentVersion ?? "5.0.0",
      currentSequence: deps.currentSequence ?? 0,
      feedUrl,
      publicKeyPem: deps.publicKeyPem ?? null,
      binaryPath: deps.binaryPath ?? process.execPath,
      platform: deps.platform ?? process.platform,
      arch: deps.arch ?? process.arch,
      activeJobs: deps.activeJobs ?? 0,
      dryRun,
      healthCheck: deps.healthCheck ?? null,
      fetchImpl,
    });
    const suffix = res.version ? ` (v${res.version})` : "";
    log(`Update status: ${res.action}${suffix}`);
    return { ...res, command: "update", dryRun, feedUrl };
  }

  if (command === "up") {
    const targetDir = argv[1] ?? process.cwd();
    let creds = credentialStore.load();
    if (!creds.found) {
      await runV5Cli(["login"], deps);
      creds = credentialStore.load();
    }
    const enrolled = enrollProjectFolder({
      dir: targetDir,
      configPath,
      gatewayUrl,
    });
    const endpoint = buildMcpEndpoint(gatewayUrl, DEFAULT_PROFILE);
    const connectFn =
      deps.connectClients ??
      ((opts) => defaultConnectClients({ ...opts, homeDir: deps.homeDir }));
    const clientResults = await connectFn({
      apply: true,
      profile: DEFAULT_PROFILE,
      endpoint,
    });
    log(`CodeBridge ready for '${enrolled.projectId}'.`);
    log(`Browser & IDE MCP URL: ${endpoint}`);
    return {
      ok: true,
      command: "up",
      signedIn: creds.found,
      projectId: enrolled.projectId,
      root: enrolled.root,
      endpoint,
      clients: clientResults,
    };
  }

  throw new Error(`UNKNOWN_COMMAND:${command}`);
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  runV5Cli().catch((err) => {
    console.error(`CodeBridge CLI error: ${err.message}`);
    process.exitCode = 1;
  });
}
