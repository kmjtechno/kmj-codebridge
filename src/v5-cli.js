#!/usr/bin/env node
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { freshAuthenticatedConnection } from "./stable-updater.js";
import { enrolledAgentSchema } from "./config.js";
import { configModeAcceptable } from "./config-file-mode.js";
import { beginDeviceEnrollment, pollDeviceEnrollment } from "./enrollment.js";
import { reserveEnrollmentOutput } from "./enrollment-output.js";
import { assertEnrollmentServerReady } from "./enrollment-readiness.js";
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
  const stat = fs.lstatSync(configPath, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1))
    throw new Error("AGENT_CONFIG_NOT_REGULAR");
  if (!stat) {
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
    flag: "wx",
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
  if (isInsideDirectory(canonicalOutput(configPath), fs.realpathSync(dir)))
    throw new Error("AGENT_CONFIG_INSIDE_PROJECT_FORBIDDEN");
  const config = readAgentConfig(configPath, gatewayUrl);
  const managed = enrolledAgentSchema.safeParse(config).success;
  if (
    !managed &&
    (config.schemaVersion !== 1 ||
      config.gatewayUrl !== gatewayUrl ||
      !Array.isArray(config.projects) ||
      !config.deviceId ||
      Object.keys(config).some(
        (k) =>
          !["schemaVersion", "deviceId", "gatewayUrl", "projects"].includes(k),
      ))
  )
    throw new Error("UNRECOGNIZED_AGENT_CONFIG");
  const projectId = sanitizeProjectId(name || resolvedRoot);
  const existing = (config.projects ?? []).find(
    (p) => path.resolve(p.root) === resolvedRoot || p.id === projectId,
  );
  if (existing) {
    if (path.resolve(existing.root) !== resolvedRoot)
      throw new Error("PROJECT_ID_CONFLICT");
  } else {
    if (managed) throw new Error("PROJECT_NOT_ENROLLED");
    config.projects = [
      ...(config.projects ?? []),
      { id: projectId, root: resolvedRoot },
    ];
  }
  if (!existing) writeAgentConfig(configPath, config);
  return {
    ok: true,
    projectId: existing?.id ?? projectId,
    root: resolvedRoot,
    configPath,
    totalProjects: config.projects.length,
  };
}

function canonicalOutput(file) {
  const absolute = path.resolve(file);
  if (fs.existsSync(absolute)) return fs.realpathSync(absolute);
  const parent = canonicalOutput(path.dirname(absolute));
  return path.join(parent, path.basename(file));
}

// Keep browser preferences separate from a scoped agent credential. Legacy
// agent.json enrollments continue to use their original, private config.
function runtimePath(file) {
  const raw = readAgentConfig(file, DEFAULT_GATEWAY_URL);
  if (raw.deviceId && !raw.id) return file + ".enrolled";
  return file;
}

function validateRuntime(file) {
  const raw = readAgentConfig(file, DEFAULT_GATEWAY_URL);
  const result = enrolledAgentSchema.safeParse(raw);
  if (!result.success) throw new Error("AGENT_ENROLLMENT_REQUIRED");
  const stat = fs.lstatSync(file);
  if (
    process.platform !== "win32" &&
    (!configModeAcceptable("agent", stat) || stat.uid !== process.getuid())
  )
    throw new Error("AGENT_CONFIG_NOT_PRIVATE");
  const config = result.data;
  if (!path.isAbsolute(config.stateDir))
    throw new Error("AGENT_STATE_PATH_INVALID");
  for (const project of config.projects) {
    if (
      !path.isAbsolute(project.root) ||
      isInsideDirectory(fs.realpathSync(file), fs.realpathSync(project.root))
    )
      throw new Error("AGENT_PROJECT_BOUNDARY");
  }
  return config;
}

async function pairAgent(file, enrolled, gateway, deps, log) {
  const config = readAgentConfig(enrolled.configPath, gateway);
  const request = {
    device: {
      id: config.deviceId,
      name: os.hostname().slice(0, 128),
      platform: process.platform,
      arch: process.arch,
    },
    project: {
      id: enrolled.projectId,
      name: path.basename(enrolled.root).slice(0, 128),
    },
    permissions: ["read"],
  };
  const options = { fetch: deps.fetchImpl };
  // Preflight failure leaves the browser-only enrollment intact.
  try {
    await assertEnrollmentServerReady(gateway, options);
  } catch {
    return false;
  }
  const output = reserveEnrollmentOutput(file);
  try {
    const handle = await beginDeviceEnrollment(gateway, request, options);
    const link = handle.verification_uri_complete ?? handle.verification_uri;
    log(`Approve read access at ${link} (${handle.user_code})`);
    const open = deps.openBrowser ?? defaultOpenBrowser;
    if (!deps.noOpenBrowser && (!deps.fetchImpl || deps.openBrowser))
      open(link);
    let interval = handle.interval * 1000;
    while (Date.now() < handle.expires_at_ms) {
      await (deps.sleepImpl ?? delay)(interval);
      const grant = await pollDeviceEnrollment(
        gateway,
        handle,
        request,
        options,
      );
      if (grant.state === "slow_down") {
        interval = Math.min(30000, interval + 5000);
        continue;
      }
      if (grant.state === "pending") continue;
      if (
        grant.state !== "approved" ||
        grant.permissions.some((item) => item !== "read") ||
        grant.projects.length !== 1 ||
        new URL(grant.gateway ?? gateway).origin !== new URL(gateway).origin
      )
        throw new Error("ENROLLMENT_SCOPE_MISMATCH");
      const agent = {
        ...grant.agent,
        gateway: grant.gateway ?? gateway,
        stateDir: path.join(path.dirname(file), "personal-agent-state"),
        projects: [{ id: enrolled.projectId, root: enrolled.root }],
        license: { mode: "free" },
      };
      if (!enrolledAgentSchema.safeParse(agent).success)
        throw new Error("INVALID_ENROLLMENT");
      output.commit(agent);
      return true;
    }
    throw new Error("ENROLLMENT_EXPIRED");
  } finally {
    output.abort();
  }
}

async function setupAgent(enrolled, gateway, deps, log) {
  const file = runtimePath(enrolled.configPath);
  const mgr =
    deps.serviceManager ??
    createServiceManager({ configPath: file, homeDir: deps.homeDir });
  const status = mgr.status();
  if (!status.ok) throw new Error("SERVICE_STATUS_UNKNOWN");
  if (!fs.existsSync(file)) {
    if (status.installed) return "existing_service_review";
    if (!(await pairAgent(file, enrolled, gateway, deps, log)))
      return "pairing_unavailable";
  }
  const config = validateRuntime(file);
  const match = config.projects.some(
    (p) =>
      p.id === enrolled.projectId && path.resolve(p.root) === enrolled.root,
  );
  if (!match || new URL(config.gateway).origin !== new URL(gateway).origin)
    throw new Error("EXISTING_ENROLLMENT_MISMATCH");
  if (status.installed)
    return status.active ? "running_unverified" : "existing_service_review";
  if (config.supervisorSocket || config.supervisorPipe)
    return "managed_service_review";
  const since = Date.now();
  const result = mgr.install();
  if (!result.ok) throw new Error("SERVICE_INSTALL_FAILED");
  // A registration alone is never a heartbeat. Read local evidence once,
  // allowing a bounded launch delay without polling the gateway.
  await (deps.sleepImpl ?? delay)(2000);
  if (
    mgr.status().active &&
    freshAuthenticatedConnection(config.stateDir, since)
  ) {
    const file = path.join(config.stateDir, "connection-status.json");
    try {
      const evidence = JSON.parse(fs.readFileSync(file, "utf8"));
      const at = Date.parse(evidence.observedAt);
      if (evidence.status === "connected" && at >= since && at <= Date.now())
        return "heartbeat_observed";
    } catch {
      // No authenticated activation evidence yet.
    }
  }
  return "awaiting_heartbeat";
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
  if (!allowed || parsed.username || parsed.password) {
    return { opened: false, reason: "UNSAFE_URL" };
  }
  try {
    let child;
    if (platform === "win32") {
      const explorer = path.win32.join(
        process.env.SystemRoot || "C:\\Windows",
        "explorer.exe",
      );
      child = spawnImpl(explorer, [parsed.href], {
        shell: false,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
    } else if (platform === "darwin") {
      child = spawnImpl("open", [url], { detached: true, stdio: "ignore" });
    } else {
      child = spawnImpl("xdg-open", [url], { detached: true, stdio: "ignore" });
    }
    // Browser launch is optional, the verified approval URL is already
    // displayed for headless devices and missing desktop launchers.
    child?.once?.("error", () => {});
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
    if (existing?.mcpServers?.["kmj-codebridge"] !== undefined) {
      results.push({
        client: target.client,
        status: "preserved",
        path: target.file,
      });
      continue;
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
      "  codebridge up [dir] [--no-service]  Pair folder and set up background startup",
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
        configPath: runtimePath(configPath),
      });
    if (sub === "install") {
      validateRuntime(runtimePath(configPath));
      if (mgr.status().installed) throw new Error("SERVICE_ALREADY_EXISTS");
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
    if (!dryRun && feedUrl !== DEFAULT_UPDATE_FEED_URL)
      throw new Error("CUSTOM_UPDATE_FEED_DENIED");
    const updaterFn = deps.runSelfUpdate ?? runSelfUpdate;
    const res = await updaterFn({
      currentVersion: deps.currentVersion ?? "5.0.0",
      configPath: runtimePath(configPath),
      currentSequence: deps.currentSequence,
      feedUrl,
      publicKeyPem: deps.publicKeyPem ?? null,
      binaryPath: deps.binaryPath ?? process.execPath,
      platform: deps.platform ?? process.platform,
      arch: deps.arch ?? process.arch,
      activeJobs: deps.activeJobs,
      dryRun,
      healthCheck: deps.healthCheck ?? null,
      fetchImpl,
    });
    const suffix = res.version ? ` (v${res.version})` : "";
    log(`Update status: ${res.action}${suffix}`);
    return { ...res, command: "update", dryRun, feedUrl };
  }

  if (command === "up") {
    const args = argv.slice(1).filter((v) => v !== "--no-service");
    if (args.length > 1 || args[0]?.startsWith("--"))
      throw new Error("UP_INVALID_ARGUMENTS");
    const targetDir = args[0] ?? process.cwd();
    const enrolled = enrollProjectFolder({
      dir: targetDir,
      configPath,
      gatewayUrl,
    });
    const startup = argv.includes("--no-service")
      ? "opted_out"
      : await setupAgent(enrolled, gatewayUrl, deps, log);
    let creds = credentialStore.load();
    if (
      !creds.found &&
      (startup === "opted_out" || startup === "pairing_unavailable")
    ) {
      await runV5Cli(["login"], deps);
      creds = credentialStore.load();
    }
    const endpoint = buildMcpEndpoint(gatewayUrl, DEFAULT_PROFILE);
    const connectFn =
      deps.connectClients ??
      ((opts) => defaultConnectClients({ ...opts, homeDir: deps.homeDir }));
    const clientResults = await connectFn({
      apply: true,
      profile: DEFAULT_PROFILE,
      endpoint,
    });
    log(`Project '${enrolled.projectId}' configured. Agent: ${startup}.`);
    log(`Browser & IDE MCP URL: ${endpoint}`);
    return {
      ok: true,
      command: "up",
      startup,
      connected: startup === "heartbeat_observed",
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
  runV5Cli()
    .then((result) => {
      if (result.ok === false) process.exitCode = 1;
    })
    .catch((err) => {
      const code = /^[A-Z][A-Z_0-9]{2,80}$/.test(err.message)
        ? err.message
        : "SETUP_FAILED";
      console.error(`CodeBridge CLI error: ${code}`);
      process.exitCode = 1;
    });
}
