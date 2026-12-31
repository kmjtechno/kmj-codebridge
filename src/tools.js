import { hyperIndexOperation } from "./hyperindex-service.js";
import { batchHyperSearch } from "./hyperindex-batch.js";
import {
  contextSourceParity,
  graphFileMatches,
  graphMicroExcerptLimit,
  graphQueryTerms,
  prioritizeGraphContext,
} from "./repo-intelligence.js";
import { CLOUDOS_N2_READINESS_PYTHON } from "./cloudos-n2-readiness.js";
import { verifiedFastReceipt } from "./browser-fast-receipt.js";
import { compareVisualReceipts } from "./browser-visual-baseline.js";
import { browserRuntimeStatus } from "./browser-runtime.js";
import { browserAgenticReadiness } from "./browser-agentic.js";
import { buildChatWorkspaceOpen } from "./chat-workspace-open.js";
import { buildContextResume, unchangedResume } from "./context-resume.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { identifier } from "./config.js";
import { commandRequiresIsolatedLane } from "./command-presets.js";
import { approvedPowerShellInvocation } from "./windows-powershell-profile.js";
import { compactIdeJobReceipt } from "./ide-job-receipt.js";
import { sampleAgentProcessMetrics } from "./agent-process-metrics.js";
import { readEliteAutoOps } from "./autoops-readback.js";
import { requestAutoOpsFixedMaintenance } from "./autoops-fixed-request.js";
import { auditFreeFirst } from "./free-first.js";
import { ProjectFiles } from "./policy.js";
import { FileCheckpoints } from "./checkpoints.js";
import { fail, publicError } from "./errors.js";
import {
  OFFSITE_DIAGNOSTIC_CONFIRMATION,
  FAILURE_CLASSES,
} from "./offsite-diagnostic-policy.js";
import { WRITER_IDENTITY_INSPECT_CONFIRMATION } from "./main-platform-writer-identity-policy.js";
import { validateReceiptReadback } from "./main-platform-receipt-readback-policy.js";
import {
  validateEliteServerDiagnosticsReceipt,
  buildSafeProductDebugResponse,
} from "./elite-diagnostics-tool.js";
import { redact } from "./jobs.js";
import { authorizedJobConcurrency } from "./licensed-job-concurrency.js";
import { VERSION } from "./version.js";
import { runtimeRevision } from "./runtime-revision.js";
import { boundedWindowsUpdaterStatus } from "./windows-update-readiness.js";
import { readStudioDesktopEvidence } from "./studio-desktop-evidence.js";
import { inspectDevelopmentReadiness } from "./development-readiness.js";
import { observeSupervisorSocket } from "./supervisor-socket-observation.js";
import { ELITE_DEV_SUPERVISOR_SOCKET } from "./supervisor-client.js";
import { selectSkillPacks } from "./skill-packs.js";
import {
  planAutomaticFabricWork,
  prepareAutomaticFabricPrompt,
} from "./fabric-auto-workflow.js";
import {
  selectFabricSkills,
  prepareFabricSkillPrompt,
} from "./fabric-skill-workflows.js";
import { evaluateEngineeringObservations } from "./engineering-observer.js";
import { planSmartModelRoute } from "./smart-model-router.js";
import { buildRoutingInventory } from "./model-inventory.js";
import { BrowserGrantRegistry } from "./browser-grants.js";
import {
  compactSemanticReceipt,
  compareSemanticReceipts,
} from "./browser-semantic-qa.js";
import { planHyperSpeed } from "./hyperspeed-plan.js";
import { preCodingDiagnostics } from "./pre-coding-diagnostics.js";
import { planLargePrompt } from "./large-prompt-plan.js";
import { buildProjectProgress } from "./project-progress.js";
import { ChatLaneRegistry } from "./chat-lanes.js";
import { ChatContinuity } from "./chat-continuity.js";
import { CompactSessionStore } from "./compact-session.js";
import {
  missionContainsTask,
  parseMissionBinding,
  reviewMissionBinding,
} from "./mission-context-binding.js";
import {
  HarnessLearningStore,
  reviewHarnessEvidence,
} from "./harness-learning.js";
import { AgentCoordination } from "./agent-coordination.js";
import {
  createDisabledLocalModel,
  createDisabledLegacyRouter,
} from "./modelfabric-only-disabled-inference.js";
import { localModelReceipt, unknownModelReceipt } from "./model-attribution.js";
import {
  configuredWorktreeLaneLimit,
  WorktreeLanes,
} from "./worktree-lanes.js";
import {
  canQueueAutopilotGate,
  canQueueMissionTasks,
} from "./autopilot-gate-worker.js";
import { reviewRepairCandidate } from "./autopilot-repair-review.js";
import { codingRouteApproved } from "./autopilot-coding-worker.js";
import {
  inspectBlockers,
  isTrustedWindowsSupervisorStatus,
  scopedSupervisorDoctorRequest,
  isTrustedMailSupervisorDeviceStatus,
  safeSupervisorRpcFailure,
  BLOCKER_CODES,
  remediationTaskForBlocker,
} from "./blocker-recovery.js";

// Structured sensitive-binding comparison for write protection.
//
// Checking only whether a secret's raw characters still appear somewhere in
// the new content is not enough: the bytes can be relocated into a comment
// or an unrelated string literal (destroying the binding while the
// characters themselves survive), or one of several identical occurrences
// can be dropped while another remains, and a simple substring check would
// not catch either case. Each sensitive occurrence is instead normalized
// into a (kind, key, value) binding, and before/after file contents are
// compared as MULTISETS: every binding must survive with the same identity
// and the same occurrence count. These patterns mirror redact()'s in
// jobs.js exactly (same text, same flags) so a value only ever counts as
// "sensitive" here when redact() would also mask it there.
const BEARER_BINDING = /Bearer\s+([A-Za-z0-9._~+\/-]+)/gi;
const NATIVE_TOKEN_BINDING = /kmjm[fd]_[A-Za-z0-9]{48,}/g;
const KEY_VALUE_BINDING =
  /(password|secret|token|api[_-]?key)\s*[=:]\s*([^\s,;]+)/gi;
const PRIVATE_KEY_BINDING =
  /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g;

// Fixed Git origins only. Never accept a repository URL from a tool caller.
export function reviewedPinnedMainUrl(device, project) {
  if (project === "kmj-main-platform")
    return "https://github.com/kmjtechno/kmj-main-platform.git";
  if (device === "kmj-codebridge-elite" && project === "kmj-codebridge")
    return "https://github.com/kmjtechno/kmj-codebridge.git";
  fail("WORKTREE_FETCH_PROJECT_NOT_ALLOWLISTED");
}

export function sensitiveBindings(text) {
  const bindings = [];
  for (const match of text.matchAll(BEARER_BINDING))
    bindings.push(["bearer", match[1]]);
  for (const match of text.matchAll(KEY_VALUE_BINDING))
    bindings.push([
      "kv",
      match[1].toLowerCase().replace(/[-_]/g, ""),
      match[2],
    ]);
  for (const match of text.matchAll(PRIVATE_KEY_BINDING))
    bindings.push(["private-key", match[0]]);
  for (const match of text.matchAll(NATIVE_TOKEN_BINDING))
    bindings.push(["native-token", match[0]]);
  return bindings;
}

// True only when every sensitive binding present in `before` still occurs
// in `after` at least as many times â a strict multiset subset check. This
// rejects relocating a bound value into a comment or an unrelated string
// (the binding disappears even though the raw bytes remain somewhere),
// moving a value from one label to another (same value, different key, so
// a different binding identity), silently dropping one of several
// duplicate occurrences (the per-binding count), and any partial or
// truncated change to the value itself. It never blocks an edit elsewhere
// in the file, and harmless whitespace around a binding's separator never
// changes that binding's identity.
export function preservesSensitiveBindings(before, after) {
  const remaining = new Map();
  for (const binding of sensitiveBindings(after)) {
    const key = JSON.stringify(binding);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  for (const binding of sensitiveBindings(before)) {
    const key = JSON.stringify(binding);
    const count = remaining.get(key) ?? 0;
    if (count < 1) return false;
    remaining.set(key, count - 1);
  }
  return true;
}
function detectProjectEnvironment(files) {
  const listing = files.list("");
  const names = new Set(listing.entries.map((entry) => entry.name));
  const stacks = new Set();
  const frameworks = new Set();
  const packageManagers = new Set();
  const manifests = new Set();
  const mark = (name, stack, packageManager = null) => {
    if (!names.has(name)) return;
    manifests.add(name);
    if (stack) stacks.add(stack);
    if (packageManager) packageManagers.add(packageManager);
  };

  mark("package.json", "node");
  mark("composer.json", "php", "composer");
  mark("Cargo.toml", "rust", "cargo");
  mark("pyproject.toml", "python");
  mark("requirements.txt", "python", "pip");
  mark("Pipfile", "python", "pipenv");
  mark("go.mod", "go", "go");
  mark("pom.xml", "java", "maven");
  mark("build.gradle", "java", "gradle");
  mark("build.gradle.kts", "java", "gradle");
  mark("Gemfile", "ruby", "bundler");
  mark("Dockerfile", "docker", "docker");
  mark("compose.yaml", "docker", "docker");
  mark("compose.yml", "docker", "docker");
  mark("docker-compose.yml", "docker", "docker");
  mark("docker-compose.yaml", "docker", "docker");

  if (
    listing.entries.some(
      (entry) =>
        entry.type === "file" &&
        (entry.name.endsWith(".csproj") || entry.name.endsWith(".sln")),
    )
  )
    stacks.add("dotnet");

  if (names.has("pnpm-lock.yaml")) packageManagers.add("pnpm");
  if (names.has("package-lock.json")) packageManagers.add("npm");
  if (names.has("yarn.lock")) packageManagers.add("yarn");
  if (names.has("bun.lock") || names.has("bun.lockb"))
    packageManagers.add("bun");

  if (names.has("artisan")) frameworks.add("laravel");
  if (names.has("manage.py")) frameworks.add("django");
  if (
    ["next.config.js", "next.config.mjs", "next.config.ts"].some((name) =>
      names.has(name),
    )
  )
    frameworks.add("nextjs");
  if (
    ["vite.config.js", "vite.config.mjs", "vite.config.ts"].some((name) =>
      names.has(name),
    )
  )
    frameworks.add("vite");

  if (names.has("src-tauri")) {
    try {
      const tauri = new Set(
        files.list("src-tauri").entries.map((entry) => entry.name),
      );
      if (tauri.has("tauri.conf.json") || tauri.has("Cargo.toml")) {
        frameworks.add("tauri");
        stacks.add("rust");
      }
    } catch {}
  }

  if (names.has("package.json")) {
    try {
      const pkg = JSON.parse(files.read("package.json").content);
      const deps = {
        ...(pkg?.dependencies ?? {}),
        ...(pkg?.devDependencies ?? {}),
      };
      if (Object.hasOwn(deps, "react")) frameworks.add("react");
      if (Object.hasOwn(deps, "vue")) frameworks.add("vue");
      if (Object.hasOwn(deps, "svelte")) frameworks.add("svelte");
      if (Object.hasOwn(deps, "@angular/core")) frameworks.add("angular");
      if (Object.hasOwn(deps, "express")) frameworks.add("express");
      if (Object.hasOwn(deps, "@nestjs/core")) frameworks.add("nestjs");
      if (Object.hasOwn(deps, "next")) frameworks.add("nextjs");
      if (Object.hasOwn(deps, "vite")) frameworks.add("vite");
    } catch {}
  }

  if (names.has("composer.json")) {
    try {
      const composer = JSON.parse(files.read("composer.json").content);
      const deps = {
        ...(composer?.require ?? {}),
        ...(composer?.["require-dev"] ?? {}),
      };
      if (Object.hasOwn(deps, "laravel/framework")) frameworks.add("laravel");
      if (Object.keys(deps).some((name) => name.startsWith("symfony/")))
        frameworks.add("symfony");
    } catch {}
  }

  return {
    stacks: [...stacks].sort(),
    frameworks: [...frameworks].sort(),
    packageManagers: [...packageManagers].sort(),
    manifests: [...manifests].sort(),
  };
}

const SOURCE_EXTENSIONS = new Set([
  ".c",
  ".cc",
  ".cpp",
  ".cxx",
  ".cs",
  ".css",
  ".cjs",
  ".cts",
  ".go",
  ".h",
  ".hpp",
  ".hh",
  ".hxx",
  ".html",
  ".java",
  ".js",
  ".jsx",
  ".kt",
  ".kts",
  ".mjs",
  ".mts",
  ".php",
  ".py",
  ".pyi",
  ".rb",
  ".rs",
  ".scss",
  ".swift",
  ".ts",
  ".tsx",
  ".vue",
  ".svelte",
]);
const DOC_EXTENSIONS = new Set([".md", ".mdx", ".rst", ".adoc"]);
const CONFIG_BASENAMES = new Set([
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "composer.json",
  "composer.lock",
  "cargo.toml",
  "cargo.lock",
  "pyproject.toml",
  "requirements.txt",
  "uv.lock",
  "poetry.lock",
  "pdm.lock",
  "tox.ini",
  "cmakelists.txt",
  "cmakepresets.json",
  "meson.build",
  "meson_options.txt",
  "makefile",
  "pipfile",
  "pipfile.lock",
  "go.mod",
  "go.sum",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "gemfile",
  "gemfile.lock",
  "dockerfile",
  "compose.yaml",
  "compose.yml",
  "docker-compose.yaml",
  "docker-compose.yml",
]);

function classifyChangedPath(relative) {
  const normalized = String(relative).replaceAll("\\", "/").toLowerCase();
  const base = normalized.slice(normalized.lastIndexOf("/") + 1);
  const ext = path.posix.extname(base);
  if (
    normalized.startsWith(".github/") ||
    normalized.startsWith(".gitlab/") ||
    normalized.includes("/.github/") ||
    normalized.includes("/.gitlab/") ||
    base === ".gitlab-ci.yml" ||
    base === "jenkinsfile" ||
    base === "azure-pipelines.yml"
  )
    return "ci";
  if (
    CONFIG_BASENAMES.has(base) ||
    /^(?:tsconfig|jsconfig)(?:\.[^.]+)*\.json$/.test(base) ||
    /^(?:eslint|prettier|vite|vitest|webpack|rollup|jest|next)\.config\./.test(
      base,
    ) ||
    /^(?:requirements|constraints)(?:[-_.][^.]+)?\.txt$/.test(base) ||
    ext === ".cmake" ||
    normalized.startsWith("scripts/") ||
    normalized.startsWith("config/") ||
    normalized.includes("/config/") ||
    normalized.startsWith("migrations/") ||
    normalized.includes("/migrations/")
  )
    return "config";
  if (DOC_EXTENSIONS.has(ext)) return "docs";
  if (
    normalized.startsWith("test/") ||
    normalized.startsWith("tests/") ||
    normalized.includes("/test/") ||
    normalized.includes("/tests/") ||
    normalized.includes("/__tests__/") ||
    /(?:^|\.)((test|spec))\.[^.]+$/.test(base)
  )
    return "tests";
  if (SOURCE_EXTENSIONS.has(ext)) return "source";
  if ([".gif", ".ico", ".jpeg", ".jpg", ".png", ".svg", ".webp"].includes(ext))
    return "assets";
  return "other";
}

function gateRole(id) {
  const name = String(id).toLowerCase();
  if (/security|audit|scan|sast|dependency/.test(name)) return "security";
  if (/integration|e2e|end.?to.?end|smoke|accept/.test(name))
    return "integration";
  if (/unit/.test(name)) return "unit";
  if (/test|spec|pytest/.test(name)) return "test";
  if (/type|tsc|static|phpstan|psalm|mypy|clippy/.test(name)) return "type";
  if (/lint|format|style|checkstyle/.test(name)) return "lint";
  if (/build|compile|package|bundle/.test(name)) return "build";
  if (/docs|markdown|spell/.test(name)) return "docs";
  if (/check|verify|validate/.test(name)) return "check";
  return "other";
}

export function selectVerificationPlan({
  changedPaths = [],
  gates = [],
  gitAvailable = true,
  truncated = false,
  environment = {},
} = {}) {
  const allGates = [...new Set(gates)].sort();
  const counts = {
    source: 0,
    tests: 0,
    docs: 0,
    config: 0,
    ci: 0,
    assets: 0,
    other: 0,
  };
  for (const relative of changedPaths)
    counts[classifyChangedPath(relative)] += 1;

  const changeCount = Object.values(counts).reduce(
    (sum, value) => sum + value,
    0,
  );
  const roles = new Map(allGates.map((gate) => [gate, gateRole(gate)]));
  const byRoles = (...wanted) =>
    allGates.filter((gate) => wanted.includes(roles.get(gate)));
  const unique = (items) => [...new Set(items)];

  let mode = "none";
  let recommendedGates = [];
  const reasonCodes = [];
  let requireFullBeforeRelease = false;

  if (!allGates.length) {
    mode = "unavailable";
    reasonCodes.push("NO_CONFIGURED_GATES");
  } else if (!gitAvailable || truncated) {
    mode = "full";
    recommendedGates = allGates;
    reasonCodes.push(
      !gitAvailable ? "CHANGE_SCOPE_UNKNOWN" : "CHANGE_SCOPE_TRUNCATED",
    );
  } else if (changeCount === 0) {
    reasonCodes.push("NO_WORKTREE_CHANGES");
  } else if (counts.config > 0 || counts.ci > 0 || counts.other > 0) {
    mode = "full";
    recommendedGates = allGates;
    if (counts.config > 0) reasonCodes.push("CONFIG_OR_DEPENDENCY_CHANGE");
    if (counts.ci > 0) reasonCodes.push("CI_CHANGE");
    if (counts.other > 0) reasonCodes.push("UNCLASSIFIED_CHANGE");
  } else {
    mode = "targeted";
    requireFullBeforeRelease = true;
    if (counts.source > 0) {
      reasonCodes.push("SOURCE_CHANGE");
      recommendedGates.push(
        ...byRoles("lint", "type", "unit", "test", "check", "security"),
      );
    }
    if (counts.tests > 0) {
      reasonCodes.push("TEST_CHANGE");
      recommendedGates.push(...byRoles("unit", "test", "integration", "check"));
    }
    if (counts.docs > 0) {
      reasonCodes.push("DOCS_CHANGE");
      recommendedGates.push(...byRoles("docs", "lint", "check"));
    }
    if (counts.assets > 0) {
      reasonCodes.push("ASSET_CHANGE");
      recommendedGates.push(...byRoles("build", "test", "check"));
    }
    recommendedGates = unique(recommendedGates);
    if (!recommendedGates.length) {
      recommendedGates = allGates;
      mode = "full";
      requireFullBeforeRelease = false;
      reasonCodes.push("NO_TARGETED_GATE_MATCH");
    }
  }

  return {
    mode,
    changeCount,
    changeClasses: counts,
    recommendedGates,
    fullGates: allGates,
    requireFullBeforeRelease,
    reasonCodes,
    stacks: [...(environment.stacks ?? [])],
    frameworks: [...(environment.frameworks ?? [])],
  };
}

function collectChangedPaths(root) {
  const gitDir = path.join(root, ".git");
  try {
    const stat = fs.lstatSync(gitDir);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      return { gitAvailable: false, paths: [], truncated: false };
    const output = execFileSync(
      "git",
      [
        "--no-optional-locks",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.untrackedCache=false",
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
      ],
      {
        cwd: root,
        encoding: "utf8",
        timeout: 5000,
        maxBuffer: 65536,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
          GIT_TERMINAL_PROMPT: "0",
          GIT_OPTIONAL_LOCKS: "0",
        },
      },
    );
    const records = output.split("\0");
    const paths = [];
    const seen = new Set();
    let truncated = false;
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      if (!record || record.length < 4) continue;
      const status = record.slice(0, 2);
      let relative = record.slice(3).replaceAll("\\", "/");
      if (!relative || seen.has(relative)) continue;
      seen.add(relative);
      paths.push(relative);
      if (paths.length >= 500) {
        truncated = true;
        break;
      }
      if (/[RC]/.test(status) && i + 1 < records.length) {
        const previous = records[++i]?.replaceAll("\\", "/");
        if (previous && !seen.has(previous)) {
          seen.add(previous);
          paths.push(previous);
          if (paths.length >= 500) {
            truncated = true;
            break;
          }
        }
      }
    }
    return { gitAvailable: true, paths, truncated };
  } catch {
    return { gitAvailable: false, paths: [], truncated: false };
  }
}

const RISK_CLASSES = [
  "READ",
  "TEST",
  "EDIT",
  "GIT_WRITE",
  "SERVICE",
  "DEPLOY",
  "PRIVILEGED",
  "DESTRUCTIVE",
];

const CLOUDOS_HOST_STORAGE_AUDIT_PYTHON = [
  "import socket,subprocess,sys",
  "if socket.gethostname().split('.')[0] != 'google-vps1': sys.exit('WRONG_HOST')",
  "checks = (",
  " ('DISK', ('df','-h','/'), True),",
  " ('HOME_TOP', ('du','-xhd1','/home/info'), False),",
  " ('CACHE', ('du','-xsh','/home/info/.cache','/home/info/.npm','/home/info/.local/share/Trash'), False),",
  " ('HOST_DIRS', ('du','-xhd1','/var/lib','/var/log','/var/backups','/tmp'), False),",
  " ('SERVICES', ('systemctl','is-active','kmj-cloudos-api.service','kmj-cloudos-worker.service','kmj-codebridge-cloudos.service'), True),",
  ")",
  "critical_failed = False",
  "partial = False",
  "for name,argv,critical in checks:",
  " print('=== '+name+' ===',flush=True)",
  " try:",
  "  p=subprocess.run(argv,capture_output=True,text=True,timeout=45,check=False,env={'PATH':'/usr/sbin:/usr/bin:/sbin:/bin','LANG':'C'})",
  "  for line in p.stdout.splitlines()[:60]: print(line[:240])",
  "  passed=p.returncode == 0",
  "  if name == 'SERVICES' and p.stdout.splitlines() != ['active','active','active']: passed=False",
  "  print('READ_ONLY_CHECK_'+name+'='+('PASS' if passed else 'BLOCKED' if critical else 'PARTIAL'),flush=True)",
  "  if not passed:",
  "   if critical: critical_failed=True",
  "   else: partial=True",
  " except (OSError,subprocess.TimeoutExpired):",
  "  print('READ_ONLY_CHECK_'+name+'='+('BLOCKED' if critical else 'PARTIAL'),flush=True)",
  "  if critical: critical_failed=True",
  "  else: partial=True",
  "print('CLOUDOS_HOST_STORAGE_AUDIT='+('BLOCKED' if critical_failed else 'PARTIAL' if partial else 'PASS'),flush=True)",
  "sys.exit(1 if critical_failed else 0)",
].join("\n");

const CLOUDOS_ELITE_ORIGIN_HTTPS_AUDIT_PYTHON = [
  "import http.client,json,socket,ssl,sys",
  "HOST='cloudos.kmjtechno.com'",
  "ORIGIN='127.0.0.1'",
  "PATH='/info'",
  "MAX_BODY=16384",
  "MARKER=b'<title>CloudOS'",
  "if socket.gethostname().split('.')[0].lower() != 'kmj-elite':",
  " print('CLOUDOS_ORIGIN_HTTPS_AUDIT=BLOCKED_WRONG_HOST')",
  " sys.exit(2)",
  "def accept(response):",
  " if response.status != 200: return None",
  " if not response.getheader('Content-Type','').lower().startswith('text/html'): return None",
  " body=response.read(MAX_BODY+1)",
  " return body if 0<len(body)<=MAX_BODY and MARKER in body else None",
  "def check_api():",
  " connection=http.client.HTTPConnection(ORIGIN,8080,timeout=4)",
  " try:",
  "  connection.request('GET',PATH,headers={'Host':HOST,'Connection':'close','Accept':'text/html'})",
  "  return accept(connection.getresponse())",
  " except (OSError,ValueError,http.client.HTTPException): return None",
  " finally: connection.close()",
  "def check_tls():",
  " try:",
  "  context=ssl.create_default_context()",
  "  with socket.create_connection((ORIGIN,443),timeout=4) as raw:",
  "   with context.wrap_socket(raw,server_hostname=HOST) as secure:",
  "    secure.settimeout(4)",
  "    secure.sendall(('GET /info HTTP/1.1\\r\\nHost: '+HOST+'\\r\\nConnection: close\\r\\nAccept: text/html\\r\\n\\r\\n').encode('ascii'))",
  "    response=http.client.HTTPResponse(secure)",
  "    response.begin()",
  "    return accept(response)",
  " except (OSError,ValueError,ssl.SSLError,http.client.HTTPException): return None",
  "api=check_api()",
  "tls=check_tls()",
  "same=api is not None and tls is not None and api==tls",
  "print(json.dumps({'schema':'kmj.codebridge.cloudos-elite-origin-https.v1','loopback_api_info':'PASS' if api is not None else 'BLOCKED','loopback_tls_sni_info':'PASS' if tls is not None else 'BLOCKED','upstream_content_parity':'PASS' if same else 'BLOCKED','local_origin_readiness':'PASS_LOCAL_ONLY' if same else 'BLOCKED','external_https_reachability':'NOT_VERIFIED','commercial_release':'NOT_APPROVED','host_modified':False},sort_keys=True))",
  "sys.exit(0 if same else 3)",
].join("\n");

function commandRisk(category) {
  return (
    {
      inspect: "READ",
      build: "TEST",
      write: "EDIT",
      network: "SERVICE",
    }[category] ?? "PRIVILEGED"
  );
}

function toolRisk(name, definition) {
  if (definition.access === "read") return "READ";
  if (
    name === "supervisor_main_platform_production_activate" ||
    name === "supervisor_main_platform_staging_deploy" ||
    name === "supervisor_codebridge_v3_exact_request"
  )
    return "DEPLOY";
  if (
    name === "supervisor_main_platform_public_receipt_refresh" ||
    name === "supervisor_main_platform_recovery_receipt_refresh" ||
    name === "supervisor_main_platform_stage_diagnostic_start" ||
    name === "supervisor_development_ci_start" ||
    name === "supervisor_main_platform_offsite_diagnostic" ||
    name === "supervisor_main_platform_writer_identity_inspect" ||
    name === "autoops_fixed_maintenance_request"
  )
    return "PRIVILEGED";
  if (name === "run_quality_gate") return "TEST";
  if (
    name === "worktree_lane_prepare" ||
    name === "worktree_lane_prepare_cached_main" ||
    name === "worktree_lane_refresh_pinned_main"
  )
    return "GIT_WRITE";
  if (name === "worktree_lane_cleanup") return "DESTRUCTIVE";
  if (
    ["write_file", "edit_file", "write_files_atomic", "cancel_job"].includes(
      name,
    )
  )
    return "EDIT";
  if (definition.access === "write") return "EDIT";
  return "SERVICE";
}

function approvalRequired(risk) {
  return ["DEPLOY", "PRIVILEGED", "DESTRUCTIVE"].includes(risk);
}

const scoped = { device: identifier, project: identifier };
// Same lane id grammar as src/worktree-lanes.js.
const laneIdentifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/);
const supervisorService = z.enum(["agent", "gateway"]);
const contextBudget = z.enum(["micro", "small", "medium", "deep"]);
export const FAST_READ_TOOLS = [
  "inspect_project",
  "connection_doctor",
  "project_environment",
  "policy_catalog",
  "audit_status",
  "audit_tail",
  "execution_capacity",
  "project_progress",
  "chat_lane_status",
  "chat_continuity_read",
  "harness_learning_list",
  "coordination_list",
  "local_model_status",
  "worktree_lane_status",
  "verification_plan",
  "project_snapshot",
  "workspace_home",
  "list_directory",
  "project_tree",
  "project_integrity_manifest",
  "project_file_info",
  "checkpoint_restore_plan",
  "list_project_jobs",
  "repo_map",
  "repo_intelligence",
  "context_pack",
  "git_status",
  "git_diff",
  "git_log",
  "git_show",
  "git_index_probe",
  "search_code",
  "skill_recommendations",
  "model_route_plan",
  "model_inventory",
  "browser_grant_status",
  "read_file",
  "read_file_tail",
  "read_file_range",
  "read_files_batch",
  "autopilot_status",
  "supervisor_status",
  "supervisor_config_validate",
  "supervisor_disk_space",
  "supervisor_project_status",
  "supervisor_device_status",
  "supervisor_main_platform_staging_status",
  "supervisor_main_platform_production_status",
  "supervisor_main_platform_maintenance_status",
];
const fastReadTool = z.enum(FAST_READ_TOOLS);
const harnessMetric = z.strictObject({
  label: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/),
  passed: z.boolean(),
  score: z.number().int().min(0).max(100),
  elapsedMs: z.number().int().min(1).max(3600000),
  costUsd: z.literal(0),
});
const harnessEvidence = {
  ...scoped,
  taskKey: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/),
  gate: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/),
  sourceHead: z.string().regex(/^[a-f0-9]{40}$/),
  taskDigest: z.string().regex(/^[a-f0-9]{64}$/),
  policyDigest: z.string().regex(/^[a-f0-9]{64}$/),
  baseline: harnessMetric,
  candidate: harnessMetric,
};
const file = { ...scoped, path: z.string().min(1).max(1024) };
const patch = {
  ...file,
  leaseToken: z.string().uuid().optional(),
  content: z.string().max(262144),
  expectedHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
};
export const definitions = {
  list_devices: {
    title: "List authorized devices",
    description:
      "Discover authorized device/project IDs before any CodeBridge work, including after a project switch in the middle of an AI chat. Never guess device IDs or assume that every enrolled agent is online.",
    input: {},
    access: "read",
  },
  account_diagnostics: {
    title: "Account diagnostics",
    description:
      "Read safe CodeBridge account membership, device-grant, and same-tenant agent visibility diagnostics without returning credentials.",
    input: {},
    access: "read",
  },
  compact_work_brief: {
    title: "Compact CodeBridge work brief",
    description:
      "Token-efficient project briefing: bounded Git identity, task counts, next task ID and actually available approved job slots. No raw files, logs, prompts, credentials, token-usage guarantees or unverified completion estimates.",
    input: {
      ...scoped,
    },
    access: "read",
  },
  multi_chat_sync: {
    title: "HyperSpeed multi-chat project sync",
    description:
      "Refresh a project's saved chat lane and live Git/tasks/locks/mailbox context at the start OR middle of an AI chat, especially when resuming work, switching tasks or after tool errors. Supply ifNoneMatch for tiny unchanged replies. Works across independently granted ChatGPT chats, but cannot wake inactive host chats or extend the host context window.",
    input: {
      ...scoped,
      lane: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/),
      ifNoneMatch: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
    },
    access: "read",
  },
  context_resume: {
    title: "Resume engineering context",
    description:
      "Pass ifNoneMatch (the digest from a previous packet) to get a tiny unchanged answer when nothing changed. One compact, versioned packet to continue work: Git branch/dirty state, top open tasks, active file reservations, last five project mailbox notes (caller claims) and approved job slots. Unreadable parts are UNKNOWN, never guessed. No raw files, logs or credentials.",
    input: {
      ...scoped,
      ifNoneMatch: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
    },
    access: "read",
  },
  render_codebridge_status: {
    title: "Open KMJ Mission Control",
    description:
      "Open premium KMJ Mission Control with verified tasks and receipts. Optionally include an authorized read-only file tree and tracked Git diff in the Workspace tab. Missing data stays UNKNOWN. Does not write files or execute arbitrary commands; text-only clients keep a compact status.",
    input: {
      ...scoped,
      includeWorkspace: z.boolean().default(false),
    },
    access: "read",
  },
  fleet_overview: {
    title: "Fleet project progress",
    description:
      "Read a bounded cross-device status of account-authorized CodeBridge projects, their actual queue and capacity, and next action. No shell, AI execution, account-plan change, or release claim.",
    input: {
      maxProjects: z.number().int().min(1).max(12).default(8),
    },
    access: "read",
  },
  connection_overview: {
    title: "Check my CodeBridge connections",
    description:
      "One-step account-safe connection doctor: distinguish missing device grant, missing gateway registration, project grant mismatch and offline agent without reconnecting OAuth or exposing credentials.",
    input: {
      expectedDevice: identifier.optional(),
      expectedProject: identifier.optional(),
    },
    access: "read",
  },
  inspect_project: {
    title: "Inspect project",
    description: "Inspect an authorized project and configured quality gates.",
    input: scoped,
    access: "read",
  },
  project_environment: {
    title: "Detect project environment",
    description:
      "Detect bounded project stacks, common frameworks, package managers, and top-level manifests without executing project code.",
    input: scoped,
    access: "read",
  },
  free_first_audit: {
    title: "Free-first spend audit",
    description:
      "Read-only advisory scan of the project's CI configuration (GitHub workflows, CircleCI) for settings that may consume paid minutes or metered services, each with a legal free alternative. Reads repository configuration text only; never executes anything, contacts a provider or reads any provider secret store. Findings never echo repository lines (only fixed text, parsed tokens or allow-listed values) and output redaction is best-effort, because committed workflow text could itself contain a literal secret.",
    input: scoped,
    access: "read",
  },
  policy_catalog: {
    title: "CodeBridge policy catalog",
    description:
      "Read deterministic risk classes and approval metadata for CodeBridge tools and configured project command profiles without exposing raw commands.",
    input: scoped,
    access: "read",
  },
  audit_status: {
    title: "Audit ledger status",
    description:
      "Verify and read bounded integrity status for the authorized project's tamper-evident audit ledger.",
    input: scoped,
    access: "read",
  },
  audit_tail: {
    title: "Audit ledger tail",
    description:
      "Verify and read up to 100 recent secret-free audit evidence records for the authorized project.",
    input: {
      ...scoped,
      limit: z.number().int().min(1).max(100).default(20),
    },
    access: "read",
  },
  large_prompt_plan: {
    title: "Lossless large-prompt fast-path manifest",
    description:
      "Opt-in project-scoped read-only planning for up to 1 MiB of caller-authorized prompt text. Returns only ordered UTF-16 spans, SHA-256 integrity receipts, Markdown fence risk and existing fast-tool recommendations; never echoes/stores prompt text, calls AI, extends ChatGPT context or executes work. Client must retain the original text.",
    input: {
      ...scoped,
      prompt: z.string().min(1).max(1048576),
      chunkChars: z.number().int().min(8192).max(32768).default(16384),
      ifNoneMatch: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .nullable()
        .default(null),
    },
    access: "read",
  },
  hyperspeed_plan: {
    title: "HyperSpeed free agent wave planner",
    description:
      "Model a bounded DAG of up to 64 logical agent tasks, constrained by actual licensed CodeBridge slots, file locks, dependency order and caller-supplied free model pools. Zero inference or execution. Provider quotas remain unverified until connected and authenticated.",
    input: {
      ...scoped,
      allowLocal: z.boolean().default(false),
      tasks: z
        .array(
          z
            .object({
              id: identifier,
              kind: z.enum(["research", "code", "test", "review", "docs"]),
              dependsOn: z.array(identifier).max(64).default([]),
              paths: z.array(z.string().min(1).max(200)).max(32).default(["*"]),
              estimateMinutes: z.number().int().min(1).max(240).default(30),
              priority: z.number().int().min(0).max(100).default(50),
              dataClass: z.enum(["public", "private"]).default("private"),
            })
            .strict(),
        )
        .min(1)
        .max(64),
      pools: z
        .array(
          z
            .object({
              id: identifier,
              kinds: z
                .array(z.enum(["research", "code", "test", "review", "docs"]))
                .max(5),
              enabled: z.boolean(),
              mode: z.enum(["cloud", "local"]),
              canProcessPrivateCode: z.boolean(),
              quotaVerified: z.boolean().default(false),
              remainingRequests: z.number().int().min(0).max(1000000),
              requestsPerMinute: z.number().int().min(1).max(100000),
              unitCostUsd: z.number().min(0).max(100),
            })
            .strict(),
        )
        .max(12),
    },
    access: "read",
  },
  project_progress: {
    title: "Project progress and next action",
    description:
      "Read a project-scoped, redacted progress summary from persisted autopilot tasks and controlled job sessions. Shows precise tracked-task completion, failed jobs, next ready task, and evidence limitations without claiming whole-project or production-release readiness.",
    input: {
      ...scoped,
      recentJobs: z.number().int().min(1).max(20).default(8),
    },
    access: "read",
  },
  coordination_list: {
    title: "Read project agent coordination mailbox",
    description:
      "List bounded notes and replies from authorized project agents. Set latest=true for the newest page, or messageId to read one exact live or archived note with its integrity digest. Do not combine messageId with latest or after. Actor names and PASS/FAIL are caller-reported, not attested. No background work or worker starts.",
    input: {
      ...scoped,
      limit: z.number().int().min(1).max(50).default(25),
      latest: z.boolean().default(false),
      after: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .nullable()
        .default(null),
      messageId: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .nullable()
        .default(null),
    },
    access: "read",
  },
  coordination_post: {
    title: "Send project agent coordination note",
    description:
      "Post one sanitized, idempotent project-scoped issue, proposal, handoff or result for another authorized CodeBridge agent/chat. No code edit, shell, cloud call or automatic task claim.",
    input: {
      ...scoped,
      actor: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/),
      recipient: z
        .string()
        .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/)
        .default("all"),
      requestKey: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/),
      kind: z.enum(["issue", "analysis", "proposal", "handoff", "result"]),
      note: z.string().min(1).max(500),
      replyTo: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .nullable()
        .default(null),
      evidenceSha: z
        .string()
        .regex(/^[a-f0-9]{40}$/)
        .nullable()
        .default(null),
      reportedGate: z
        .enum(["unknown", "pass", "fail", "blocked"])
        .default("unknown"),
    },
    access: "write",
  },
  harness_learning_review: {
    title: "Review evidence-guided agent improvement",
    description:
      "Compare a bounded same-task baseline and candidate for a possible workflow improvement. All metrics are caller-reported, unverified; never calls a model, changes code/policy or auto-adopts.",
    input: harnessEvidence,
    access: "read",
  },
  harness_learning_list: {
    title: "Read scoped historical agent lessons",
    description:
      "List only sanitized, project-scoped reported learning hints. All are unverified, have no prompt authority or automatic tool/deploy permissions. Revoked entries are hidden by default.",
    input: { ...scoped, includeRevoked: z.boolean().default(false) },
    access: "read",
  },
  harness_learning_record: {
    title: "Save candidate improvement for review",
    description:
      "Save a bounded reported improvement hint only if the candidate's claimed metrics beat baseline. Requires writable project, exact revision CAS and idempotency; does not independently verify gates, auto-adopt or execute code.",
    input: {
      ...harnessEvidence,
      requestKey: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/),
      expectedRevision: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .nullable(),
      lesson: z.string().min(5).max(180),
    },
    access: "write",
  },
  harness_learning_revoke: {
    title: "Revoke unsafe or obsolete agent learning hint",
    description:
      "Mark a previously saved project lesson as revoked with exact revision fencing. No deletion or automatic policy/code action.",
    input: {
      ...scoped,
      taskKey: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/),
      requestKey: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/),
      expectedRevision: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .nullable(),
    },
    access: "write",
  },
  compact_session_save: {
    title: "Compact current engineering session (durable checkpoint)",
    description:
      "Save a bounded caller-authored, untrusted project/chat-lane handoff. Preserve reported objective, decisions, constraints, evidence and blockers; they are NOT verified owner-locked policy or execution authority. Reject secrets, transcript dumps and stale revisions. Does not extend ChatGPT context or automatically read chat history.",
    input: {
      ...scoped,
      lane: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/),
      requestKey: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/),
      expectedRevision: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .nullable(),
      objective: z.string().min(1).max(240),
      summary: z.string().min(1).max(1800),
      decisions: z.array(z.string().min(1).max(200)).max(10).default([]),
      constraints: z.array(z.string().min(1).max(200)).max(12).default([]),
      evidence: z.array(z.string().min(1).max(180)).max(10).default([]),
      blockers: z.array(z.string().min(1).max(160)).max(8).default([]),
      nextSteps: z.array(z.string().min(1).max(180)).min(1).max(6),
      missionBinding: z
        .strictObject({
          missionId: z.string().uuid(),
          taskId: z.string().uuid(),
          sourceSha: z.string().regex(/^[a-f0-9]{40}$/),
          policyDigest: z.string().regex(/^[a-f0-9]{64}$/),
        })
        .optional(),
    },
    access: "write",
  },
  compact_session_resume: {
    title: "Resume compact engineering session",
    description:
      "Get a portable, versioned, caller-reported, concise handoff for an authorized project/chat lane. Supply ifNoneMatch for an unchanged-only reply. No secrets, ChatGPT history access, automatic wake, or claims of increased model context window.",
    input: {
      ...scoped,
      lane: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/),
      ifNoneMatch: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
    },
    access: "read",
  },
  chat_continuity_read: {
    title: "Read durable chat continuity checkpoint",
    description:
      "Read a bounded, versioned, untrusted project-and-lane context summary saved by authorized clients. Never a full chat transcript, automatic chat wake or verified task completion.",
    input: {
      ...scoped,
      lane: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/),
    },
    access: "read",
  },
  chat_continuity_save: {
    title: "Save guarded chat continuity checkpoint",
    description:
      "Persist a sanitized, small next-steps summary for one authorized project/chat lane. Requires optimistic revision precondition and idempotency key to prevent lost multi-chat updates; host write approval still applies. Never saves chat transcripts, code or secrets.",
    input: {
      ...scoped,
      lane: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/),
      requestKey: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/),
      expectedRevision: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .nullable(),
      summary: z.string().min(1).max(1000),
      next: z.string().min(1).max(500),
      blockers: z.array(z.string().min(1).max(120)).max(6).default([]),
    },
    access: "write",
  },
  chat_lane_status: {
    title: "Multi-chat work lane status",
    description:
      "List only this authorized project's active collaboration file reservations; never returns lease tokens or private chat content.",
    input: scoped,
    access: "read",
  },
  chat_lane_reserve: {
    title: "Reserve files for a chat lane",
    description:
      "Reserve exact project-relative files or directories for one chat work lane with an expiring idempotent lease. Prevents conflicting CodeBridge edits without blocking unrelated chats. Not a new execution or model quota.",
    input: {
      ...scoped,
      requestKey: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
      paths: z.array(z.string().min(1).max(512)).min(1).max(20),
      ttlSeconds: z.number().int().min(60).max(3600).default(900),
    },
    access: "write",
  },
  chat_lane_release: {
    title: "Release my chat work lane",
    description:
      "Release a project-scoped reservation by its opaque token. Does not terminate other chats or background jobs.",
    input: { ...scoped, leaseToken: z.string().uuid() },
    access: "write",
  },
  local_model_status: {
    title: "Retired local model status (compatibility)",
    description:
      "Retired. ModelFabric-only runtime returns disabled status without local inference or network access.",
    input: scoped,
    access: "read",
  },
  local_model_generate: {
    title: "Retired local generation (compatibility)",
    description:
      "Retired. Do not use for coding; ModelFabric-only runtime rejects local generation.",
    input: {
      ...scoped,
      model: z.string().regex(/^[A-Za-z0-9._:/-]{1,96}$/),
      prompt: z.string().min(1).max(4096),
      maxTokens: z.number().int().min(16).max(512).default(192),
      timeoutSeconds: z.number().int().min(5).max(90).default(45),
      localProcessingApproved: z.literal(true),
    },
    access: "execute",
  },
  worktree_lane_prepare_cached_main: {
    title: "Prepare latest cached main in an isolated worktree",
    description:
      "Create a detached isolated lane at exactly the caller-verified origin/main SHA already cached locally. Never fetches, resets, cleans, or modifies the shared checkout; stale remote refs fail closed.",
    input: {
      ...scoped,
      laneId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/),
      expectedRemoteHead: z.string().regex(/^[a-f0-9]{40}$/),
      approveLocalGitCheckout: z.literal(true),
    },
    access: "execute",
  },
  worktree_lane_refresh_pinned_main: {
    title: "Safely refresh an approved KMJ cached origin/main",
    description:
      "Fetch only the fixed reviewed public Main Platform or ELITE CodeBridge main ref into a private temporary Git ref. Verify the caller-independently-witnessed SHA, insist on fast-forward history and atomically advance only origin/main. Never resets, cleans, checks out, or modifies the owner worktree; this does not run tests, approve a release, or bypass branch protection.",
    input: {
      ...scoped,
      expectedRemoteHead: z.string().regex(/^[a-f0-9]{40}$/),
      approveNetworkFetch: z.literal(true),
    },
    access: "execute",
  },
  freellmapi_status: {
    title: "Retired external router status (compatibility)",
    description:
      "Retired. ModelFabric-only runtime reports disabled without contacting the external router.",
    input: {
      ...scoped,
      includeUsage: z.boolean().default(false),
    },
    access: "read",
  },
  freellmapi_generate: {
    title: "Retired external router generation (compatibility)",
    description:
      "Retired. Do not use; ModelFabric-only runtime rejects legacy generation.",
    input: {
      ...scoped,
      prompt: z.string().min(1).max(4096),
      skillId: z
        .string()
        .regex(/^[a-z][a-z0-9-]{0,63}$/)
        .optional(),
      // Backward compatible: one-click owners explicitly opt into
      // deterministic multi-skill planning instead of manual skill picking.
      autoSkill: z.boolean().default(false),
      task: z.enum(["code", "fast", "reasoning", "general"]).default("general"),
      chain: z
        .string()
        .regex(/^auto:[A-Za-z0-9_-]{1,20}$/)
        .optional(),
      maxTokens: z.number().int().min(16).max(512).default(192),
      timeoutSeconds: z.number().int().min(5).max(90).default(45),
      localProcessingApproved: z.literal(true),
      upstreamCloudApproved: z.literal(true),
    },
    access: "execute",
  },
  worktree_lane_status: {
    title: "Read isolated coding worktrees",
    description:
      "List detached, exact-head Git worktrees in the authorized project's private agent-state folder (up to the device lane limit). No external service.",
    input: scoped,
    access: "read",
  },
  worktree_lane_diagnose: {
    title: "Diagnose broken private coding worktrees (read-only)",
    description:
      "Inspect each bounded private lane independently with categorical path-free errors. No directory creation, git prune, cleanup, force, writes, restarts or secrets; diagnosis never authorizes a mutation.",
    input: scoped,
    access: "read",
  },
  worktree_lane_prepare: {
    title: "Prepare isolated coding worktree",
    description:
      "Explicitly prepare one detached worktree from the authorized project's exact HEAD, without changing main checkout. No cloud or unrestricted shell; repository filters may execute during checkout.",
    input: {
      ...scoped,
      laneId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/),
      expectedHead: z.string().regex(/^[a-f0-9]{40}$/),
      approveLocalGitCheckout: z.literal(true),
    },
    access: "execute",
  },
  worktree_lane_cleanup: {
    title: "Remove unchanged isolated coding worktree",
    description:
      "Explicitly remove only the named pristine disposable worktree at the pinned HEAD; rejects tracked or untracked changes, new commits and path tricks; never force-deletes.",
    input: {
      ...scoped,
      laneId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/),
      confirmLaneId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/),
      expectedHead: z.string().regex(/^[a-f0-9]{40}$/),
    },
    access: "execute",
  },
  execution_capacity: {
    title: "Execution capacity",
    description:
      "Read bounded resource-aware job capacity for the authorized project, including memory, disk, CPU load, active/queued jobs, and effective concurrency.",
    input: scoped,
    access: "read",
  },
  verification_plan: {
    title: "Smart verification plan",
    description:
      "Select deterministic targeted or full configured quality gates from bounded Git change classes and detected project stacks. Optionally inspect up to eight selected files for strict manifest errors and possible merge markers before coding. Returns digests and issue codes, no source excerpts or repository execution.",
    input: {
      ...scoped,
      preflightPaths: z
        .array(z.string().min(1).max(240))
        .min(1)
        .max(8)
        .optional(),
    },
    access: "read",
  },
  project_snapshot: {
    title: "Project snapshot",
    description:
      "Read project capabilities, a bounded top-level directory map, and Git working-tree status in one round trip.",
    input: {
      ...scoped,
      maxEntries: z.number().int().min(1).max(100).default(50),
    },
    access: "read",
  },
  chat_workspace_open: {
    title: "Open or resume a local-first AI chat workspace",
    description:
      "At the start OR middle of a ChatGPT, Claude, Gemini or IDE conversation, call this read-only tool after verifying the authorized device/project, especially when a user switches tasks, resumes a lane, or asks to use CodeBridge features. It returns bounded workspace, jobs, checkpoint, capabilities and recommended nextTools. Follow capabilities: an advertised MCP tool may be UNKNOWN_TOOL on an older enrolled agent; do not retry unsupported tools or invent success. Use ifNoneMatch for unchanged-only replies. No host transcript access, auto-wake, automatic approvals, paid inference or unrestricted browser control.",
    input: {
      ...scoped,
      lane: z
        .string()
        .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/)
        .default("main"),
      ifNoneMatch: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      maxEntries: z.number().int().min(5).max(40).default(30),
      recentJobs: z.number().int().min(1).max(8).default(5),
    },
    access: "read",
  },
  workspace_home: {
    title: "Open my CodeBridge workspace",
    description:
      "Show project identity, detected stacks, safe file explorer and recent project-owned sessions in one read-only view. No system shell, credential access or changes.",
    input: {
      ...scoped,
      maxDepth: z.number().int().min(0).max(3).default(2),
      maxEntries: z.number().int().min(5).max(100).default(50),
      recentJobs: z.number().int().min(1).max(20).default(5),
    },
    access: "read",
  },
  fast_context: {
    title: "Fast project context",
    description:
      "Read project metadata, Git status, and bounded autopilot state through one MCP call. The gateway composes existing read-only agent tools so older agents can benefit without a runtime upgrade.",
    input: {
      ...scoped,
      autopilotLimit: z.number().int().min(1).max(20).default(10),
    },
    access: "read",
  },
  fast_read_batch: {
    title: "Fast read batch",
    description:
      "Run up to eight allowlisted read-only checks through one MCP call. Choose responseMode=auto for adaptive byte-saving summaries on large read results while keeping small results intact; responseMode=compact always returns SHA-256 receipts and safe hints. Default full preserves legacy behavior; no result details are cached.",
    input: {
      ...scoped,
      responseMode: z.enum(["full", "compact", "auto"]).default("full"),
      calls: z
        .array(
          z.object({
            key: identifier,
            tool: fastReadTool,
            args: z.record(z.unknown()).default({}),
          }),
        )
        .min(1)
        .max(8),
    },
    access: "read",
  },
  list_directory: {
    title: "List directory",
    description:
      "List up to 500 non-sensitive entries in one directory inside an authorized project.",
    input: { ...scoped, path: z.string().max(1024).default("") },
    access: "read",
  },
  project_tree: {
    title: "Explore project folders",
    description:
      "Browse a bounded, recursive tree of approved project files and directories without listing hidden secrets, following symlinks, or leaving the authorized root.",
    input: {
      ...scoped,
      path: z.string().max(1024).default(""),
      maxDepth: z.number().int().min(0).max(5).default(3),
      maxEntries: z.number().int().min(1).max(200).default(100),
    },
    access: "read",
  },
  project_integrity_manifest: {
    title: "Project file integrity manifest",
    description:
      "Read a deterministic bounded summary of approved text file SHA-256 hashes, byte counts, and coverage without transferring source contents, touching Git index, or executing project code. Partial scans are explicitly marked.",
    input: {
      ...scoped,
      path: z.string().max(1024).default(""),
      maxDepth: z.number().int().min(0).max(5).default(2),
      maxFiles: z.number().int().min(1).max(60).default(40),
    },
    access: "read",
  },
  project_file_info: {
    title: "Project file details",
    description:
      "Read safe file metadata (size and modified date) from one authorized project file without returning file contents.",
    input: file,
    access: "read",
  },
  checkpoint_create: {
    title: "Save file checkpoint",
    description:
      "Save a limited private checkpoint of one authorized UTF-8 project file only when its current SHA-256 matches. Never capture recognized secrets.",
    input: {
      ...file,
      requestKey: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
      expectedHash: z.string().regex(/^[a-f0-9]{64}$/),
    },
    access: "write",
  },
  checkpoint_restore_plan: {
    title: "Compare checkpoint before recovery",
    description:
      "Compare a saved private checkpoint with the current authorized file hash; does not change project files or authorize rollback.",
    input: {
      ...scoped,
      requestKey: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
    },
    access: "read",
  },
  create_project_directory: {
    title: "Create project folder",
    description:
      "Create one missing directory within an already-authorized writable project. Parent directory must exist; no arbitrary root, shell, symlink or dependency-folder traversal.",
    input: file,
    access: "write",
  },
  move_project_file: {
    title: "Move or rename project file",
    description:
      "Copy one bounded approved file to a previously nonexistent destination inside the same writable project, verify SHA-256 and remove the original. Existing destination is never overwritten.",
    input: {
      ...scoped,
      from: z.string().min(1).max(1024),
      to: z.string().min(1).max(1024),
      expectedHash: z.string().regex(/^[a-f0-9]{64}$/),
    },
    access: "write",
  },
  copy_project_file: {
    title: "Copy project file",
    description:
      "Duplicate one bounded, hash-verified file within the same authorized writable project. Requires an unused destination and never removes or overwrites the source.",
    input: {
      ...scoped,
      from: z.string().min(1).max(1024),
      to: z.string().min(1).max(1024),
      expectedHash: z.string().regex(/^[a-f0-9]{64}$/),
    },
    access: "write",
  },
  browser_agentic_observe: {
    title: "Owner-approved Browsentic read-only browser observation",
    description:
      "Optional SHA-pinned local Browsentic MCP observation of the already-open KMJ Main Platform browser tab. Checks exact HTTPS origin and path; returns only bounded element counts, not text, URLs with secrets, screenshots, cookies, credentials or interactive actions. Operator must enable and pair separately. Not visual QA.",
    input: {
      ...scoped,
      target: z.literal("kmj_owner_browser"),
      requestKey: z.string().min(1).max(128),
    },
    access: "execute",
  },
  browser_runtime_status: {
    title: "Local browser engine readiness",
    description:
      "Read-only, credential-free readiness of locally installed Chromium/Edge and pinned Moli engines for this authorized device. Shows deterministic text/visual QA selection and honest limitations, never executable paths, profiles, environment secrets, cookies or remote browser endpoints. No browser launches, downloads or cloud calls.",
    input: scoped,
    access: "read",
  },
  browser_fast_probe: {
    title: "Fast public browser probe (Moli with Chrome fallback)",
    description:
      "Queue one fixed-origin anonymous public-site semantic extraction via separately pinned Moli 1.1.18, falling back to the established Chrome nine-screenshot QA when Moli is absent, incompatible or fails. No caller URL, scripts, local/private-network navigation, credentials or worker-slot bypass. EXTRACTION_PASS is not full visual QA.",
    input: {
      ...scoped,
      target: z.literal("kmj_public"),
      requestKey: z.string().min(1).max(128),
    },
    access: "execute",
  },
  browser_fast_probe_receipt: {
    title: "Verified Moli/Chrome fast QA receipt",
    description:
      "Read only SHA-bound private extraction metadata or nine verified Chrome fallback screenshot hashes from a completed project-authorized fast browser job. No HTML, cookies, screenshot bytes, scripts or arbitrary paths.",
    input: { ...scoped, job: identifier },
    access: "read",
  },
  browser_qa_start: {
    title: "Live public browser QA",
    description:
      "Queue authenticated CodeBridge work for real anonymous Chrome/Edge public-site checks at fixed KMJ Main Platform URLs in desktop, tablet and mobile viewports. Captures nine private screenshots and HTTP/layout/JS evidence without touching the checkout, opening arbitrary URLs, or accessing owner sessions. Job status can be read while other project work continues; one free-plan agent still has one execution slot.",
    input: {
      ...scoped,
      target: z.literal("kmj_public"),
      requestKey: z.string().min(1).max(128),
    },
    access: "execute",
  },
  browser_qa_receipt: {
    title: "Browser QA evidence receipt",
    description:
      "Read a finished private browser QA receipt from a known job: fixed public routes, viewport result codes and screenshot hashes or bounded semantic diagnostics. An optional earlier same-engine job returns same-route semantic count deltas or bounded PNG pixel-difference evidence. No image bytes, page text, browser cookies or credentials.",
    input: { ...scoped, job: identifier, baselineJob: identifier.optional() },
    access: "read",
  },
  list_project_jobs: {
    title: "Project sessions and jobs",
    description:
      "List bounded recent CodeBridge execution sessions for the authorized project without returning command output, arguments, or environment secrets.",
    input: {
      ...scoped,
      limit: z.number().int().min(1).max(100).default(20),
      state: z
        .enum([
          "all",
          "running",
          "queued",
          "succeeded",
          "failed",
          "cancelled",
          "timed_out",
          "interrupted",
        ])
        .default("all"),
      cursor: z
        .string()
        .regex(/^[a-zA-Z0-9-]{1,128}$/)
        .nullable()
        .default(null),
    },
    access: "read",
  },
  repo_intelligence: {
    title: "Repository intelligence",
    description:
      "Find bounded deterministic lexical symbol definitions and references inside the authorized project without uploading repository content or invoking an AI model.",
    input: {
      ...scoped,
      identifier: z.string().regex(/^[A-Za-z_$][A-Za-z0-9_$]{0,79}$/),
      operation: z.enum(["definitions", "references", "both"]).default("both"),
      maxFiles: z.number().int().min(1).max(200).default(80),
      maxResults: z.number().int().min(1).max(500).default(200),
    },
    access: "read",
  },
  repo_map: {
    title: "Repository map",
    description:
      "Build a bounded deterministic map of important project files and symbols without using an AI model.",
    input: {
      ...scoped,
      query: z.string().max(120).default(""),
      // Optional strict subtree for multi-pass audits; no traversal/links.
      // Older clients still map the entire authorized project by default.
      pathPrefix: z.string().max(120).default(""),
      pageOffset: z.number().int().min(0).max(999).default(0),
      expectedInventoryDigest: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      maxFiles: z.number().int().min(1).max(200).default(80),
      maxSymbolsPerFile: z.number().int().min(1).max(50).default(12),
    },
    access: "read",
  },
  context_pack: {
    title: "Context pack",
    description:
      "Build a deterministic delta-first coding context pack from Git changes, repository relevance and bounded file excerpts. Micro caps source excerpts at 4 KiB. Supply responseDigest from the last full authorized response as ifNoneMatch for an unchanged-only reply after fresh revalidation.",
    input: {
      ...scoped,
      query: z.string().max(120).default(""),
      budget: contextBudget.default("medium"),
      ifNoneMatch: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
    },
    access: "read",
  },
  git_status: {
    title: "Git status",
    description: "Read Git working-tree status for an authorized project.",
    input: scoped,
    access: "read",
  },
  git_diff: {
    title: "Git diff",
    description:
      "Read a bounded redacted working-tree diff for tracked files in an authorized project without invoking external diff helpers.",
    input: scoped,
    access: "read",
  },
  git_log: {
    title: "Git log",
    description:
      "Read up to 50 recent commits from the authorized repository with bounded output.",
    input: {
      ...scoped,
      limit: z.number().int().min(1).max(50).default(20),
    },
    access: "read",
  },
  git_show: {
    title: "Git show",
    description:
      "Read one bounded commit summary and patch by full or abbreviated hexadecimal commit id.",
    input: {
      ...scoped,
      commit: z.string().regex(/^[a-f0-9]{7,40}$/i),
    },
    access: "read",
  },
  git_index_probe: {
    title: "Inspect Git index/worktree EOL mismatch",
    description:
      "Read only Git's staged blob identity and a bounded authorized UTF-8 file's raw/LF-normalized blob SHA-1 hashes. Diagnose modified files after an atomic content restore without changing Git index, files, or running diff helpers.",
    input: file,
    access: "read",
  },
  git_reconcile_main: {
    title: "Reconcile merged main",
    description:
      "Fast-forward a writable authorized checkout to an exact origin/main commit only when every tracked working-tree byte already matches that commit and no untracked files exist.",
    input: {
      ...scoped,
      expectedRemoteHead: z.string().regex(/^[a-f0-9]{40}$/i),
    },
    access: "execute",
  },
  hyperindex_status: {
    title: "Inspect project HyperIndex availability",
    description:
      "Inspect local index presence without creating files. Presence does not attest index integrity or freshness. Windows persistence remains unavailable until ACL validation is implemented.",
    input: { ...scoped },
    access: "read",
  },
  hyperindex_build: {
    title: "Build bounded project HyperIndex",
    description:
      "Explicitly create and reconcile a private on-device SQLite index of policy-approved redacted project text. Bounded to 2000 entries and 8 MiB scanned text; no source upload or external service.",
    input: { ...scoped },
    access: "execute",
  },
  hyperindex_search: {
    title: "Search project HyperIndex with safe fallback",
    description:
      "Search literal text with policy revalidation and explicit coverage. Optional additionalQueries (1-5 distinct terms) uses one fresh bounded live scan, including Windows, with maxResults 1-16 per query. Single-query mode reconciles an existing index or safely falls back. No automatic index setup or guaranteed speedup.",
    input: {
      ...scoped,
      query: z.string().min(1).max(200),
      additionalQueries: z
        .array(z.string().min(1).max(200))
        .min(1)
        .max(5)
        .optional(),
      maxResults: z.number().int().min(1).max(100).optional(),
    },
    access: "read",
  },
  search_code: {
    title: "Search code",
    description:
      'Search literal text in allowed project files with bounded results. Optional pathPrefix (an existing project directory), extensions (for example [".js"]), caseSensitive and maxResults (1-100) narrow the search; the same path, symlink and secret-file rules apply.',
    input: {
      ...scoped,
      query: z.string().min(1).max(200),
      pathPrefix: z.string().min(1).max(1024).optional(),
      extensions: z
        .array(z.string().regex(/^\.[A-Za-z0-9]{1,10}$/))
        .min(1)
        .max(10)
        .optional(),
      caseSensitive: z.boolean().optional(),
      maxResults: z.number().int().min(1).max(100).optional(),
    },
    access: "read",
  },
  studio_desktop_evidence_image: {
    title: "Read approved Studio screenshot evidence",
    description:
      "Return the bounded, hash-pinned actual PNG from a prior authorized P520 Calibration Studio capture. No caller file path, arbitrary screenshot, activation, focus, or camera access. Requires the capture evidence ID and SHA-256; larger screenshots fail closed.",
    input: {
      ...scoped,
      evidenceId: z.string().regex(/^[a-f0-9]{32}$/),
      expectedSha256: z.string().regex(/^[a-f0-9]{64}$/),
    },
    access: "read",
  },
  read_file: {
    title: "Read file",
    description:
      "Read a bounded UTF-8 project file and its SHA-256 precondition.",
    input: file,
    access: "read",
  },
  read_file_tail: {
    title: "Read recent project file lines",
    description:
      "Return only the last 1–200 lines of one approved UTF-8 project file, bounded to 8192 characters and redacted; never run a shell, follow links or expose unrelated host files.",
    input: {
      ...file,
      maxLines: z.number().int().min(1).max(200).default(40),
    },
    access: "read",
  },
  read_file_range: {
    title: "Read file range",
    description:
      "Read a bounded line range from an authorized UTF-8 file while returning the full-file SHA-256 precondition.",
    input: {
      ...file,
      startLine: z.number().int().min(1).default(1),
      maxLines: z.number().int().min(1).max(500).default(200),
    },
    access: "read",
  },
  read_files_batch: {
    title: "Read files batch",
    description:
      "Read up to 20 authorized UTF-8 files or line ranges in one round trip with per-file hashes.",
    input: {
      ...scoped,
      files: z
        .array(
          z.object({
            path: z.string().min(1).max(1024),
            startLine: z.number().int().min(1).optional(),
            maxLines: z.number().int().min(1).max(500).optional(),
          }),
        )
        .min(1)
        .max(20),
    },
    access: "read",
  },
  preview_file: {
    title: "KMJ • Preview guarded file change",
    description:
      "Read-only validation of a proposed change. No write or ChatGPT write approval is requested for preview.",
    input: patch,
    access: "read",
  },
  write_file: {
    title: "KMJ • Apply guarded single-file change",
    description:
      "Write ONE authorized file with SHA-256 precondition, or create with null. For multiple files prefer write_files_atomic to minimize separate host write approvals; host decides prompts.",
    input: patch,
    access: "write",
  },
  inspect_large_file: {
    title: "KMJ • Inspect bounded large file hash",
    description:
      "Read only the SHA-256 and size of a guarded UTF-8 file up to 2 MiB, never its full contents.",
    input: file,
    access: "read",
  },
  read_large_file_range: {
    title: "KMJ • Read bounded large-file line range",
    description:
      "Return a redacted 8 KiB maximum line slice from a guarded UTF-8 file up to 2 MiB with whole-file SHA-256.",
    input: {
      ...file,
      startLine: z.number().int().min(1).optional(),
      maxLines: z.number().int().min(1).max(100).optional(),
    },
    access: "read",
  },
  edit_large_file: {
    title: "KMJ • Guarded large-file fragment edit",
    description:
      "Atomically replace exactly one unique fragment in a UTF-8 project file up to 2 MiB. Requires whole-file SHA-256, protected bindings, writable scope, and lease admission; returns only hashes.",
    input: {
      ...file,
      oldText: z.string().min(1).max(65536),
      newText: z.string().max(65536),
      leaseToken: z.string().uuid().optional(),
      expectedHash: z.string().regex(/^[a-f0-9]{64}$/),
    },
    access: "write",
  },
  edit_file: {
    title: "KMJ • Apply exact fragment edit",
    description:
      "Write ONE exact, unique fragment inside an authorized project with SHA-256 verification. For a multi-file change prefer a single write_files_atomic call.",
    input: {
      ...file,
      oldText: z.string().min(1).max(65536),
      newText: z.string().max(65536),
      leaseToken: z.string().uuid().optional(),
      expectedHash: z.string().regex(/^[a-f0-9]{64}$/),
    },
    access: "write",
  },
  write_files_atomic: {
    title: "KMJ • Apply guarded multi-file batch",
    description:
      "Preferred multi-file write: apply 1–50 authorized SHA-256-guarded file changes in ONE atomic transaction and ONE tool invocation. Preview and review first. Never bypass ChatGPT host approval; may reduce repetitive write prompts.",
    input: {
      ...scoped,
      leaseToken: z.string().uuid().optional(),
      changes: z
        .array(
          z.object({
            path: z.string().min(1).max(1024),
            content: z.string().max(262144),
            expectedHash: z
              .string()
              .regex(/^[a-f0-9]{64}$/)
              .nullable(),
          }),
        )
        .min(1)
        .max(50),
    },
    access: "write",
  },
  model_inventory: {
    title: "Owner model registry inventory",
    description:
      "Read-only inventory of the owner-declared model registry on this device (agent config), optionally overlaid with the LIVE local FreeLLMAPI catalog: a model not positively ready is demoted. Listing a model is NOT proof it is free or approved; no model is invoked and no host-chat model is switched. An unreadable requested overlay fails instead of falling back.",
    input: {
      ...scoped,
      liveRouterOverlay: z.boolean().default(false),
    },
    access: "read",
  },
  browser_grant_status: {
    title: "Browser local grant status",
    description:
      "Read-only list of active in-memory browser grants for this device/project (origin, scopes, expiry). Grants can only be issued by the trusted host, never through MCP: this tool cannot create, extend or use a grant and launches no browser. An empty list means no browser action is authorized.",
    input: { ...scoped },
    access: "read",
  },
  skill_recommendations: {
    title: "Recommend engineering skill packs",
    description:
      "Deterministically select bounded vendor-neutral engineering workflows from the task objective, changed paths and an optional failure summary. No model call or repository upload is used.",
    input: {
      ...scoped,
      objective: z.string().min(1).max(4096),
      changedFiles: z.array(z.string().min(1).max(1024)).max(50).default([]),
      failureSummary: z.string().max(4096).default(""),
      observations: z
        .array(
          z
            .object({
              eventId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{7,63}$/),
              project: identifier,
              sessionId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{7,63}$/),
              skill: z.enum([
                "security-hardening",
                "debugging",
                "tdd",
                "release-readiness",
              ]),
              kind: z.enum([
                "ci_failure",
                "user_correction",
                "repeated_work",
                "skill_gap",
              ]),
              causeCode: z.string().regex(/^[A-Z][A-Z0-9_]{3,47}$/),
              evidence: z.enum(["REPRODUCED", "USER_CONFIRMED", "UNVERIFIED"]),
            })
            .strict(),
        )
        .max(32)
        .optional(),
    },
    access: "read",
  },
  model_route_plan: {
    title: "Intelligent zero-cost model route plan",
    description:
      "Read-only zero-cost AI-chat route planning. Choose verified-free-cloud-only to forbid local fallback; every cloud requires owner approval, fresh healthy zero-price metadata, exact OpenRouter :free ID if applicable, private-code permission and quota. Caller metadata is NOT trusted billing proof; host must reverify before any real request. Optional liveRouterOverlay demotes models (ids must equal FreeLLMAPI catalog ids) that the local router does not report ready. No model invocation or host-chat switching.",
    input: {
      ...scoped,
      models: z
        .array(
          z.object({
            id: z.string().min(1).max(96),
            provider: z.string().min(1).max(96),
            kind: z.enum(["local", "cloud"]),
            free: z.boolean(),
            privateCodeAllowed: z.boolean(),
            enabled: z.boolean().optional(),
            health: z.enum(["ok", "error", "unknown"]).optional(),
            modelsDiscoveredAtMs: z.number().int().min(0).optional(),
            available: z.boolean().optional(),
            contextWindow: z.number().int().positive().max(1_000_000),
            capabilities: z.array(z.string().min(1).max(32)).max(16),
            qualityScore: z.number().min(0).max(100).optional(),
            reliabilityPct: z.number().min(0).max(100).optional(),
            p95LatencyMs: z.number().min(0).max(120000).optional(),
            freeTierVerified: z.boolean().optional(),
            costPerMillionTokensUsd: z.number().min(0).optional(),
            // Owner-declared free-tier ceilings; the planner counts observed
            // requests against them and demotes a model near its limit.
            limits: z
              .object({
                perMinute: z.number().int().min(1).max(1_000_000).optional(),
                perDay: z.number().int().min(1).max(1_000_000).optional(),
              })
              .strict()
              .optional(),
          }),
        )
        .min(1)
        .max(64),
      task: z.object({
        currentModelId: z
          .string()
          .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,95}$/)
          .optional(),
        capability: z
          .string()
          .regex(/^[a-z][a-z0-9-]{0,31}$/)
          .default("coding"),
        inputTokens: z.number().int().min(0).max(1_000_000),
        maxOutputTokens: z.number().int().min(1).max(1_000_000),
        strategy: z
          .enum([
            "local-first",
            "approved-free-cloud-first",
            "verified-free-cloud-only",
            "fastest",
            "highest-quality",
          ])
          .default("approved-free-cloud-first"),
        cloudApproved: z.boolean().default(false),
        privateCode: z.boolean().default(true),
      }),
      // Opt-in: overlay the LIVE FreeLLMAPI router catalog on `models`. A model
      // whose id is not positively ready in that catalog is demoted out of
      // routing (deny by default). Planning only: no generation, no cost proof.
      liveRouterOverlay: z.boolean().default(false),
      quotaState: z
        .record(
          z.object({
            remainingRequests: z.number().int().min(0).nullable().optional(),
            remainingTokens: z.number().int().min(0).nullable().optional(),
            resetRequestsAt: z.number().int().min(0).nullable().optional(),
            resetTokensAt: z.number().int().min(0).nullable().optional(),
            cooldownUntil: z.number().int().min(0).optional(),
            limitRequests: z.number().int().min(0).nullable().optional(),
            dayKey: z
              .string()
              .regex(/^\d{4}-\d{2}-\d{2}$/)
              .nullable()
              .optional(),
            dayCount: z.number().int().min(0).max(1_000_000).optional(),
            hits: z.array(z.number().int().min(0)).max(1000).optional(),
          }),
        )
        .default({}),
    },
    access: "read",
  },
  mission_compile: {
    title: "Compile mission",
    description:
      "Persist a structured engineering mission and materialize its dependency-aware task DAG into resumable autopilot work.",
    input: {
      ...scoped,
      key: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
      objective: z.string().min(1).max(8192),
      acceptanceCriteria: z.array(z.string().min(1).max(1024)).max(30),
      requirements: z.object({
        security: z.array(z.string().max(512)).max(20).default([]),
        reliability: z.array(z.string().max(512)).max(20).default([]),
        performance: z.array(z.string().max(512)).max(20).default([]),
        documentation: z.array(z.string().max(512)).max(20).default([]),
      }),
      tasks: z
        .array(
          z.object({
            key: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
            objective: z.string().min(1).max(8192),
            priority: z.number().int().min(-100).max(100).default(0),
            dependsOn: z
              .array(z.string().regex(/^[A-Za-z0-9._-]{1,64}$/))
              .max(20)
              .default([]),
          }),
        )
        .min(1)
        .max(50),
      ownerGates: z.array(z.string().min(1).max(1024)).max(20).default([]),
      definitionOfDone: z.string().min(1).max(4096),
      specification: z
        .object({
          mode: z.enum(["feature", "bug"]),
          sourceSha: z.string().regex(/^[a-f0-9]{40}$/),
          policyDigest: z.string().regex(/^[a-f0-9]{64}$/),
          constitution: z.array(z.string().min(1).max(512)).min(1).max(20),
          taskCriteria: z
            .array(
              z.object({
                key: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
                criteria: z
                  .array(z.number().int().min(0).max(29))
                  .min(1)
                  .max(30),
              }),
            )
            .min(1)
            .max(50),
        })
        .strict()
        .optional(),
      aiBudget: z
        .enum(["economical", "balanced", "maximum_assurance"])
        .default("balanced"),
    },
    access: "write",
  },
  mission_status: {
    title: "Mission status",
    description:
      "Read one persisted mission, task DAG state, acceptance criteria and mapped evidence.",
    input: { ...scoped, mission: identifier },
    access: "read",
  },
  mission_context_review: {
    title:
      "Review exact source and policy-catalog freshness for a saved mission",
    description:
      "Read-only same-project verification of mission task, stable Git HEAD, clean checkout and current policy-catalog digest. A matching result is not owner approval, a permission grant, an executable lease or signed runtime proof.",
    input: {
      ...scoped,
      binding: z
        .object({
          missionId: z
            .string()
            .regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/),
          taskId: z
            .string()
            .regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/),
          sourceSha: z.string().regex(/^[a-f0-9]{40}$/),
          policyDigest: z.string().regex(/^[a-f0-9]{64}$/),
        })
        .strict(),
    },
    access: "read",
  },
  mission_action_preflight: {
    title: "Preview the next action against the exact mission task",
    description:
      "Read-only, non-authorizing intent preflight. Compare proposed edit, test or publish action, exact task ID and pinned SHA256 of the canonical task objective to the live same-project mission, Git HEAD, clean worktree and policy catalogue. Stale or foreign task context cannot be called ready. Never claims an executable lease, owner approval, source-processing consent, signed runtime or ChatGPT host control; does not start work.",
    input: {
      ...scoped,
      binding: z
        .object({
          missionId: z
            .string()
            .regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/),
          taskId: z
            .string()
            .regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/),
          sourceSha: z.string().regex(/^[a-f0-9]{40}$/),
          policyDigest: z.string().regex(/^[a-f0-9]{64}$/),
        })
        .strict(),
      requestedTaskId: z.string().uuid(),
      expectedObjectiveSha256: z.string().regex(/^[a-f0-9]{64}$/),
      requestedAction: z.enum(["edit", "test", "publish"]),
    },
    access: "read",
  },
  mission_evidence: {
    title: "Record mission evidence",
    description:
      "Attach bounded redacted evidence to one acceptance criterion in a persisted mission.",
    input: {
      ...scoped,
      mission: identifier,
      criterionIndex: z.number().int().min(0).max(29),
      evidence: z.string().min(1).max(4096),
    },
    access: "write",
  },
  autopilot_status: {
    title: "Autopilot status",
    description:
      "Read persistent autonomous-work state, including the next dependency-ready task.",
    input: {
      ...scoped,
      limit: z.number().int().min(1).max(100).default(50),
    },
    access: "read",
  },
  autopilot_continuation_status: {
    title: "Read automatic task-continuation handoff status",
    description:
      "Verify the event-driven local coordination bridge and durable project handoffs after task completion or blockers. Existing opt-in workers continue approved work; ChatGPT itself is not automatically awakened or executed.",
    input: scoped,
    access: "read",
  },
  autopilot_repair_candidate: {
    title: "Review SHA-verified isolated repair candidate",
    description:
      "Read only: verify a previously completed deterministic repair or local-first coding checkpoint, exact detached worktree, safe allowlisted diff, SHA-256 and optional redacted preview. Never applies, commits, publishes or deploys a patch.",
    input: {
      ...scoped,
      task: identifier,
      includePatch: z.boolean().default(false),
    },
    access: "read",
  },
  autoops_fixed_maintenance_request: {
    title: "Run the owner-enrolled fixed Elite AutoOps maintenance job",
    description:
      "Run only the existing pinned maintenance playbook via the root-owned host socket after explicit owner confirmation. Requires existing execute permission. No shell, path, unit selection, job parameters, signing or production deployment. Returns only a bounded independently checked receipt; a request is not proof of autonomous operation.",
    input: {
      ...scoped,
      confirmation: z.literal("RUN_FIXED_KMJ_AUTOOPS_MAINTENANCE"),
    },
    access: "execute",
  },
  autopilot_worker_runtime_status: {
    title: "Read real agent worker startup status",
    description:
      "Report configured versus actually started CodeBridge gate, isolated repair, GitHub CI watcher, offline draft and local-first coding worker loops for this enrolled project. Dedicated single-project agents also report current process memory and lifetime CPU counters. No secrets, tokens, commands or false deployment claims.",
    input: scoped,
    access: "read",
  },
  autopilot_enqueue: {
    title: "Enqueue autopilot task",
    description:
      "Persist a bounded project-scoped autonomous task with dependency and idempotency metadata.",
    input: {
      ...scoped,
      key: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
      objective: z.string().min(1).max(8192),
      priority: z.number().int().min(-100).max(100).default(0),
      dependsOn: z.array(identifier).max(20).default([]),
    },
    access: "write",
  },
  autopilot_claim: {
    title: "Claim next autopilot task",
    description:
      "Claim the highest-priority dependency-ready task, or an explicitly selected dependency-ready task in this project, as a time-bounded lease. Returns leaseToken: pass it to checkpoint/wait/complete (checkpoints renew the lease). An unavailable selected task returns null without claiming another task. Expired leases return to the queue.",
    input: {
      ...scoped,
      task: z.string().uuid().optional(),
      holder: z
        .string()
        .regex(/^[A-Za-z0-9._:@\/# -]{1,96}$/)
        .optional(),
    },
    access: "write",
  },
  autopilot_local_draft: {
    title: "Retired local AI draft (compatibility)",
    description:
      "Retired. ModelFabric-only runtime does not generate local drafts. Existing authorized draft checkpoints may still be read.",
    input: {
      ...scoped,
      task: z.string().uuid(),
      model: z.string().regex(/^[A-Za-z0-9._:/-]{1,96}$/),
      maxTokens: z.number().int().min(32).max(512).default(256),
      timeoutSeconds: z.number().int().min(5).max(90).default(45),
      localProcessingApproved: z.literal(true),
      leaseToken: z.string().uuid().optional(),
    },
    access: "execute",
  },
  autopilot_checkpoint: {
    title: "Checkpoint autopilot task",
    description:
      "Persist bounded resumable progress for a running autonomous task.",
    input: {
      ...scoped,
      task: identifier,
      summary: z.string().max(8192),
      next: z.string().max(8192),
      leaseToken: z.string().uuid().optional(),
    },
    access: "write",
  },
  autopilot_wait: {
    title: "Pause autopilot task",
    description:
      "Move one running task to waiting while allowing independent queued work to continue.",
    input: {
      ...scoped,
      task: identifier,
      reason: z.string().min(1).max(4096),
      leaseToken: z.string().uuid().optional(),
      // Opt-in typed handoff; no arbitrary text becomes an execution command.
      blockerCode: z.enum(BLOCKER_CODES).optional(),
    },
    access: "write",
  },
  autopilot_resume: {
    title: "Resume autopilot task",
    description:
      "Return a waiting autonomous task to the dependency-ready queue.",
    input: { ...scoped, task: identifier },
    access: "write",
  },
  autopilot_complete: {
    title: "Complete autopilot task",
    description:
      "Record a terminal autonomous-task result without executing arbitrary commands.",
    input: {
      ...scoped,
      task: identifier,
      state: z.enum(["succeeded", "failed", "cancelled"]),
      result: z.string().max(8192),
      leaseToken: z.string().uuid().optional(),
    },
    access: "write",
  },
  supervisor_status: {
    title: "Supervisor service status",
    description:
      "Read bounded status for an allowlisted local CodeBridge service.",
    input: { ...scoped, service: supervisorService },
    access: "read",
  },
  supervisor_logs: {
    title: "Supervisor service logs",
    description:
      "Read up to 200 redacted journal lines for an allowlisted local CodeBridge service.",
    input: {
      ...scoped,
      service: supervisorService,
      lines: z.number().int().min(1).max(200).default(80),
    },
    access: "read",
  },
  supervisor_config_validate: {
    title: "Validate CodeBridge config",
    description:
      "Validate one fixed CodeBridge configuration file without returning its contents.",
    input: { ...scoped, service: supervisorService },
    access: "read",
  },
  supervisor_disk_space: {
    title: "Supervisor disk space",
    description:
      "Read bounded disk-space information for the fixed CodeBridge state filesystem.",
    input: scoped,
    access: "read",
  },
  supervisor_project_status: {
    title: "Managed project status",
    description:
      "Read bounded local checkout state for the already-authorized project. The supervisor derives the managed filesystem root; no path or repository can be supplied.",
    input: scoped,
    access: "read",
  },
  supervisor_device_status: {
    title: "Device resource status",
    description:
      "Read a bounded device resource snapshot from the local CodeBridge supervisor, including CPU count, memory, load, uptime, platform, architecture, hostname, and Node runtime version.",
    input: scoped,
    access: "read",
  },
  supervisor_main_platform_staging_status: {
    title: "Main Platform staging deployment readiness",
    description:
      "Read only root-owned, fixed-script staging deployment approval and exact current release; no commands, paths, secrets, or deploys.",
    input: scoped,
    access: "read",
  },
  supervisor_main_platform_staging_deploy: {
    title: "Start approved, fixed Main Platform staging deployment",
    description:
      "Start a separately owner-installed, root-attested systemd staging unit. Requires exact approved SHA, exact previous staging SHA and explicit confirmation; no arbitrary shell or production cutover. Accepted is not a deployment PASS.",
    input: {
      ...scoped,
      approvedSha: z.string().regex(/^[a-f0-9]{40}$/),
      expectedCurrentSha: z.string().regex(/^[a-f0-9]{40}$/),
      confirmation: z.literal("DEPLOY_APPROVED_STAGING_RELEASE"),
    },
    access: "execute",
  },
  supervisor_main_platform_production_status: {
    title: "Main Platform production release status",
    description:
      "Read fixed KMJ-elite production release pointer, pre-approved immutable SHA, Nginx/PHP health and guarded operator-installed deployment unit availability. No command, path, environment, secret or release target can be supplied.",
    input: scoped,
    access: "read",
  },
  supervisor_main_platform_maintenance_status: {
    title: "Main Platform maintenance readiness",
    description:
      "Read fixed KMJ-elite backup and health one-shot/timer systemd states through the privileged Supervisor. No caller-selected units, shell, secrets, backup transfer, service restarts or production release approval.",
    input: scoped,
    access: "read",
  },
  supervisor_main_platform_local_backup_evidence: {
    title: "Read fixed local backup evidence without root terminal",
    description:
      "Read exact KMJ-elite local daily PGDMP and legacy-named age cipher/sidecar freshness metadata via the fixed root Supervisor. No caller-selected path, shell, file content, retention, service operation, secret, or release/restore proof.",
    input: scoped,
    access: "read",
  },
  supervisor_main_platform_backup_inventory: {
    title: "Read fixed backup inventory and retention preview",
    description:
      "Report fixed KMJ-elite daily PGDMP and encrypted vault pair counts, orphan counts, latest matching stamp, freshness, and advisory-only oldest-stamp retention preview. Includes unit result without claiming restore or scheduled unit proof. No caller path/argv, file mutation, deletion or root shell.",
    input: scoped,
    access: "read",
  },
  supervisor_main_platform_public_receipt_refresh_status: {
    title: "Inspect fixed Elite public receipt refresh readiness",
    description:
      "Read fixed signed service readiness and last unit exit. Not a receipt or production approval.",
    input: scoped,
    access: "read",
  },
  supervisor_main_platform_public_receipt_refresh: {
    title: "Refresh exact-stage public receipts on Elite",
    description:
      "Start only the owner-installed attested fixed unit to probe staged main and staging-approved and refresh two public HTTP receipts. No caller commands, paths, SHA, shell, approval or production activation. Accepted is not a completed refresh.",
    input: {
      ...scoped,
      confirmation: z.literal("REFRESH_FIXED_PUBLIC_RECEIPTS"),
    },
    access: "execute",
  },
  supervisor_main_platform_recovery_receipt_refresh_status: {
    title: "Inspect fixed Elite recovery receipt refresh readiness",
    description:
      "Read fixed signed service readiness and last unit exit. Not a receipt or production approval.",
    input: scoped,
    access: "read",
  },
  supervisor_main_platform_recovery_receipt_refresh: {
    title: "Refresh exact-stage recovery receipts on Elite",
    description:
      "Start the owner-installed attested fixed recovery unit to verify immutable candidate and predecessor, rehash existing backup witness, run isolated restore and migration rehearsal as needed, refresh receipts, and inspect protected approval prerequisites. No caller commands, paths, SHA, shell, approval write, or activation. Accepted is not completed or verified.",
    input: {
      ...scoped,
      confirmation: z.literal("REFRESH_FIXED_RECOVERY_RECEIPTS"),
    },
    access: "execute",
  },
  supervisor_main_platform_stage_diagnostic_status: {
    title: "Inspect enrolled Elite staging diagnostic",
    description:
      "Read fixed root-owned diagnostic unit readiness and bounded invocation evidence; all eleven require exact completed-invocation proof. Never a release approval.",
    input: scoped,
    access: "read",
  },
  supervisor_main_platform_stage_diagnostic_start: {
    title: "Start enrolled fixed Elite staging diagnostic",
    description:
      "Start only the owner-enrolled, SHA-attested, isolated staging diagnostic. No caller commands, paths, SQL, shell, database writes to staging, approvals or activation. ACK is not verification.",
    input: {
      ...scoped,
      confirmation: z.literal("RUN_FIXED_STAGE_DIAGNOSTIC"),
    },
    access: "execute",
  },
  supervisor_main_platform_receipt_readback: {
    title: "Read exact protected Elite release receipt freshness",
    description:
      "Read fixed root-owned candidate receipt freshness and observed staging HTTPS identity. Returns only bounded categorical evidence, never an approval, raw receipt, activation or caller-selected command.",
    input: scoped,
    access: "read",
  },
  supervisor_main_platform_mail_health: {
    title: "Inspect redacted Elite Postfix mail health",
    description:
      "Read only a fixed, bounded KMJ-elite Postfix queue/configuration and service health snapshot via its existing root Supervisor. Returns aggregate queue counts, age buckets and error-code categories without sender, recipient, queue ID, raw logs, credentials or shell. A zero queue does NOT prove delivery. No caller arguments or mutations.",
    input: scoped,
    access: "read",
  },
  supervisor_elite_server_diagnostics: {
    title: "Inspect read-only KMJ-elite full-server diagnostics",
    description:
      "Read a bounded, secret-free KMJ-elite snapshot covering failed units, core service states, and production continuity checks via the root Supervisor.",
    input: scoped,
    access: "read",
  },
  product_dev_debug_plan: {
    title: "Build read-only cross-product dev debug plan",
    description:
      "Return a fail-closed, read-only development debugging plan for an allowlisted KMJ product without secret access or production mutation.",
    input: {
      ...scoped,
      productId: z.string().min(1).max(64),
      includeLogs: z.boolean().optional(),
      isolatedGate: z.string().min(1).max(64).nullable().optional(),
    },
    access: "read",
  },
  supervisor_main_platform_health_unit_receipt: {
    title: "Verify latest health unit's own pass receipt",
    description:
      "Check only the fixed KMJ-elite health-check systemd unit status and its exact invocation journal for KMJ_ELITE_HEALTH_PASS. Never returns logs or accepts unit/path/argv. This does not prove a scheduled trigger or restore.",
    input: scoped,
    access: "read",
  },
  supervisor_main_platform_offsite_diagnostic: {
    title: "Run fixed read-only offsite backup diagnostic",
    description:
      "Run only the root-owned, SHA-attested, read-only diagnostic for the failed KMJ-elite offsite backup unit through the Supervisor and return a categorical failure class. Requires explicit confirmation and execute grant. No caller path, argument, environment, shell, raw journal, secret, service start, backup, restore or release approval; proves nothing about backup validity.",
    input: {
      ...scoped,
      confirmation: z.literal("RUN_FIXED_READONLY_OFFSITE_DIAGNOSTIC"),
    },
    access: "execute",
  },
  supervisor_main_platform_writer_identity_inspect: {
    title: "Verify pinned Elite production FPM writer identity",
    description:
      "Run only the root-owned exact-SHA-pinned, fixed-target read-only PHP-FPM production listener and private activation inbox inspector on KMJ-elite. Requires explicit confirmation and execute permission; no caller script, command, shell, path, PID, port or environment. Returns bounded snapshot evidence, never broker installation, release approval, secrets, arbitrary root execution or customer data.",
    input: {
      ...scoped,
      confirmation: z.literal("RUN_FIXED_READONLY_WRITER_IDENTITY_INSPECT"),
    },
    access: "execute",
  },
  supervisor_development_privilege_status: {
    title: "Guarded VPS development privilege readiness",
    description:
      "Read exact fixed Main Platform agent/updater/development service states from the root-owned Supervisor. No shell, sudo, caller-selected unit, service start, production deployment, secret or privilege grant. Never credits autonomous coding.",
    input: scoped,
    access: "read",
  },
  supervisor_development_ci_start: {
    title: "Start pinned non-root development probe",
    description:
      "Start only a root-owned, hash-attested, hardened non-root Main Platform development probe service when independently installed. Requires explicit confirmation and execute grant. No shell, arbitrary project code, caller paths, GitHub revision, production deployment or generic root access.",
    input: {
      ...scoped,
      confirmation: z.literal("START_PINNED_NONROOT_DEV_PROBE"),
    },
    access: "execute",
  },
  supervisor_main_platform_production_activate: {
    title: "Activate operator-approved Main Platform production release",
    description:
      "Trigger only an operator-installed guarded Main Platform release systemd unit after matching a protected approval manifest, exact expected current release and approved SHA. Requires execute permission and explicit confirmation; does not accept commands, paths, branch names or arbitrary SHA targets. Accepted is not deployed: verify real post-cutover health separately.",
    input: {
      ...scoped,
      approvedSha: z.string().regex(/^[a-f0-9]{40}$/),
      expectedCurrentRelease: z.string().regex(/^[a-z0-9][a-z0-9_-]{3,100}$/),
      confirmation: z.literal("ACTIVATE_APPROVED_PRODUCTION_RELEASE"),
    },
    access: "execute",
  },
  supervisor_main_platform_refresh_status: {
    title: "Main Platform refresh status",
    description:
      "Read the fixed Main Platform refresh service state. No service name, command, path or credential can be supplied.",
    input: scoped,
    access: "read",
  },
  supervisor_main_platform_refresh: {
    title: "Refresh Main Platform agent",
    description:
      "Start the fixed existing-enrollment Main Platform agent refresh service. It cannot enroll a new device and accepts no command, path, service name or credential.",
    input: scoped,
    access: "execute",
  },
  supervisor_private_pr322_ci_status: {
    title: "Private PR322 CI status",
    description:
      "Read a bounded SHA-bound local VPS CI result for the fixed Main Platform Owner Plan PR and its guarded systemd service. Local Linux is never presented as hosted GitHub Actions or Windows CI.",
    input: scoped,
    access: "read",
  },
  supervisor_private_pr322_ci_start: {
    title: "Run private PR322 CI",
    description:
      "Start only the fixed isolated Main Platform PR322 verifier on the existing VPS, with no caller-selected SHA, repository, shell, path or environment. Requires a preinstalled guarded unit.",
    input: scoped,
    access: "execute",
  },
  supervisor_private_pr337_ci_status: {
    title: "Private PR337 CI status",
    description:
      "Read a bounded SHA-bound local VPS CI result for the fixed Main Platform Public Website PR and its guarded systemd service. Local Linux is never presented as hosted GitHub Actions or Windows CI.",
    input: scoped,
    access: "read",
  },
  supervisor_private_pr337_ci_start: {
    title: "Run private PR337 CI",
    description:
      "Start only the fixed isolated Main Platform PR337 verifier on the existing VPS, with no caller-selected SHA, repository, shell, path or environment. Requires a preinstalled guarded unit.",
    input: scoped,
    access: "execute",
  },
  supervisor_private_pr419_ci_status: {
    title: "Private PR419 CI status",
    description:
      "Read a bounded SHA-bound local VPS CI result for the fixed Main Platform Payment Gateway PR and its guarded systemd service. Local Linux is never presented as hosted GitHub Actions or Windows CI.",
    input: scoped,
    access: "read",
  },
  supervisor_private_pr419_ci_start: {
    title: "Run private PR419 CI",
    description:
      "Start only the fixed isolated Main Platform PR419 verifier on the existing VPS, with no caller-selected SHA, repository, shell, path or environment. Requires a preinstalled guarded unit.",
    input: scoped,
    access: "execute",
  },
  supervisor_update_status: {
    title: "Auto-update status",
    description:
      "Read fixed Linux signed-updater status or a bounded, HMAC-authenticated Windows native read-only updater diagnostic. Windows never starts update or restart; no arbitrary service names or paths.",
    input: scoped,
    access: "read",
  },
  supervisor_update_check: {
    title: "Check signed update",
    description:
      "Start the fixed signed-update check service. No URL, repository, branch, command or path can be supplied.",
    input: scoped,
    access: "execute",
  },
  supervisor_release_history: {
    title: "Release history",
    description:
      "Read bounded secret-free release activation history from the fixed updater state.",
    input: scoped,
    access: "read",
  },
  supervisor_update_rollback: {
    title: "Rollback CodeBridge release",
    description:
      "Request rollback only to the updater-recorded previous healthy release. No version, path or command can be supplied.",
    input: scoped,
    access: "execute",
  },
  supervisor_codebridge_v3_exact_request: {
    title: "Request reviewed exact-source V3 release",
    description:
      "Start only the SHA-pinned existing V3 controller through the separately enrolled ELITE Main Platform ROOT Supervisor after the owner's CodeBridge and Main Platform project-scoped execute grants. The unprivileged development Supervisor cannot execute root V3. Request ACK never proves LIVE; no arbitrary executable, unit, path, policy or bypass.",
    input: {
      ...scoped,
      revision: z.string().regex(/^[a-f0-9]{40}$/),
      confirmation: z.literal("RELEASE_CURRENT_HEAD_V3_EXACT"),
    },
    access: "execute",
  },
  supervisor_update_now: {
    title: "Run guarded auto-update",
    description:
      "Start the hardcoded guarded CodeBridge development auto-update service. No repository, branch, command or path can be supplied by the caller.",
    input: scoped,
    access: "execute",
  },
  supervisor_restart: {
    title: "Restart CodeBridge service",
    description:
      "Schedule restart of one allowlisted local CodeBridge service. No arbitrary service names are accepted.",
    input: { ...scoped, service: supervisorService },
    access: "execute",
  },
  list_project_commands: {
    title: "List project commands",
    description:
      "List administrator-approved structured command profiles and named variants without exposing raw executables or arguments.",
    input: scoped,
    access: "read",
  },
  run_project_command: {
    title: "Run project command",
    description:
      "Run one exact administrator-approved command profile variant through the bounded CodeBridge job runner. No shell, cwd, environment, argv or timeout override is accepted. The main_platform_ui_ci, project-scoped calibration_v4_qa/calibration_studio_qt_qa, and explicitly administrator-approved SHA-pinned Windows PowerShell scripts automatically use detached private worktrees at exact HEAD when laneId/expectedHead are omitted. PowerShell script paths and SHA-256 are fixed in the agent profile; chat clients cannot choose or upload commands/scripts/argv.",
    input: {
      ...scoped,
      command: identifier,
      variant: identifier,
      requestKey: z.string().min(1).max(128),
      laneId: laneIdentifier.optional(),
      expectedHead: z
        .string()
        .regex(/^[a-f0-9]{40}$/)
        .optional(),
    },
    access: "execute",
  },
  ide_run_project_task: {
    title: "IDE: run approved project task with compact receipt",
    description:
      "Run an existing administrator-approved command profile in an authorized project, with exact-head isolated lane rules inherited from run_project_command. Wait briefly and return a small redacted QA receipt instead of pasted terminal logs. Never accepts shell, free-form argv, cwd, environment, script body, repo URL or deployment override. Requires connected device and read+execute grants.",
    input: {
      ...scoped,
      command: identifier,
      variant: identifier,
      requestKey: z.string().min(1).max(128),
      laneId: laneIdentifier.optional(),
      expectedHead: z
        .string()
        .regex(/^[a-f0-9]{40}$/)
        .optional(),
      waitMs: z.number().int().min(0).max(10000).default(2500),
    },
    access: "execute",
  },
  ide_job_receipt: {
    title: "IDE: compact project job result",
    description:
      "Return compact verified local runner state plus bounded redacted project-reported QA markers for one authorized job, without sending the full terminal log. Does not convert printed PASS text into physical or release approval.",
    input: {
      ...scoped,
      job: identifier,
      waitMs: z.number().int().min(0).max(10000).default(0),
    },
    access: "read",
  },
  run_quality_gate: {
    title: "Run quality gate",
    description:
      "Start an administrator-configured command. It can execute project code and change files. Use a stable requestKey for retries. Optional laneId runs the gate inside an already-prepared isolated worktree (worktree_lane_prepare) instead of the shared project checkout, so concurrent uncommitted work elsewhere is never touched.",
    input: {
      ...scoped,
      gate: identifier,
      requestKey: z.string().min(1).max(128),
      laneId: laneIdentifier.optional(),
    },
    access: "execute",
  },
  get_job_status: {
    title: "Get job status",
    description:
      "Read a job result and bounded redacted logs within the authorized project. Optional waitMs (0-10000) waits for a queued or running job to finish before answering, so one call replaces many polls; optional tailChars (0-8192) returns only the end of the log.",
    input: {
      ...scoped,
      job: identifier,
      waitMs: z.number().int().min(0).max(10000).optional(),
      tailChars: z.number().int().min(0).max(8192).optional(),
    },
    access: "read",
  },
  cancel_job: {
    title: "Cancel job",
    description:
      "Cancel an authorized project job and terminate its subprocesses.",
    input: { ...scoped, job: identifier },
    access: "write",
  },
  connection_doctor: {
    title: "Connection doctor",
    description:
      "When a CodeBridge tool is listed but fails with UNKNOWN_TOOL, refresh project readiness and diagnose hosted-agent catalog mismatch, missing local workers, CI failures and dirty checkouts. Read-only; do not claim a feature is usable just because public MCP discovery lists it.",
    input: {
      ...scoped,
      // Optional observations from the client are advisory, not host-verified.
      clientVisibleTools: z
        .array(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/))
        .max(256)
        .optional(),
      ciObservation: z
        .enum([
          "unknown",
          "job-no-steps",
          "executed-test-fail",
          "checks-pending",
          "passed",
        ])
        .optional(),
      checkoutState: z.enum(["unknown", "dirty", "clean"]).optional(),
    },
    access: "read",
  },
};
const MAX_JOB_WAITERS = 16;

export function createDispatcher(
  config,
  runner,
  licenseProvider,
  autopilot = null,
  supervisor = null,
  audit = null,
  localModelFactory = createDisabledLocalModel,
  workerRuntimeSource = null,
  toolGuardHost = null,
  freeLlmApiFactory = createDisabledLegacyRouter,
) {
  const projects = new Map(
    config.projects.map((p) => [
      p.id,
      { ...p, files: new ProjectFiles(p.root) },
    ]),
  );
  const browserGrants = new BrowserGrantRegistry();
  let freeLlmApi;
  const freeRouter = () => (freeLlmApi ??= freeLlmApiFactory());
  let localModel;
  const offlineModel = () => (localModel ??= localModelFactory());
  // In-memory per-device/project observation only, never a ChatGPT/Claude
  // conversation identifier or inference on the host client's model.
  const lastModelUsage = new Map();
  const rememberModel = (project, usage) => {
    lastModelUsage.set(project, {
      ...usage,
      observedAt: new Date().toISOString(),
    });
  };
  let laneRegistry;
  let coordinationRegistry;
  let continuityRegistry;
  const laneStateDir =
    typeof config.stateDir === "string" && config.stateDir.length > 0
      ? config.stateDir
      : typeof runner.dir === "string" && runner.dir.length > 0
        ? path.dirname(runner.dir)
        : null;
  const lanes = () => {
    if (!laneStateDir) fail("CHAT_LANE_STATE_UNAVAILABLE");
    return (laneRegistry ??= new ChatLaneRegistry(laneStateDir));
  };
  const coordination = () => {
    if (!laneStateDir) fail("COORDINATION_STATE_UNAVAILABLE");
    return (coordinationRegistry ??= new AgentCoordination(laneStateDir));
  };
  const continuity = () => {
    if (!laneStateDir) fail("CHAT_CONTINUITY_STATE_UNAVAILABLE");
    return (continuityRegistry ??= new ChatContinuity(laneStateDir));
  };
  let learningStore;
  const learning = () => {
    if (!laneStateDir) fail("HARNESS_LEARNING_STATE_UNAVAILABLE");
    return (learningStore ??= new HarnessLearningStore(laneStateDir));
  };
  let worktrees;
  const worktreeLanes = () => {
    if (!laneStateDir) fail("WORKTREE_STATE_UNAVAILABLE");
    return (worktrees ??= new WorktreeLanes(
      laneStateDir,
      config.laneBaseDir,
      configuredWorktreeLaneLimit(config),
    ));
  };
  let checkpointStore;
  const checkpoints = () =>
    (checkpointStore ??= new FileCheckpoints(config.stateDir));
  const strictSchemas = new Map(
    Object.entries(definitions).map(([key, def]) => [
      key,
      z.object(def.input).strict(),
    ]),
  );
  let jobWaiters = 0;
  const dispatchCore = async function dispatchCore(name, input, permissions) {
    const definition = definitions[name];
    if (!definition || name === "list_devices") fail("UNKNOWN_TOOL");
    const a = strictSchemas.get(name).parse(input);
    if (a.device !== config.id || !permissions.includes(definition.access))
      fail("ACCESS_DENIED");
    const p = projects.get(a.project);
    if (!p) fail("PROJECT_NOT_FOUND");
    // Safe status and cancellation remain usable after paid lease expiry.
    if (
      ![
        "get_job_status",
        "cancel_job",
        "autopilot_status",
        "audit_status",
        "audit_tail",
      ].includes(name)
    ) {
      const entitlement = licenseProvider();
      if (!entitlement.features.includes(definition.access))
        fail("FEATURE_UNAVAILABLE");
      runner.maxConcurrent = authorizedJobConcurrency(entitlement);
    }
    // The trusted Harness-style extension seam runs AFTER the existing
    // device, project, permission and entitlement checks. Guard plugins see
    // immutable coarse facts only and can veto, never override authorization.
    if (toolGuardHost)
      await toolGuardHost.preflight({
        device: config.id,
        project: p.id,
        tool: name,
        access: definition.access,
        writable: p.writable,
      });
    // Fixed read-only compound request: no caller-selected child tools,
    // scope overrides, cached authorization, or additional job slots.
    if (name === "context_resume") {
      const scope = { device: a.device, project: a.project };
      const read = async (tool, args) => {
        try {
          return {
            ok: true,
            value: await dispatchCore(tool, { ...scope, ...args }, permissions),
          };
        } catch (error) {
          return { ok: false, error: publicError(error).error };
        }
      };
      const [git, tasks, locks, mailbox, capacity] = await Promise.all([
        read("git_status", {}),
        read("autopilot_status", { limit: 10 }),
        read("chat_lane_status", {}),
        read("coordination_list", { limit: 5, latest: true, after: null }),
        read("execution_capacity", {}),
      ]);
      const packet = buildContextResume({
        ...scope,
        git,
        autopilot: tasks,
        lanes: locks,
        mailbox,
        capacity,
      });
      return a.ifNoneMatch === packet.digest ? unchangedResume(packet) : packet;
    }
    if (name === "inspect_project" || name === "connection_doctor") {
      // Only a trusted read-only RPC can verify reachability.
      // Windows HMAC named pipes are independent of the Linux socket probe.
      const doctorProbe = scopedSupervisorDoctorRequest({
        platform: process.platform,
        device: config.id,
        project: p.id,
        supervisorSocket: config.supervisorSocket,
        enrolledProjects: config.projects,
      });
      const doctorSocketObservation =
        name !== "connection_doctor"
          ? null
          : process.platform === "win32"
            ? {
                state:
                  config.supervisorPipe && config.supervisorTokenFile
                    ? "WINDOWS_PIPE_CONFIGURED_UNVERIFIED"
                    : "WINDOWS_PIPE_NOT_CONFIGURED",
                observedPlatform: "win32",
                socketExists: null,
                authenticated: false,
                noServiceMutation: true,
              }
            : observeSupervisorSocket({
                configured: Boolean(config.supervisorSocket),
                fixedProfile:
                  doctorProbe.op === "device_status"
                    ? "mail"
                    : process.platform === "linux" &&
                        config.id === "kmj-codebridge-elite" &&
                        p.id === "kmj-codebridge" &&
                        config.supervisorSocket === ELITE_DEV_SUPERVISOR_SOCKET
                      ? "elite-dev"
                      : "default",
              });
      let doctorSupervisorVerified = false;
      let doctorWindowsSupervisorStatus = null;
      let doctorSupervisorRpcFailure = null;
      if (
        [
          "SOCKET_PRESENT_UNVERIFIED",
          "WINDOWS_PIPE_CONFIGURED_UNVERIFIED",
        ].includes(doctorSocketObservation?.state) &&
        typeof supervisor?.request === "function"
      ) {
        try {
          const status = await supervisor.request(doctorProbe);
          doctorSupervisorVerified =
            doctorProbe.op === "device_status"
              ? isTrustedMailSupervisorDeviceStatus(status)
              : doctorSocketObservation?.state ===
                  "WINDOWS_PIPE_CONFIGURED_UNVERIFIED"
                ? isTrustedWindowsSupervisorStatus(status)
                : status?.activeState === "active" &&
                  status?.subState === "running" &&
                  Number.isSafeInteger(status?.mainPid) &&
                  status.mainPid > 0;
          if (
            doctorSupervisorVerified &&
            doctorSocketObservation.state ===
              "WINDOWS_PIPE_CONFIGURED_UNVERIFIED"
          )
            doctorWindowsSupervisorStatus = status;
          if (!doctorSupervisorVerified)
            doctorSupervisorRpcFailure = "SUPERVISOR_RESPONSE_UNVERIFIED";
        } catch (error) {
          // Fixed code only. No raw exception, token or path reaches the chat.
          doctorSupervisorVerified = false;
          doctorSupervisorRpcFailure = safeSupervisorRpcFailure(error);
        }
      }
      let developmentReadiness = null;
      if (name === "connection_doctor") {
        const scope = { device: config.id, project: p.id };
        const read = async (tool) => {
          try {
            return {
              ok: true,
              value: await dispatchCore(tool, scope, permissions),
            };
          } catch {
            return { ok: false };
          }
        };
        const [commands, capacity, workers, browser] = await Promise.all([
          read("list_project_commands"),
          read("execution_capacity"),
          read("autopilot_worker_runtime_status"),
          read("browser_runtime_status"),
        ]);
        const entitlement = licenseProvider();
        const granted = (access) =>
          permissions.includes(access) && entitlement.features.includes(access);
        developmentReadiness = inspectDevelopmentReadiness({
          project: p.id,
          platform: process.platform,
          writable: p.writable,
          executeGranted: granted("execute"),
          writeGranted: granted("write"),
          revision: runtimeRevision(),
          supervisorVerified: doctorSupervisorVerified,
          eliteDevReadOnlySupervisor:
            process.platform === "linux" &&
            config.id === "kmj-codebridge-elite" &&
            p.id === "kmj-codebridge" &&
            config.supervisorSocket === ELITE_DEV_SUPERVISOR_SOCKET,
          windowsSupervisor: doctorWindowsSupervisorStatus,
          commands,
          capacity,
          workers,
          browser,
          pinnedPowerShellVariants: Object.values(p.commands ?? {}).reduce(
            (count, profile) =>
              count +
              Object.values(profile.variants).filter(
                (variant) => variant.powershellScript !== undefined,
              ).length,
            0,
          ),
        });
      }
      return {
        device: config.id,
        project: p.id,
        writable: p.writable,
        gates: Object.keys(p.gates),
        commands: Object.entries(p.commands ?? {}).map(([id, profile]) => ({
          id,
          category: profile.category,
          description: profile.description,
          risk: commandRisk(profile.category),
          approvalRequired: approvalRequired(commandRisk(profile.category)),
          variants: Object.keys(profile.variants),
        })),
        connection: "connected",
        version: VERSION,
        // Commit of the code this agent process runs (null when unknown). A
        // "git-branch" source is a checkout and may carry uncommitted edits.
        runtimeRevision: runtimeRevision(),
        ...(name === "connection_doctor"
          ? {
              developmentReadiness,
              modelUsageStatus: {
                scope: "device_project_current_agent_process",
                lastVerifiedInvocation: lastModelUsage.get(p.id) ?? null,
                originalChatHostModel: "not_observable_by_codebridge",
                note: "Only successful CodeBridge model tool calls are observed. A configured provider or a tool call without inference is not model usage. This is per-project, not per-chat.",
              },
              blockerRecovery: inspectBlockers({
                clientVisibleTools: a.clientVisibleTools ?? null,
                // Runtime-selected, not caller-selectable. A source policy
                // entry is not evidence this chat exposes the action.
                fixedProjectRequiredTools:
                  config.id === "kmj-elite-main-platform" &&
                  p.id === "kmj-main-platform"
                    ? ["supervisor_main_platform_offsite_diagnostic"]
                    : [],
                // Only a successful trusted bounded Supervisor status RPC
                // upgrades the filesystem observation into live health.
                supervisorConfigured: Boolean(
                  config.supervisorSocket ||
                  (config.supervisorPipe && config.supervisorTokenFile),
                ),
                supervisorObservation: doctorSocketObservation,
                supervisorHealthVerified: doctorSupervisorVerified,
                supervisorRpcFailure: doctorSupervisorRpcFailure,
                windowsSupervisorStatus: doctorWindowsSupervisorStatus,
                workerConfiguration: {
                  gate: p.autopilotGateWorker?.enabled === true,
                  repair: p.autopilotRepairWorker?.enabled === true,
                  githubCiWatch:
                    p.autopilotCiWatch?.enabled === true ||
                    p.ownerCiObserve?.enabled === true,
                  localDraft: p.autopilotLocalWorker?.enabled === true,
                  coding: codingRouteApproved(p.autopilotCodingWorker),
                },
                workerStarted:
                  typeof workerRuntimeSource === "function"
                    ? (() => {
                        const observed = workerRuntimeSource();
                        if (!observed || observed.agentRunning !== true)
                          return null;
                        return Object.fromEntries(
                          [
                            "gate",
                            "repair",
                            "githubCiWatch",
                            "localDraft",
                            "coding",
                          ].map((kind) => [
                            kind,
                            Array.isArray(observed[kind])
                              ? observed[kind].includes(p.id)
                              : false,
                          ]),
                        );
                      })()
                    : null,
                ciObservation: a.ciObservation ?? "unknown",
                checkoutState: a.checkoutState ?? "unknown",
              }),
            }
          : {}),
      };
    }
    if (name === "worktree_lane_status") {
      try {
        return {
          device: config.id,
          project: p.id,
          ...worktreeLanes().status(p.id, p.files.root),
        };
      } catch (error) {
        // Older clients may expose only the status tool. A broken private
        // worktree must not make read-only diagnosis inaccessible. Do not
        // infer that the lane is reusable or silently prune owner work.
        if (
          ![
            "WORKTREE_GIT_FAILED",
            "WORKTREE_PATH_UNSAFE",
            "WORKTREE_LIMIT_EXCEEDED",
            "WORKTREE_SOURCE_INVALID",
          ].includes(error?.code)
        )
          throw error;
        return {
          device: config.id,
          project: p.id,
          ...worktreeLanes().diagnose(p.id, p.files.root),
          statusError: error.code,
          diagnosticOnly: true,
          noAdditionalExecutionSlots: true,
        };
      }
    }
    if (name === "worktree_lane_diagnose")
      return {
        device: config.id,
        project: p.id,
        ...worktreeLanes().diagnose(p.id, p.files.root),
      };
    if (name === "worktree_lane_prepare") {
      if (!p.writable) fail("READ_ONLY_PROJECT");
      const capacity = runner.capacity(p.files.root);
      if (capacity.blocked || capacity.effectiveMaxConcurrent < 1)
        fail("WORKTREE_CAPACITY_BLOCKED");
      return {
        device: config.id,
        project: p.id,
        ...worktreeLanes().prepare(
          p.id,
          p.files.root,
          a.laneId,
          a.expectedHead,
        ),
      };
    }
    if (name === "worktree_lane_prepare_cached_main") {
      if (!p.writable) fail("READ_ONLY_PROJECT");
      const capacity = runner.capacity(p.files.root);
      if (capacity.blocked || capacity.effectiveMaxConcurrent < 1)
        fail("WORKTREE_CAPACITY_BLOCKED");
      return {
        device: config.id,
        project: p.id,
        ...worktreeLanes().prepareCachedRemoteMain(
          p.id,
          p.files.root,
          a.laneId,
          a.expectedRemoteHead,
        ),
      };
    }
    if (name === "worktree_lane_refresh_pinned_main") {
      if (!p.writable) fail("READ_ONLY_PROJECT");
      const reviewedUrl = reviewedPinnedMainUrl(config.id, p.id);
      const capacity = runner.capacity(p.files.root);
      if (capacity.blocked || capacity.effectiveMaxConcurrent < 1)
        fail("WORKTREE_CAPACITY_BLOCKED");
      return {
        device: config.id,
        project: p.id,
        ...worktreeLanes().refreshPinnedRemoteMain(
          p.id,
          p.files.root,
          a.expectedRemoteHead,
          reviewedUrl,
        ),
      };
    }
    if (name === "worktree_lane_cleanup") {
      if (!p.writable) fail("READ_ONLY_PROJECT");
      if (a.laneId !== a.confirmLaneId) fail("WORKTREE_CONFIRMATION_MISMATCH");
      return {
        device: config.id,
        project: p.id,
        ...worktreeLanes().cleanup(
          p.id,
          p.files.root,
          a.laneId,
          a.expectedHead,
        ),
      };
    }
    if (name === "local_model_status")
      return {
        device: config.id,
        project: p.id,
        ...(await offlineModel().status()),
      };
    if (name === "freellmapi_status")
      return {
        device: config.id,
        project: p.id,
        ...(await freeRouter().status({ includeUsage: a.includeUsage })),
      };
    if (name === "freellmapi_generate") {
      // Both paths compile deterministic advisory instructions. Neither
      // chooses a provider, grants consent or bypasses the verifier.
      if (a.autoSkill === true && a.skillId !== undefined)
        fail("FABRIC_AUTO_MANUAL_CONFLICT");
      const auto =
        a.autoSkill === true
          ? prepareAutomaticFabricPrompt({ objective: a.prompt })
          : null;
      const skill =
        a.skillId === undefined
          ? null
          : prepareFabricSkillPrompt(a.skillId, a.prompt);
      const result = await freeRouter().generateRouted({
        prompt: auto?.prompt ?? skill?.prompt ?? a.prompt,
        task: auto?.task ?? skill?.task ?? a.task,
        chain: a.chain,
        maxTokens: a.maxTokens,
        timeoutSeconds: a.timeoutSeconds,
        localProcessingApproved: a.localProcessingApproved,
        upstreamCloudApproved: a.upstreamCloudApproved,
      });
      return {
        device: config.id,
        project: p.id,
        ...result,
        ...(skill
          ? {
              skillFabric: {
                id: skill.skillId,
                route: "FREELLMAPI_ONLY",
                output: "UNTRUSTED_REVIEW_REQUIRED",
              },
            }
          : {}),
        ...(auto
          ? {
              automaticFabric: {
                selectedSkillIds: auto.selectedSkillIds,
                task: auto.task,
                mode: "ONE_CALL_BOUND_TO_EXISTING_CONSENT_AND_ATTESTATION",
                output: "UNTRUSTED_REVIEW_REQUIRED",
                writesApplied: false,
              },
            }
          : {}),
      };
    }
    if (name === "local_model_generate") {
      const response = await offlineModel().generate({
        model: a.model,
        prompt: a.prompt,
        maxTokens: a.maxTokens,
        timeoutSeconds: a.timeoutSeconds,
      });
      const usage = localModelReceipt(a.model, "local_model_generate");
      rememberModel(p.id, usage);
      return {
        device: config.id,
        project: p.id,
        ...response,
        modelUsage: usage,
      };
    }
    if (name === "coordination_list")
      return {
        device: config.id,
        ...coordination().list(p.id, {
          limit: a.limit,
          after: a.after,
          latest: a.latest,
          messageId: a.messageId,
        }),
      };
    if (name === "coordination_post")
      return {
        device: config.id,
        ...coordination().post(p.id, a),
      };
    if (name === "harness_learning_review")
      return {
        device: config.id,
        project: p.id,
        ...reviewHarnessEvidence(a),
      };
    if (name === "harness_learning_list")
      return {
        device: config.id,
        ...learning().list(p.id, { includeRevoked: a.includeRevoked }),
      };
    if (name === "harness_learning_record") {
      if (!p.writable) fail("READ_ONLY_PROJECT");
      return { device: config.id, ...learning().record(p.id, a) };
    }
    if (name === "harness_learning_revoke") {
      if (!p.writable) fail("READ_ONLY_PROJECT");
      return { device: config.id, ...learning().revoke(p.id, a) };
    }
    if (name === "compact_session_save") {
      if (!p.writable) fail("READ_ONLY_PROJECT");
      const {
        requestKey,
        expectedRevision,
        objective,
        summary,
        decisions,
        constraints,
        evidence,
        blockers,
        nextSteps,
        missionBinding,
      } = a;
      if (missionBinding !== undefined) {
        const binding = parseMissionBinding(missionBinding);
        if (!binding) fail("COMPACT_SESSION_INVALID_MISSION_BINDING");
        if (!autopilot) fail("AUTOPILOT_UNAVAILABLE");
        const mission = autopilot.missionStatus(binding.missionId, p.id);
        if (!missionContainsTask(mission, p.id, binding))
          fail("COMPACT_SESSION_MISSION_TASK_MISMATCH");
      }
      const saved = new CompactSessionStore(config.stateDir).save(
        p.id,
        a.lane,
        {
          requestKey,
          expectedRevision,
          objective,
          summary,
          decisions,
          constraints,
          evidence,
          blockers,
          nextSteps,
          missionBinding,
        },
      );
      return {
        device: config.id,
        ...saved,
        checkpointSaved: true,
        contentTrusted: false,
        hostContextWindowExtended: false,
        followUpTool: "compact_session_resume",
      };
    }
    if (name === "compact_session_resume")
      return {
        device: config.id,
        ...new CompactSessionStore(config.stateDir).resume(
          p.id,
          a.lane,
          a.ifNoneMatch,
        ),
      };
    if (name === "chat_continuity_read")
      return { device: config.id, ...continuity().status(p.id, a.lane) };
    if (name === "chat_continuity_save")
      return {
        device: config.id,
        ...continuity().save(p.id, a.lane, {
          requestKey: a.requestKey,
          expectedRevision: a.expectedRevision,
          summary: a.summary,
          next: a.next,
          blockers: a.blockers,
        }),
      };
    if (name === "chat_lane_status")
      return { device: config.id, project: p.id, ...lanes().status(p.id) };
    if (name === "chat_lane_reserve") {
      if (!p.writable) fail("READ_ONLY_PROJECT");
      return {
        device: config.id,
        project: p.id,
        ...lanes().reserve(p.id, a.requestKey, a.paths, a.ttlSeconds),
      };
    }
    if (name === "chat_lane_release") {
      if (!p.writable) fail("READ_ONLY_PROJECT");
      return {
        device: config.id,
        project: p.id,
        ...lanes().release(p.id, a.leaseToken),
      };
    }
    if (name === "project_environment")
      return {
        device: config.id,
        project: p.id,
        ...detectProjectEnvironment(p.files),
      };
    if (name === "free_first_audit") {
      const wanted = [];
      try {
        for (const entry of p.files.list(".github/workflows").entries)
          if (entry.type === "file" && /\.ya?ml$/i.test(entry.name))
            wanted.push(`.github/workflows/${entry.name}`);
      } catch {
        // No workflow directory is a valid state.
      }
      wanted.sort();
      const considered = wanted.slice(0, 40);
      wanted.push(".circleci/config.yml", ".circleci/config.yaml");
      const files = [];
      const skippedFiles = [];
      for (const rel of [
        ...considered,
        ".circleci/config.yml",
        ".circleci/config.yaml",
      ]) {
        try {
          files.push({ path: rel, content: p.files.read(rel).content });
        } catch {
          if (rel.startsWith(".github/")) skippedFiles.push(rel);
        }
      }
      const audit = auditFreeFirst(files);
      return {
        device: config.id,
        project: p.id,
        ...audit,
        findings: audit.findings.map((f) => ({
          ...f,
          evidence: redact(f.evidence),
        })),
        skippedFiles,
        workflowFilesTruncated:
          wanted.filter((w) => w.startsWith(".github/")).length > 40,
      };
    }
    if (name === "policy_catalog")
      return {
        device: config.id,
        project: p.id,
        riskClasses: [...RISK_CLASSES],
        approvalRequiredFor: RISK_CLASSES.filter(approvalRequired),
        tools: Object.entries(definitions)
          .filter(([tool]) => tool !== "list_devices")
          .map(([tool, toolDefinition]) => {
            const risk = toolRisk(tool, toolDefinition);
            return {
              tool,
              access: toolDefinition.access,
              risk,
              approvalRequired: approvalRequired(risk),
            };
          })
          .sort((a, b) => a.tool.localeCompare(b.tool)),
        commands: Object.entries(p.commands ?? {})
          .map(([id, profile]) => {
            const risk = commandRisk(profile.category);
            return {
              id,
              category: profile.category,
              risk,
              approvalRequired: approvalRequired(risk),
              variants: Object.keys(profile.variants),
            };
          })
          .sort((a, b) => a.id.localeCompare(b.id)),
      };
    if (name === "audit_status") {
      if (!audit) fail("AUDIT_UNAVAILABLE");
      return audit.status(p.id);
    }
    if (name === "audit_tail") {
      if (!audit) fail("AUDIT_UNAVAILABLE");
      return audit.tail(p.id, a.limit);
    }
    if (name === "large_prompt_plan") {
      return {
        device: config.id,
        project: p.id,
        ...planLargePrompt({
          prompt: a.prompt,
          chunkChars: a.chunkChars,
          ifNoneMatch: a.ifNoneMatch,
        }),
      };
    }
    if (name === "hyperspeed_plan") {
      const capacity = runner.capacity(p.files.root);
      return {
        device: config.id,
        project: p.id,
        ...planHyperSpeed({
          tasks: a.tasks,
          pools: a.pools,
          capacity,
          allowLocal: a.allowLocal,
        }),
      };
    }
    if (name === "project_progress")
      return {
        device: config.id,
        project: p.id,
        ...buildProjectProgress({
          sessions: runner.list(p.id, a.recentJobs),
          autopilotState: autopilot ? autopilot.status(p.id, 1) : null,
        }),
      };
    if (name === "execution_capacity")
      return {
        device: config.id,
        project: p.id,
        ...runner.capacity(p.files.root),
      };
    if (name === "verification_plan") {
      const changes = collectChangedPaths(p.files.root);
      const environment = detectProjectEnvironment(p.files);
      return {
        device: config.id,
        project: p.id,
        gitAvailable: changes.gitAvailable,
        changesTruncated: changes.truncated,
        ...selectVerificationPlan({
          changedPaths: changes.paths,
          gates: Object.keys(p.gates),
          gitAvailable: changes.gitAvailable,
          truncated: changes.truncated,
          environment,
        }),
        ...(a.preflightPaths
          ? { preflight: preCodingDiagnostics(p.files, a.preflightPaths) }
          : {}),
      };
    }
    if (name === "chat_workspace_open") {
      // Everything is obtained from this same authorized agent/project.
      // Optional subsystems report UNAVAILABLE instead of inventing state.
      let explorer = null;
      let environment = null;
      let progress = null;
      let checkpoint = null;
      let browser = null;
      try {
        explorer = p.files.tree("", 2, a.maxEntries);
      } catch {}
      try {
        environment = detectProjectEnvironment(p.files);
      } catch {}
      try {
        const sessions = runner.list(p.id, a.recentJobs);
        progress = buildProjectProgress({
          sessions,
          autopilotState: autopilot ? autopilot.status(p.id, 1) : null,
        });
      } catch {}
      if (laneStateDir) {
        try {
          checkpoint = new CompactSessionStore(laneStateDir).resume(
            p.id,
            a.lane,
          );
        } catch {}
      }
      try {
        browser = browserRuntimeStatus();
      } catch {}
      return buildChatWorkspaceOpen({
        device: config.id,
        project: p.id,
        lane: a.lane,
        writable: p.writable,
        environment,
        explorer,
        progress,
        checkpoint,
        browser,
        qualityGates: Object.keys(p.gates),
        ifNoneMatch: a.ifNoneMatch,
      });
    }
    if (name === "workspace_home") {
      return {
        device: config.id,
        project: p.id,
        writable: p.writable,
        version: VERSION,
        environment: detectProjectEnvironment(p.files),
        explorer: p.files.tree("", a.maxDepth, a.maxEntries),
        sessions: runner.list(p.id, a.recentJobs),
        qualityGates: Object.keys(p.gates).sort(),
        nextActions: {
          browse: "project_tree",
          fileDetails: "project_file_info",
          sessions: "list_project_jobs",
          projectStatus: "project_snapshot",
          safeFolderCreation: "create_project_directory",
          guardedFileMove: "move_project_file",
          safeFileCopy: "copy_project_file",
        },
      };
    }
    if (name === "project_snapshot") {
      const listing = p.files.list("");
      const gitDir = path.join(p.files.root, ".git");
      let git = { available: false, status: null };
      try {
        const stat = fs.lstatSync(gitDir);
        if (stat.isDirectory() && !stat.isSymbolicLink()) {
          const output = execFileSync(
            "git",
            [
              "--no-optional-locks",
              "-c",
              "core.fsmonitor=false",
              "-c",
              "core.untrackedCache=false",
              "status",
              "--porcelain=v1",
              "--branch",
              "--untracked-files=normal",
            ],
            {
              cwd: p.files.root,
              encoding: "utf8",
              timeout: 5000,
              maxBuffer: 32768,
              env: {
                PATH: process.env.PATH,
                SystemRoot: process.env.SystemRoot,
                GIT_CONFIG_NOSYSTEM: "1",
                GIT_CONFIG_GLOBAL:
                  process.platform === "win32" ? "NUL" : "/dev/null",
                GIT_TERMINAL_PROMPT: "0",
                GIT_OPTIONAL_LOCKS: "0",
              },
            },
          );
          git = { available: true, status: redact(output) };
        }
      } catch {
        git = { available: false, status: null };
      }
      return {
        device: config.id,
        project: p.id,
        writable: p.writable,
        gates: Object.keys(p.gates),
        connection: "connected",
        version: VERSION,
        entries: listing.entries.slice(0, a.maxEntries),
        entriesTruncated: listing.entries.length > a.maxEntries,
        git,
      };
    }
    if (name === "list_directory") return p.files.list(a.path);
    if (name === "project_tree")
      return p.files.tree(a.path, a.maxDepth, a.maxEntries);
    if (name === "project_integrity_manifest")
      return p.files.integrityManifest(a.path, a.maxDepth, a.maxFiles);
    if (name === "project_file_info") return p.files.fileInfo(a.path);
    if (name === "checkpoint_create") {
      if (!p.writable) fail("READ_ONLY_PROJECT");
      return checkpoints().create(
        p.id,
        a.requestKey,
        a.path,
        a.expectedHash,
        p.files,
        (content) => redact(content) === content,
      );
    }
    if (name === "checkpoint_restore_plan")
      return checkpoints().restorePlan(p.id, a.requestKey, p.files);
    if (name === "create_project_directory") {
      if (!p.writable) fail("READ_ONLY_PROJECT");
      return p.files.createDirectory(a.path);
    }
    if (name === "move_project_file") {
      if (!p.writable) fail("READ_ONLY_PROJECT");
      return p.files.moveFile(a.from, a.to, a.expectedHash);
    }
    if (name === "copy_project_file") {
      if (!p.writable) fail("READ_ONLY_PROJECT");
      return p.files.copyFile(a.from, a.to, a.expectedHash);
    }
    if (name === "list_project_jobs")
      return runner.list(p.id, a.limit, { state: a.state, cursor: a.cursor });
    if (name === "repo_intelligence")
      return p.files.repoIntelligence(
        a.identifier,
        a.operation,
        a.maxFiles,
        a.maxResults,
      );
    if (name === "repo_map")
      return p.files.repoMap(
        a.query,
        a.maxFiles,
        a.maxSymbolsPerFile,
        a.pathPrefix,
        a.pageOffset,
        a.expectedInventoryDigest ?? null,
      );
    if (name === "context_pack") {
      const budgets = {
        micro: {
          maxBytes: 4096,
          maxFiles: 2,
          maxLines: 40,
          mapFiles: 12,
          symbols: 4,
        },
        small: {
          maxBytes: 12288,
          maxFiles: 4,
          maxLines: 80,
          mapFiles: 20,
          symbols: 8,
        },
        medium: {
          maxBytes: 32768,
          maxFiles: 8,
          maxLines: 160,
          mapFiles: 40,
          symbols: 12,
        },
        deep: {
          maxBytes: 65536,
          maxFiles: 16,
          maxLines: 240,
          mapFiles: 80,
          symbols: 20,
        },
      };
      const budget = budgets[a.budget];
      const gitDir = path.join(p.files.root, ".git");
      let head = null;
      let statusRaw = "";
      let gitAvailable = false;
      try {
        const stat = fs.lstatSync(gitDir);
        if (stat.isDirectory() && !stat.isSymbolicLink()) {
          const gitOptions = {
            cwd: p.files.root,
            encoding: "utf8",
            timeout: 5000,
            maxBuffer: 65536,
            env: {
              PATH: process.env.PATH,
              SystemRoot: process.env.SystemRoot,
              GIT_CONFIG_NOSYSTEM: "1",
              GIT_CONFIG_GLOBAL:
                process.platform === "win32" ? "NUL" : "/dev/null",
              GIT_TERMINAL_PROMPT: "0",
              GIT_OPTIONAL_LOCKS: "0",
            },
          };
          head = execFileSync(
            "git",
            [
              "--no-optional-locks",
              "-c",
              "core.fsmonitor=false",
              "-c",
              "core.untrackedCache=false",
              "rev-parse",
              "--verify",
              "HEAD",
            ],
            gitOptions,
          ).trim();
          statusRaw = execFileSync(
            "git",
            [
              "--no-optional-locks",
              "-c",
              "core.fsmonitor=false",
              "-c",
              "core.untrackedCache=false",
              "status",
              "--porcelain=v1",
              "--untracked-files=normal",
            ],
            gitOptions,
          );
          gitAvailable = true;
        }
      } catch {
        gitAvailable = false;
        head = null;
        statusRaw = "";
      }

      const changedFiles = [];
      const changedSet = new Set();
      let changedFilesTruncated = false;
      let changeReads = 0;
      if (gitAvailable) {
        for (const line of statusRaw.split("\n")) {
          if (line.length < 4) continue;
          let relative = line.slice(3).trim();
          const rename = relative.lastIndexOf(" -> ");
          if (rename >= 0) relative = relative.slice(rename + 4);
          relative = relative.replaceAll("\\", "/");
          if (!relative || changedSet.has(relative)) continue;
          if (a.budget === "micro" && changeReads >= 16) {
            changedFilesTruncated = true;
            break;
          }
          changeReads++;
          try {
            p.files.read(relative);
          } catch {
            continue;
          }
          changedSet.add(relative);
          changedFiles.push(relative);
        }
      }

      const map = p.files.repoMap(a.query, budget.mapFiles, budget.symbols);
      const mapByPath = new Map(map.files.map((file) => [file.path, file]));
      const candidates = prioritizeGraphContext(map, changedFiles, a.query);
      const terms = graphQueryTerms(a.query);
      const relevantTarget =
        a.budget === "micro"
          ? candidates.find((relative) => {
              const entry = mapByPath.get(relative);
              return entry && graphFileMatches(entry, a.query, terms);
            })
          : undefined;

      const excerpts = [];
      let bytes = 0;
      const query = a.query.trim().toLowerCase();
      for (const relative of candidates) {
        if (excerpts.length >= budget.maxFiles || bytes >= budget.maxBytes)
          break;
        const mapEntry = mapByPath.get(relative);
        const matchingSymbol =
          query && mapEntry
            ? mapEntry.symbols.find((symbol) =>
                symbol.name.toLowerCase().includes(query),
              )
            : null;
        const matchLine = matchingSymbol?.line ?? mapEntry?.queryMatch?.line;
        const startLine = Math.max(
          1,
          matchLine
            ? matchLine -
                (a.budget === "micro" ? 0 : Math.floor(budget.maxLines / 4))
            : 1,
        );

        let file;
        try {
          file = p.files.readRange(relative, startLine, budget.maxLines);
        } catch {
          continue;
        }
        const redactedContent = redact(file.content);
        const wasRedacted = redactedContent !== file.content;
        let text = redactedContent;
        const remaining = graphMicroExcerptLimit(
          budget.maxBytes - bytes,
          excerpts.length === 0 && a.budget === "micro",
          relative,
          relevantTarget,
        );
        let excerptTruncated = false;
        if (Buffer.byteLength(text, "utf8") > remaining) {
          const buffer = Buffer.from(text, "utf8");
          text = buffer.subarray(0, remaining).toString("utf8");
          while (Buffer.byteLength(text, "utf8") > remaining)
            text = text.slice(0, -1);
          excerptTruncated = true;
        }
        const excerptBytes = Buffer.byteLength(text, "utf8");
        if (!excerptBytes) continue;
        bytes += excerptBytes;
        excerpts.push({
          path: relative,
          sha256: file.sha256,
          startLine: file.startLine,
          endLine: file.endLine,
          hasMore: file.hasMore || excerptTruncated,
          changed: changedSet.has(relative),
          symbols: mapEntry?.symbols ?? [],
          content: text,
          redacted: wasRedacted,
          bytes: excerptBytes,
        });
      }

      const statusHash = createHash("sha256").update(statusRaw).digest("hex");
      const contextKey = createHash("sha256")
        .update(
          JSON.stringify({
            head,
            statusHash,
            query: a.query,
            budget: a.budget,
            files: excerpts.map((file) => ({
              path: file.path,
              sha256: file.sha256,
              startLine: file.startLine,
              endLine: file.endLine,
            })),
          }),
        )
        .digest("hex");

      const observedRuntime = runtimeRevision();
      const runtimeCommit =
        typeof observedRuntime.commit === "string" &&
        /^[a-f0-9]{40}$/.test(observedRuntime.commit)
          ? observedRuntime.commit
          : null;
      const response = {
        query: a.query,
        budget: a.budget,
        budgetBytes: budget.maxBytes,
        bytes,
        contextKey,
        cacheable: true,
        git: {
          available: gitAvailable,
          head,
          dirty: statusRaw.trim().length > 0,
          statusHash,
          runtimeCommit,
          runtimeSource: observedRuntime.source ?? null,
          sourceParity: contextSourceParity(
            gitAvailable,
            head,
            statusRaw.trim().length > 0,
            observedRuntime,
          ),
          runtimeMarkerNotSignature: true,
        },
        changedFiles,
        ...(a.budget === "micro" ? { changedFilesTruncated } : {}),
        files: excerpts,
        count: excerpts.length,
        map: {
          candidateFiles: map.candidateFiles,
          scannedBytes: map.scannedBytes,
          truncated: map.truncated,
        },
      };
      // Unlike the historical contextKey, this digest covers the entire
      // returned payload and its authorized device/project. No stale cache.
      const responseDigest = createHash("sha256")
        .update(JSON.stringify([config.id, p.id, response]))
        .digest("hex");
      if (a.ifNoneMatch === responseDigest)
        return {
          unchanged: true,
          responseDigest,
          contextKey,
          revalidated: true,
        };
      return { ...response, responseDigest };
    }
    if (name === "studio_desktop_evidence_image") {
      // Only an existing owner-private PNG created by the separately approved
      // P520 Studio capture profile. No project-file or arbitrary-path reads.
      if (!laneStateDir) fail("STUDIO_IMAGE_STATE_UNAVAILABLE");
      return readStudioDesktopEvidence({
        stateDir: laneStateDir,
        device: config.id,
        project: p.id,
        evidenceId: a.evidenceId,
        expectedSha256: a.expectedSha256,
      });
    }
    if (name === "read_file") {
      const r = p.files.read(a.path);
      const content = redact(r.content);
      return {
        ...r,
        content,
        redacted: content !== r.content,
      };
    }
    if (name === "read_file_tail") {
      const r = p.files.readTail(a.path, a.maxLines);
      const content = redact(r.content);
      return { ...r, content, redacted: content !== r.content };
    }
    if (name === "read_file_range") {
      const r = p.files.readRange(a.path, a.startLine, a.maxLines);
      const content = redact(r.content);
      return {
        ...r,
        content,
        redacted: content !== r.content,
      };
    }
    if (name === "read_files_batch") {
      const files = a.files.map((item) => {
        const r =
          item.startLine === undefined && item.maxLines === undefined
            ? p.files.read(item.path)
            : p.files.readRange(
                item.path,
                item.startLine ?? 1,
                item.maxLines ?? 200,
              );
        const content = redact(r.content);
        return { ...r, content, redacted: content !== r.content };
      });
      return { files, count: files.length };
    }
    if (name === "hyperindex_search" && a.additionalQueries !== undefined)
      return batchHyperSearch(p.files, [a.query, ...a.additionalQueries], {
        maxResults: a.maxResults ?? 10,
      });
    if (
      ["hyperindex_status", "hyperindex_build", "hyperindex_search"].includes(
        name,
      )
    )
      return hyperIndexOperation(name, {
        files: p.files,
        stateDir: config.stateDir,
        project: p.id,
        query: a.query,
        maxResults: a.maxResults,
      });
    if (name === "search_code") {
      const r = p.files.search(a.query, {
        maxResults: a.maxResults,
        pathPrefix: a.pathPrefix,
        caseSensitive: a.caseSensitive,
        extensions: a.extensions,
      });
      return {
        ...r,
        matches: r.matches.map((m) => ({ ...m, text: redact(m.text) })),
      };
    }
    if (name === "model_route_plan") {
      let models = a.models;
      let inventory = { liveOverlay: false };
      if (a.liveRouterOverlay === true) {
        // A requested overlay that cannot be read must fail, never silently
        // fall back to unverified caller metadata.
        const built = buildRoutingInventory({
          ownerRegistry: a.models,
          catalog: await freeRouter().catalog(),
          nowMs: Date.now(),
        });
        models = built.models;
        inventory = {
          liveOverlay: true,
          rejected: built.rejected,
          demoted: built.models
            .filter((m) => m.available === false)
            .map((m) => m.id),
        };
      }
      return {
        ...planSmartModelRoute({ models, task: a.task, state: a.quotaState }),
        inventory,
      };
    }
    if (name === "model_inventory") {
      const registry = config.modelRegistry ?? [];
      const built = buildRoutingInventory({
        ownerRegistry: registry,
        catalog:
          a.liveRouterOverlay === true ? await freeRouter().catalog() : null,
        nowMs: Date.now(),
      });
      return {
        device: config.id,
        project: p.id,
        source: "OWNER_REGISTRY",
        configured: registry.length,
        liveOverlay: a.liveRouterOverlay === true,
        models: built.models,
        rejected: built.rejected,
        demoted: built.models
          .filter((m) => m.available === false)
          .map((m) => m.id),
        modelExecution: "NOT_EXECUTED",
        costProof: "NOT_PROVEN",
      };
    }
    if (name === "browser_grant_status") {
      const grants = browserGrants.list({
        tenant: config.tenant,
        device: config.id,
        project: p.id,
      });
      return {
        device: config.id,
        project: p.id,
        grants,
        active: grants.length,
        issuance: "TRUSTED_HOST_ONLY",
        browserLaunch: "NOT_AVAILABLE",
      };
    }
    if (name === "skill_recommendations")
      return {
        skills: selectSkillPacks({
          objective: a.objective,
          changedFiles: a.changedFiles,
          failureSummary: a.failureSummary,
        }),
        fabricSkills: selectFabricSkills({
          objective: a.objective,
          changedFiles: a.changedFiles,
          failureSummary: a.failureSummary,
        }),
        automaticPlan: {
          ...planAutomaticFabricWork({
            objective: a.objective,
            changedFiles: a.changedFiles.slice(0, 20),
            failureSummary: a.failureSummary,
          }),
          inputPathsTruncated: a.changedFiles.length > 20,
        },
        ...(a.observations === undefined
          ? {}
          : {
              observer: evaluateEngineeringObservations({
                project: p.id,
                observations: a.observations,
              }),
            }),
      };
    if (name.startsWith("mission_") && !autopilot)
      fail("AUTOPILOT_UNAVAILABLE");
    if (name === "mission_compile") {
      if (!canQueueMissionTasks(a.tasks, permissions)) fail("ACCESS_DENIED");
      return autopilot.compileMission({
        project: p.id,
        key: a.key,
        objective: a.objective,
        acceptanceCriteria: a.acceptanceCriteria,
        requirements: a.requirements,
        tasks: a.tasks,
        ownerGates: a.ownerGates,
        definitionOfDone: a.definitionOfDone,
        aiBudget: a.aiBudget,
        specification: a.specification,
      });
    }
    if (name === "mission_status")
      return autopilot.missionStatus(a.mission, p.id);
    if (name === "mission_context_review") {
      const binding = parseMissionBinding(a.binding);
      if (!binding) fail("COMPACT_SESSION_INVALID_MISSION_BINDING");
      const scope = { device: a.device, project: p.id };
      const readHead = async () => {
        const { log } = await dispatchCore(
          "git_log",
          { ...scope, limit: 1 },
          permissions,
        );
        const sha = typeof log === "string" ? log.slice(0, 40) : "";
        return /^[a-f0-9]{40}$/.test(sha) && log.charCodeAt(40) === 9
          ? sha
          : null;
      };
      // A read-only double observation detects ordinary concurrent ref
      // changes without trusting a caller's reported source SHA.
      const sourceBefore = await readHead();
      const { status: gitStatus } = await dispatchCore(
        "git_status",
        scope,
        permissions,
      );
      const catalogue = await dispatchCore(
        "policy_catalog",
        scope,
        permissions,
      );
      const sourceAfter = await readHead();
      const sourceDirty = gitStatus
        .split(String.fromCharCode(10))
        .some(
          (line) =>
            /^[ MADRCUT?!]{2} /.test(line) && line.slice(0, 2).trim() !== "",
        );
      const policyCatalogDigest = createHash("sha256")
        .update(
          JSON.stringify({
            riskClasses: catalogue.riskClasses,
            approvalRequiredFor: catalogue.approvalRequiredFor,
            tools: catalogue.tools,
            commands: catalogue.commands,
          }),
        )
        .digest("hex");
      const mission = autopilot.missionStatus(binding.missionId, p.id);
      return {
        ...reviewMissionBinding({
          project: p.id,
          binding,
          mission,
          sourceBefore,
          sourceAfter,
          sourceDirty,
          policyCatalogDigest,
        }),
        device: config.id,
      };
    }
    if (name === "mission_action_preflight") {
      const review = await dispatchCore(
        "mission_context_review",
        {
          device: a.device,
          project: p.id,
          binding: a.binding,
        },
        permissions,
      );
      const taskScopeMatched =
        review.missionTaskVerified === true &&
        a.requestedTaskId === a.binding.taskId;
      // Task identity alone is insufficient: a client retaining the same
      // task ID must also pin the exact reviewed objective. This hash is a
      // caller-held comparison, NOT a signed owner goal or grant.
      const current = autopilot
        .missionStatus(a.binding.missionId, p.id)
        .tasks.find((task) => task.taskId === a.requestedTaskId);
      const objectiveDigest =
        typeof current?.objective === "string"
          ? createHash("sha256").update(current.objective).digest("hex")
          : null;
      const objectiveMatched =
        taskScopeMatched &&
        objectiveDigest !== null &&
        objectiveDigest === a.expectedObjectiveSha256;
      let status;
      if (!taskScopeMatched) status = "ACTION_TASK_MISMATCH";
      else if (!objectiveMatched) status = "ACTION_OBJECTIVE_DRIFT";
      else if (!review.contextMatched) status = "CONTEXT_REVIEW_REQUIRED";
      else if (review.taskState !== "running") status = "TASK_LEASE_REQUIRED";
      else if (a.requestedAction === "publish")
        status = "PROTECTED_RELEASE_ADMISSION_REQUIRED";
      else status = "LEASE_AND_OWNER_GATES_REQUIRED";
      // Never upgrade a read-only observation into execution authority.
      // The real action still needs its own lease, owner/tenant grants,
      // source-processing consent, license and signed release gates.
      return {
        kind: "codebridge.mission_action_preflight",
        version: 1,
        device: config.id,
        project: p.id,
        requestedTaskId: a.requestedTaskId,
        requestedAction: a.requestedAction,
        referenceStatus: review.status,
        observedTaskState: review.taskState,
        taskScopeMatched,
        objectiveMatched,
        // Never present a caller-supplied goal hash as owner approval.
        objectiveDigestIsNotOwnerGrant: true,
        contextMatched:
          taskScopeMatched && objectiveMatched && review.contextMatched,
        status,
        recommendedAction:
          status === "ACTION_TASK_MISMATCH"
            ? "REVIEW_PROPOSED_TASK_SCOPE"
            : status === "ACTION_OBJECTIVE_DRIFT"
              ? "REVERIFY_CANONICAL_MISSION_OBJECTIVE"
              : status === "CONTEXT_REVIEW_REQUIRED"
                ? "REVALIDATE_EXACT_MISSION_CONTEXT"
                : status === "TASK_LEASE_REQUIRED"
                  ? "VERIFY_LEASE_AND_TASK_DEPENDENCIES"
                  : status === "PROTECTED_RELEASE_ADMISSION_REQUIRED"
                    ? "VERIFY_INDEPENDENT_PROTECTED_RELEASE_GATES"
                    : "VERIFY_LEASE_OWNER_POLICY_AND_SOURCE_CONSENT",
        workAuthorized: false,
        leaseVerified: false,
        ownerApprovalVerified: false,
        signedRuntimeVerified: false,
        actionExecuted: false,
        hostChatControlled: false,
      };
    }
    if (name === "mission_evidence")
      return autopilot.missionEvidence(
        a.mission,
        p.id,
        a.criterionIndex,
        a.evidence,
      );
    if (name.startsWith("autopilot_") && !autopilot)
      fail("AUTOPILOT_UNAVAILABLE");
    if (name === "autoops_fixed_maintenance_request") {
      if (!p.writable) fail("ACCESS_DENIED");
      const received = await requestAutoOpsFixedMaintenance(a);
      return {
        device: config.id,
        project: p.id,
        ...received,
        rootShellGranted: false,
        productionReleaseApproved: false,
      };
    }
    if (name === "autopilot_worker_runtime_status") {
      const source =
        typeof workerRuntimeSource === "function"
          ? workerRuntimeSource()
          : null;
      const observed = (kind) =>
        source === null || !Array.isArray(source[kind])
          ? null
          : source[kind].includes(p.id);
      const nativeRoute =
        p.autopilotCodingWorker?.inferenceRoute ===
        "native-verified-free-cloud-only";
      let nativeReadiness = "NOT_INSTRUMENTED";
      if (nativeRoute && !codingRouteApproved(p.autopilotCodingWorker)) {
        nativeReadiness = "NOT_AUTHORIZED";
      } else if (
        nativeRoute &&
        typeof source?.nativeCodingReadiness === "function"
      ) {
        try {
          const state = source.nativeCodingReadiness(p.id);
          if (
            [
              "NOT_AUTHORIZED",
              "BUSY",
              "FREE_ADMISSION_CACHED",
              "NOT_VERIFIED",
              "PILOT_ELIGIBLE_NOT_ADMITTED",
              "PILOT_EXCHANGE_COOLDOWN",
              "PILOT_ATTEMPT_CONSUMED",
            ].includes(state)
          )
            nativeReadiness = state;
        } catch {
          nativeReadiness = "NOT_VERIFIED";
        }
      }
      const processMetrics = sampleAgentProcessMetrics({
        projects: config.projects,
        project: p.id,
        running: source?.agentRunning === true,
      });
      const autoOps = await readEliteAutoOps(config.id, p.id);
      return {
        device: config.id,
        project: p.id,
        runtimeVersion: VERSION,
        processAvailable: source !== null && source.agentRunning === true,
        evidence:
          source === null ? "NOT_INSTRUMENTED" : "ACTIVE_AGENT_WORKER_HANDLES",
        ...(processMetrics ? { processMetrics } : {}),
        ...(autoOps ? { autoOps } : {}),
        workers: {
          gate: {
            configured: p.autopilotGateWorker?.enabled === true,
            loopStarted: observed("gate"),
          },
          repair: {
            configured: p.autopilotRepairWorker?.enabled === true,
            loopStarted: observed("repair"),
          },
          githubCiWatch: {
            configured:
              p.autopilotCiWatch?.enabled === true ||
              p.ownerCiObserve?.enabled === true,
            loopStarted: observed("githubCiWatch"),
          },
          localDraft: {
            configured: p.autopilotLocalWorker?.enabled === true,
            loopStarted: observed("localDraft"),
          },
          coding: {
            configured: codingRouteApproved(p.autopilotCodingWorker),
            localProcessingApproved:
              p.autopilotCodingWorker?.localProcessingApproved === true,
            loopStarted: observed("coding"),
            ...(nativeRoute
              ? {
                  nativeModelFabric: {
                    readiness: nativeReadiness,
                    evidence: "CACHED_OBSERVATION_ONLY",
                    liveInferenceVerified: false,
                  },
                }
              : {}),
          },
        },
        note: "Loop started is not evidence of successful CI polling, a completed fix, service uptime or deployment.",
      };
    }
    if (name === "autopilot_status") return autopilot.status(p.id, a.limit);
    if (name === "autopilot_continuation_status") {
      const source =
        typeof workerRuntimeSource === "function"
          ? workerRuntimeSource()
          : null;
      return {
        device: config.id,
        project: p.id,
        ...(source && typeof source.continuationStatus === "function"
          ? source.continuationStatus(p.id)
          : {
              installed: false,
              source: "NOT_INSTRUMENTED",
              deliveredThisProcess: null,
              lastError: null,
              automaticChatWake: false,
              backgroundInference: false,
            }),
        next: autopilot.status(p.id, 1).next?.id ?? null,
      };
    }
    if (name === "autopilot_repair_candidate")
      return reviewRepairCandidate({
        project: p,
        journal: autopilot,
        lanes: worktreeLanes(),
        taskId: a.task,
        includePatch: a.includePatch,
      });
    if (name === "autopilot_enqueue") {
      if (!canQueueAutopilotGate(a.key, permissions)) fail("ACCESS_DENIED");
      return autopilot.enqueue({
        project: p.id,
        key: a.key,
        objective: a.objective,
        priority: a.priority,
        dependsOn: a.dependsOn,
      });
    }
    if (name === "autopilot_claim") {
      const claimed = autopilot.claim(p.id, {
        holder: a.holder,
        ...(a.task === undefined
          ? {}
          : { eligible: (task) => task.id === a.task }),
      });
      // Never acknowledge a claim that a worker cannot fence. This catches
      // mixed-version/incorrect journal integrations before a caller attempts
      // an unsafe tokenless checkpoint or completion.
      if (
        claimed !== null &&
        (claimed.state !== "running" ||
          (a.task !== undefined && claimed.id !== a.task) ||
          !z.string().uuid().safeParse(claimed.leaseToken).success ||
          claimed.lease?.holder !== (a.holder ?? null))
      )
        fail("AUTOPILOT_CLAIM_CONTRACT_INVALID");
      return claimed;
    }
    if (name === "autopilot_local_draft") {
      const task = autopilot.get(a.task, p.id);
      if (task.state !== "running") fail("AUTOPILOT_TASK_NOT_RUNNING");
      // Fail fast on a stale or missing lease, before spending local
      // inference time on a proposal this caller is not allowed to save.
      autopilot.assertLease(task, a.leaseToken);
      const existing = task.checkpoint;
      if (existing) {
        if (existing.next !== "LOCAL_DRAFT_AWAITING_REVIEW")
          fail("AUTOPILOT_CHECKPOINT_EXISTS");
        return {
          device: config.id,
          project: p.id,
          task: task.id,
          proposal: existing.summary,
          checkpointAt: existing.at,
          reused: true,
          writesApplied: false,
          paidInference: false,
          reviewRequired: true,
          modelUsage: existing.modelUsage ?? unknownModelReceipt(),
          modelUsageReusedFromCheckpoint: existing.modelUsage !== undefined,
        };
      }
      const prompt = [
        "KMJ CodeBridge OFFLINE TASK DRAFT. You are generating UNTRUSTED advice.",
        "Do not claim to have run commands, tests or edits.",
        "Do not request credentials or publish private code.",
        "Return concise implementation steps and a test plan for human/AI review.",
        "TASK:",
        task.objective.slice(0, 3000),
      ].join("\n");
      const generated = await offlineModel().generate({
        model: a.model,
        prompt,
        maxTokens: a.maxTokens,
        timeoutSeconds: a.timeoutSeconds,
      });
      const proposal = redact(generated.response ?? "").slice(0, 4096);
      if (!proposal.trim()) fail("AUTOPILOT_LOCAL_DRAFT_EMPTY");
      const usage = localModelReceipt(a.model, "autopilot_local_draft");
      const saved = autopilot.checkpoint(a.task, p.id, {
        summary: proposal,
        next: "LOCAL_DRAFT_AWAITING_REVIEW",
        leaseToken: a.leaseToken,
        modelUsage: usage,
      });
      rememberModel(p.id, usage);
      return {
        device: config.id,
        project: p.id,
        task: saved.id,
        proposal: saved.checkpoint.summary,
        checkpointAt: saved.checkpoint.at,
        hitTokenLimit: generated.hitTokenLimit === true,
        reused: false,
        writesApplied: false,
        paidInference: false,
        reviewRequired: true,
        modelUsage: saved.checkpoint.modelUsage,
        modelUsageReusedFromCheckpoint: false,
        next: "Use guarded CodeBridge edits and configured quality gates before completion",
      };
    }
    if (name === "autopilot_checkpoint")
      return autopilot.checkpoint(a.task, p.id, {
        summary: a.summary,
        next: a.next,
        leaseToken: a.leaseToken,
      });
    if (name === "autopilot_wait") {
      // Release the current task's lease first; an authorized blocked task must
      // never hold up independent queued work. A recovery task is metadata only.
      const waiting = autopilot.wait(a.task, p.id, a.reason, a.leaseToken);
      if (!a.blockerCode) return waiting;
      const recoverySpec = remediationTaskForBlocker(a.blockerCode, a.task);
      try {
        const recovery = autopilot.enqueue({
          project: p.id,
          ...recoverySpec,
        });
        return {
          ...waiting,
          remediation: {
            task: recovery.id,
            state: recovery.state,
            queued: true,
            executionStarted: false,
            blockerCode: a.blockerCode,
          },
        };
      } catch {
        // Original wait is already durable. A full journal or idempotency
        // conflict is reported, not turned into fake success.
        return {
          ...waiting,
          remediation: {
            queued: false,
            executionStarted: false,
            blockerCode: a.blockerCode,
            error: "RECOVERY_QUEUE_UNAVAILABLE",
          },
        };
      }
    }
    if (name === "autopilot_resume") {
      const task = autopilot.get(a.task, p.id);
      if (!canQueueAutopilotGate(task.key, permissions)) fail("ACCESS_DENIED");
      return autopilot.resume(a.task, p.id);
    }
    if (name === "autopilot_complete")
      return autopilot.complete(a.task, p.id, {
        state: a.state,
        result: a.result,
        leaseToken: a.leaseToken,
      });
    if (name.startsWith("supervisor_") && !supervisor)
      fail("SUPERVISOR_UNAVAILABLE");
    if (name === "supervisor_status")
      return await supervisor.request({ op: "status", service: a.service });
    if (name === "supervisor_logs")
      return await supervisor.request({
        op: "logs",
        service: a.service,
        lines: a.lines,
      });
    if (name === "supervisor_config_validate")
      return await supervisor.request({
        op: "config_validate",
        service: a.service,
      });
    if (name === "supervisor_disk_space")
      return await supervisor.request({ op: "disk_space" });
    if (name === "supervisor_project_status")
      return await supervisor.request({
        op: "project_status",
        projectId: a.project,
      });
    if (name === "supervisor_device_status")
      return await supervisor.request({ op: "device_status" });
    if (name === "supervisor_main_platform_staging_status") {
      if (
        a.project !== "kmj-main-platform" ||
        config.id !== "kmj-elite-main-platform"
      )
        fail("ACCESS_DENIED");
      return await supervisor.request({
        op: "main_platform_staging_status",
      });
    }
    if (name === "supervisor_main_platform_staging_deploy") {
      if (
        a.project !== "kmj-main-platform" ||
        config.id !== "kmj-elite-main-platform"
      )
        fail("ACCESS_DENIED");
      return await supervisor.request({
        op: "main_platform_staging_deploy",
        approvedSha: a.approvedSha,
        expectedCurrentSha: a.expectedCurrentSha,
        confirmation: a.confirmation,
      });
    }
    if (name === "supervisor_main_platform_production_status") {
      if (a.project !== "kmj-main-platform") fail("ACCESS_DENIED");
      return await supervisor.request({
        op: "main_platform_production_status",
      });
    }
    if (name === "supervisor_main_platform_maintenance_status") {
      if (a.project !== "kmj-main-platform") fail("ACCESS_DENIED");
      return await supervisor.request({
        op: "main_platform_maintenance_status",
      });
    }
    if (name === "supervisor_main_platform_local_backup_evidence") {
      if (
        a.project !== "kmj-main-platform" ||
        config.id !== "kmj-elite-main-platform" ||
        !p.writable
      )
        fail("ACCESS_DENIED");
      return await supervisor.request({
        op: "main_platform_local_backup_evidence",
      });
    }
    if (name === "supervisor_main_platform_backup_inventory") {
      if (
        a.project !== "kmj-main-platform" ||
        config.id !== "kmj-elite-main-platform" ||
        !p.writable
      )
        fail("ACCESS_DENIED");
      return await supervisor.request({
        op: "main_platform_backup_inventory",
      });
    }
    if (
      name === "supervisor_main_platform_public_receipt_refresh_status" ||
      name === "supervisor_main_platform_public_receipt_refresh"
    ) {
      if (
        a.project !== "kmj-main-platform" ||
        config.id !== "kmj-elite-main-platform" ||
        !p.writable
      )
        fail("ACCESS_DENIED");
      if (name === "supervisor_main_platform_public_receipt_refresh_status")
        return await supervisor.request({
          op: "main_platform_public_receipt_refresh_status",
        });
      return await supervisor.request({
        op: "main_platform_public_receipt_refresh",
        confirmation: a.confirmation,
      });
    }
    if (
      name === "supervisor_main_platform_recovery_receipt_refresh_status" ||
      name === "supervisor_main_platform_recovery_receipt_refresh"
    ) {
      if (
        a.project !== "kmj-main-platform" ||
        config.id !== "kmj-elite-main-platform" ||
        !p.writable
      )
        fail("ACCESS_DENIED");
      if (name === "supervisor_main_platform_recovery_receipt_refresh_status")
        return await supervisor.request({
          op: "main_platform_recovery_receipt_refresh_status",
        });
      return await supervisor.request({
        op: "main_platform_recovery_receipt_refresh",
        confirmation: a.confirmation,
      });
    }
    if (
      name === "supervisor_main_platform_stage_diagnostic_status" ||
      name === "supervisor_main_platform_stage_diagnostic_start"
    ) {
      if (
        a.project !== "kmj-main-platform" ||
        config.id !== "kmj-elite-main-platform" ||
        !p.writable
      )
        fail("ACCESS_DENIED");
      if (name === "supervisor_main_platform_stage_diagnostic_status")
        return await supervisor.request({
          op: "main_platform_stage_diagnostic_status",
        });
      return await supervisor.request({
        op: "main_platform_stage_diagnostic_start",
        confirmation: a.confirmation,
      });
    }
    if (name === "supervisor_main_platform_receipt_readback") {
      if (
        a.project !== "kmj-main-platform" ||
        config.id !== "kmj-elite-main-platform" ||
        !p.writable
      )
        fail("ACCESS_DENIED");
      const result = await supervisor.request({
        op: "main_platform_receipt_readback",
      });
      return { response: validateReceiptReadback(result) };
    }
    if (name === "supervisor_main_platform_mail_health") {
      if (
        a.project !== "kmj-main-platform" ||
        config.id !== "kmj-elite-main-platform" ||
        !p.writable
      )
        fail("ACCESS_DENIED");
      const result = await supervisor.request({
        op: "main_platform_mail_health",
      });
      // Trust is verified at this boundary too. Never reflect unknown
      // privileged provider fields even if the Supervisor is misconfigured.
      // supervisorRequest returns the socket wire body's result, not the
      // internal handler envelope { response, afterSend }.
      const raw = result;
      if (
        raw?.schema !== "KMJ_ELITE_MAIL_HEALTH_V1" ||
        raw?.mode !== "READ_ONLY" ||
        raw?.scope !== "kmj-main-platform"
      )
        fail("SUPERVISOR_RECEIPT_INVALID");
      const validCount = (n, maximum = 100000) =>
        Number.isSafeInteger(n) && n >= 0 && n <= maximum ? n : null;
      const validFloat = (n) => {
        if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > 100000)
          return null;
        return n;
      };
      const allow = (obj, keys) => {
        const clean = {};
        if (obj && typeof obj === "object" && !Array.isArray(obj)) {
          for (const key of keys) {
            const value = validCount(obj[key]);
            if (value !== null) clean[key] = value;
          }
        }
        return clean;
      };
      const categoryKeys = [
        "SMTP_525",
        "SMTP_535",
        "SMTP_530",
        "SMTP_454",
        "SMTP_450",
        "AUTH_OTHER",
        "TIMEOUT",
        "CONNECTION_REFUSED",
        "NETWORK_UNREACHABLE",
        "DNS",
        "TLS",
        "OTHER_REDACTED",
        "NO_DELAY_REASON",
        "UNCLASSIFIED",
      ];
      const queueStateKeys = [
        "deferred",
        "active",
        "incoming",
        "hold",
        "maildrop",
        "corrupt",
        "unknown",
      ];
      const queueAgeKeys = [
        "AT_OR_OVER_LIFETIME",
        "WITHIN_24H_OF_LIFETIME",
        "BELOW_WARNING_WINDOW",
        "THRESHOLD_UNKNOWN",
      ];
      let queueDrained = null;
      if (typeof raw.queueDrained === "boolean")
        queueDrained = raw.queueDrained;
      return {
        response: {
          schema: "KMJ_ELITE_MAIL_HEALTH_V1",
          mode: "READ_ONLY",
          scope: "kmj-main-platform",
          inspection: raw.inspection === "PASS" ? "PASS" : "UNAVAILABLE",
          postfixActive: raw.postfixActive === true,
          opendkimActive: raw.opendkimActive === true,
          directMxPrimaryConfigured: raw.directMxPrimaryConfigured === true,
          brevoFallbackConfigured: raw.brevoFallbackConfigured === true,
          queueMessages: validCount(raw.queueMessages),
          queueRecipients: validCount(raw.queueRecipients),
          queueStates: allow(raw.queueStates, queueStateKeys),
          queueAgeBuckets: allow(raw.queueAgeBuckets, queueAgeKeys),
          oldestHours: validFloat(raw.oldestHours),
          unknownAgeMessages: validCount(raw.unknownAgeMessages),
          maximalQueueLifetimeHours: validCount(
            raw.maximalQueueLifetimeHours,
            8760,
          ),
          lastRecordedDelayCategories: allow(
            raw.lastRecordedDelayCategories,
            categoryKeys,
          ),
          queueDrained,
          recipientDeliveryProven: false,
          rootCommandExecutedForMutation: false,
          queueMutation: "NONE",
          dnsMutation: "NONE",
        },
      };
    }
    if (name === "supervisor_elite_server_diagnostics") {
      if (
        a.project !== "kmj-main-platform" ||
        config.id !== "kmj-elite-main-platform" ||
        !p.writable
      )
        fail("ACCESS_DENIED");
      const result = await supervisor.request({
        op: "elite_server_diagnostics",
      });
      return { response: validateEliteServerDiagnosticsReceipt(result) };
    }
    if (name === "product_dev_debug_plan") {
      return {
        response: buildSafeProductDebugResponse(a.productId, {
          includeLogs: a.includeLogs ?? true,
          isolatedGate: a.isolatedGate ?? null,
        }),
      };
    }
    if (name === "supervisor_main_platform_health_unit_receipt") {
      if (
        a.project !== "kmj-main-platform" ||
        config.id !== "kmj-elite-main-platform" ||
        !p.writable
      )
        fail("ACCESS_DENIED");
      return await supervisor.request({
        op: "main_platform_health_unit_receipt",
      });
    }
    if (name === "supervisor_main_platform_offsite_diagnostic") {
      if (
        a.project !== "kmj-main-platform" ||
        config.id !== "kmj-elite-main-platform"
      )
        fail("ACCESS_DENIED");
      return await supervisor.request({
        op: "main_platform_offsite_diagnostic",
        confirmation: a.confirmation,
      });
    }
    if (name === "supervisor_main_platform_writer_identity_inspect") {
      if (
        a.project !== "kmj-main-platform" ||
        config.id !== "kmj-elite-main-platform"
      )
        fail("ACCESS_DENIED");
      return await supervisor.request({
        op: "main_platform_writer_identity_inspect",
        confirmation: a.confirmation,
      });
    }
    if (name === "supervisor_development_privilege_status") {
      if (
        a.project !== "kmj-main-platform" ||
        config.id !== "kmj-elite-main-platform"
      )
        fail("ACCESS_DENIED");
      return await supervisor.request({ op: "development_privilege_status" });
    }
    if (name === "supervisor_development_ci_start") {
      if (
        a.project !== "kmj-main-platform" ||
        config.id !== "kmj-elite-main-platform"
      )
        fail("ACCESS_DENIED");
      return await supervisor.request({
        op: "development_ci_start",
        confirmation: a.confirmation,
      });
    }
    if (name === "supervisor_main_platform_production_activate") {
      if (a.project !== "kmj-main-platform") fail("ACCESS_DENIED");
      return await supervisor.request({
        op: "main_platform_production_activate",
        approvedSha: a.approvedSha,
        expectedCurrentRelease: a.expectedCurrentRelease,
        confirmation: a.confirmation,
      });
    }
    if (name === "supervisor_main_platform_refresh_status")
      return await supervisor.request({ op: "main_platform_refresh_status" });
    if (name === "supervisor_main_platform_refresh")
      return await supervisor.request({ op: "main_platform_refresh" });
    if (name === "supervisor_private_pr322_ci_status")
      return await supervisor.request({ op: "private_pr322_ci_status" });
    if (name === "supervisor_private_pr322_ci_start")
      return await supervisor.request({ op: "private_pr322_ci_start" });
    if (name === "supervisor_private_pr337_ci_status")
      return await supervisor.request({ op: "private_pr337_ci_status" });
    if (name === "supervisor_private_pr337_ci_start")
      return await supervisor.request({ op: "private_pr337_ci_start" });
    if (name === "supervisor_private_pr419_ci_status")
      return await supervisor.request({ op: "private_pr419_ci_status" });
    if (name === "supervisor_private_pr419_ci_start")
      return await supervisor.request({ op: "private_pr419_ci_start" });
    if (name === "supervisor_update_status") {
      if (process.platform === "win32") {
        // The Windows native Supervisor has no update_status operation.
        // Reuse only its already HMAC-authenticated status: never issue
        // update_now/restart or credit the installed release marker as live.
        const status = await supervisor.request({
          op: "status",
          service: "agent",
        });
        if (!isTrustedWindowsSupervisorStatus(status))
          fail("SUPERVISOR_RESPONSE_UNVERIFIED");
        return boundedWindowsUpdaterStatus(status);
      }
      return await supervisor.request({ op: "update_status" });
    }
    if (name === "supervisor_update_check")
      return await supervisor.request({ op: "update_check" });
    if (name === "supervisor_release_history")
      return await supervisor.request({ op: "release_history" });
    if (name === "supervisor_update_rollback")
      return await supervisor.request({ op: "update_rollback" });
    if (name === "supervisor_codebridge_v3_exact_request") {
      if (
        config.id !== "kmj-elite-main-platform" ||
        a.project !== "kmj-main-platform"
      )
        fail("ACCESS_DENIED");
      return await supervisor.request({
        op: "artifact_v3_exact_request",
        revision: a.revision,
        confirmation: a.confirmation,
      });
    }
    if (name === "supervisor_update_now")
      return await supervisor.request({ op: "update_now" });
    if (name === "supervisor_restart")
      return await supervisor.request({ op: "restart", service: a.service });
    if (name === "preview_file")
      return p.files.preview(a.path, a.content, a.expectedHash);
    if (name === "write_file") {
      if (!p.writable) fail("READ_ONLY_PROJECT");
      if (laneStateDir) lanes().assertWritable(p.id, [a.path], a.leaseToken);
      if (a.expectedHash !== null) {
        const before = p.files.read(a.path);
        if (!preservesSensitiveBindings(before.content, a.content))
          fail("SENSITIVE_CONTENT_PROTECTED");
      }
      return p.files.write(a.path, a.content, a.expectedHash);
    }
    if (name === "inspect_large_file") return p.files.inspectLarge(a.path);
    if (name === "read_large_file_range") {
      const result = p.files.readLargeRange(a.path, a.startLine, a.maxLines);
      return {
        ...result,
        content: redact(result.content),
        redacted: redact(result.content) !== result.content,
      };
    }
    if (name === "edit_large_file") {
      if (!p.writable) fail("READ_ONLY_PROJECT");
      if (laneStateDir) lanes().assertWritable(p.id, [a.path], a.leaseToken);
      return p.files.editLarge(
        a.path,
        a.oldText,
        a.newText,
        a.expectedHash,
        preservesSensitiveBindings,
      );
    }
    if (name === "edit_file") {
      if (!p.writable) fail("READ_ONLY_PROJECT");
      if (laneStateDir) lanes().assertWritable(p.id, [a.path], a.leaseToken);
      const before = p.files.read(a.path);
      if (before.sha256 !== a.expectedHash) fail("CONTENT_CONFLICT");
      const first = before.content.indexOf(a.oldText);
      if (first < 0) fail("EDIT_TEXT_NOT_FOUND");
      if (before.content.indexOf(a.oldText, first + a.oldText.length) >= 0)
        fail("EDIT_TEXT_AMBIGUOUS");
      const after =
        before.content.slice(0, first) +
        a.newText +
        before.content.slice(first + a.oldText.length);
      if (!preservesSensitiveBindings(before.content, after))
        fail("SENSITIVE_CONTENT_PROTECTED");
      return p.files.edit(a.path, a.oldText, a.newText, a.expectedHash);
    }
    if (name === "write_files_atomic") {
      if (!p.writable) fail("READ_ONLY_PROJECT");
      if (laneStateDir)
        lanes().assertWritable(
          p.id,
          a.changes.map((change) => change.path),
          a.leaseToken,
        );
      for (const change of a.changes) {
        if (change.expectedHash === null) continue;
        const before = p.files.read(change.path);
        if (!preservesSensitiveBindings(before.content, change.content))
          fail("SENSITIVE_CONTENT_PROTECTED");
      }
      return p.files.writeBatch(a.changes);
    }
    if (name === "git_index_probe") {
      // Inspect, never refresh the index or alter a source file. In
      // particular do not invoke user-defined diff/smudge/clean helpers.
      // The project file policy guards traversal, sensitive files and size.
      const snapshot = p.files.read(a.path);
      const gitDir = path.join(p.files.root, ".git");
      let gitStat;
      try {
        gitStat = fs.lstatSync(gitDir);
      } catch {
        fail("GIT_ROOT_OUTSIDE_PROJECT");
      }
      if (!gitStat.isDirectory() || gitStat.isSymbolicLink())
        fail("GIT_ROOT_OUTSIDE_PROJECT");
      const gitEnv = {
        PATH: process.env.PATH ?? "",
        SystemRoot: process.env.SystemRoot ?? "",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
        GIT_OPTIONAL_LOCKS: "0",
      };
      let indexed;
      try {
        indexed = execFileSync(
          "git",
          [
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.untrackedCache=false",
            "ls-files",
            "--stage",
            "-z",
            "--",
            a.path,
          ],
          {
            cwd: p.files.root,
            encoding: "utf8",
            maxBuffer: 8192,
            timeout: 5000,
            env: gitEnv,
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
      } catch {
        fail("GIT_INDEX_PROBE_FAILED");
      }
      const entries = indexed.split("\0").filter(Boolean);
      if (entries.length !== 1) fail("GIT_INDEX_PROBE_NOT_SINGLE_TRACKED_FILE");
      const fields = entries[0].match(
        /^(100644|100755) ([a-f0-9]{40,64}) 0\t(.+)$/,
      );
      if (
        !fields ||
        fields[3].replaceAll("\\", "/") !== a.path.replaceAll("\\", "/")
      )
        fail("GIT_INDEX_PROBE_INVALID_ENTRY");
      const blobHash = (contents) => {
        const buffer = Buffer.from(contents, "utf8");
        return createHash(fields[2].length === 64 ? "sha256" : "sha1")
          .update(Buffer.from(`blob ${buffer.length}\0`, "utf8"))
          .update(buffer)
          .digest("hex");
      };
      const worktreeRawBlob = blobHash(snapshot.content);
      const normalizedLfBlob = blobHash(
        snapshot.content.replace(/\r\n/g, "\n"),
      );
      return {
        path: a.path,
        indexBlob: fields[2],
        indexMode: fields[1],
        rawBlob: worktreeRawBlob,
        normalizedLfBlob,
        rawEqualsIndex: fields[2] === worktreeRawBlob,
        lfNormalizedEqualsIndex: fields[2] === normalizedLfBlob,
        hasCrLf: snapshot.content.includes("\r\n"),
        worktreeSha256: snapshot.sha256,
        indexChanged: false,
      };
    }
    if (name === "git_reconcile_main") {
      if (!p.writable) fail("READ_ONLY_PROJECT");
      const gitDir = path.join(p.files.root, ".git");
      let gitStat;
      try {
        gitStat = fs.lstatSync(gitDir);
      } catch {
        fail("GIT_ROOT_OUTSIDE_PROJECT");
      }
      if (!gitStat.isDirectory() || gitStat.isSymbolicLink())
        fail("GIT_ROOT_OUTSIDE_PROJECT");
      const common = [
        "--no-optional-locks",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.untrackedCache=false",
      ];
      const gitEnv = {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
        GIT_OPTIONAL_LOCKS: "0",
      };
      const runGit = (args, timeout = 5000) =>
        execFileSync("git", [...common, ...args], {
          cwd: p.files.root,
          encoding: "utf8",
          timeout,
          maxBuffer: 32768,
          env: gitEnv,
          stdio: ["ignore", "pipe", "pipe"],
        });
      let branch;
      try {
        branch = runGit(["symbolic-ref", "--short", "HEAD"]).trim();
      } catch {
        fail("GIT_RECONCILE_BRANCH_FAILED");
      }
      if (branch !== "main") fail("GIT_RECONCILE_NOT_MAIN");
      try {
        runGit(["fetch", "--no-tags", "origin", "main"], 120000);
      } catch {
        fail("GIT_RECONCILE_FETCH_FAILED");
      }
      let remoteHead;
      try {
        remoteHead = runGit(["rev-parse", "origin/main"]).trim();
      } catch {
        fail("GIT_RECONCILE_REMOTE_FAILED");
      }
      if (remoteHead !== a.expectedRemoteHead)
        fail("GIT_RECONCILE_REMOTE_CHANGED");
      let untracked;
      try {
        untracked = runGit([
          "ls-files",
          "--others",
          "--exclude-standard",
        ]).trim();
      } catch {
        fail("GIT_RECONCILE_CHECK_FAILED");
      }
      if (untracked) fail("GIT_RECONCILE_UNTRACKED");
      // The index must be pristine. Never discard staged changes, even if
      // the working tree happens to match a fetched commit.
      const matchesRevision = (args) => {
        try {
          runGit(args);
          return true;
        } catch (error) {
          if (error?.status === 1) return false;
          fail("GIT_RECONCILE_CHECK_FAILED");
        }
      };
      if (!matchesRevision(["diff", "--cached", "--quiet", "HEAD", "--"]))
        fail("GIT_RECONCILE_CONTENT_MISMATCH");
      const alreadyMatchesRemote = matchesRevision([
        "diff",
        "--quiet",
        a.expectedRemoteHead,
        "--",
      ]);
      const cleanCurrentHead = matchesRevision([
        "diff",
        "--quiet",
        "HEAD",
        "--",
      ]);
      if (!alreadyMatchesRemote && !cleanCurrentHead)
        fail("GIT_RECONCILE_CONTENT_MISMATCH");
      // A clean checkout is safe to fast-forward without first writing all
      // newer tracked bytes into it. Never silently rewind or diverge.
      try {
        runGit(["merge-base", "--is-ancestor", "HEAD", a.expectedRemoteHead]);
      } catch (error) {
        if (error?.status === 1) fail("GIT_RECONCILE_NON_FAST_FORWARD");
        fail("GIT_RECONCILE_CHECK_FAILED");
      }
      try {
        if (alreadyMatchesRemote) {
          // Retain the existing hash-guarded content-reconciliation path.
          runGit(["reset", "--hard", a.expectedRemoteHead]);
        } else {
          // Unlike reset --hard, ff-only merge refuses a concurrent dirty
          // worktree; no remote divergence, rebase or forced checkout.
          runGit(["merge", "--ff-only", a.expectedRemoteHead], 120000);
        }
      } catch {
        fail("GIT_RECONCILE_ADVANCE_FAILED");
      }
      let head;
      try {
        head = runGit(["rev-parse", "HEAD"]).trim();
      } catch {
        fail("GIT_RECONCILE_VERIFY_FAILED");
      }
      if (head !== a.expectedRemoteHead) fail("GIT_RECONCILE_VERIFY_FAILED");
      return { reconciled: true, head };
    }
    if (
      name === "git_status" ||
      name === "git_diff" ||
      name === "git_log" ||
      name === "git_show"
    ) {
      const gitDir = path.join(p.files.root, ".git");
      let gitStat;
      try {
        gitStat = fs.lstatSync(gitDir);
      } catch {
        fail("GIT_ROOT_OUTSIDE_PROJECT");
      }
      if (!gitStat.isDirectory() || gitStat.isSymbolicLink())
        fail("GIT_ROOT_OUTSIDE_PROJECT");
      try {
        const common = [
          "--no-optional-locks",
          "-c",
          "core.fsmonitor=false",
          "-c",
          "core.untrackedCache=false",
        ];
        const args =
          name === "git_diff"
            ? [
                ...common,
                "-c",
                "diff.external=",
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--patch",
                "--",
              ]
            : name === "git_log"
              ? [
                  ...common,
                  "log",
                  `-${a.limit}`,
                  "--date=iso-strict",
                  "--pretty=format:%H%x09%ad%x09%an%x09%s",
                  "--no-decorate",
                ]
              : name === "git_show"
                ? [
                    ...common,
                    "-c",
                    "diff.external=",
                    "show",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--date=iso-strict",
                    "--format=fuller",
                    "--patch",
                    "--stat",
                    a.commit,
                    "--",
                  ]
                : [
                    ...common,
                    "status",
                    "--porcelain=v1",
                    "--branch",
                    "--untracked-files=normal",
                  ];
        const runGit = (argv) =>
          execFileSync("git", argv, {
            cwd: p.files.root,
            encoding: "utf8",
            timeout: 5000,
            maxBuffer:
              name === "git_diff" || name === "git_show" ? 131072 : 32768,
            env: {
              PATH: process.env.PATH,
              SystemRoot: process.env.SystemRoot,
              GIT_CONFIG_NOSYSTEM: "1",
              GIT_CONFIG_GLOBAL:
                process.platform === "win32" ? "NUL" : "/dev/null",
              GIT_TERMINAL_PROMPT: "0",
              GIT_OPTIONAL_LOCKS: "0",
            },
          });
        // Observe the commit on both sides of status. A moving or unborn
        // HEAD is not a verified source identity.
        const readHead = () => {
          try {
            const head = runGit([
              ...common,
              "rev-parse",
              "--verify",
              "HEAD",
            ]).trim();
            return /^[a-f0-9]{40}$/.test(head) ? head : null;
          } catch {
            return null;
          }
        };
        const before = name === "git_status" ? readHead() : null;
        const output = runGit(args);
        const after = name === "git_status" ? readHead() : null;
        const redacted = redact(output);
        if (name === "git_diff" || name === "git_show") {
          const bytes = Buffer.from(redacted);
          const truncated = bytes.length > 65536;
          const text = truncated
            ? bytes.subarray(0, 65536).toString("utf8")
            : redacted;
          return name === "git_diff"
            ? { diff: text, truncated }
            : { show: text, truncated };
        }
        if (name === "git_log") return { log: redacted };
        return {
          status: redacted,
          head: before !== null && before === after ? after : null,
        };
      } catch {
        fail(
          name === "git_diff"
            ? "GIT_DIFF_FAILED"
            : name === "git_log"
              ? "GIT_LOG_FAILED"
              : name === "git_show"
                ? "GIT_SHOW_FAILED"
                : "GIT_STATUS_FAILED",
        );
      }
    }
    if (name === "list_project_commands")
      return {
        commands: [
          ...Object.entries(p.commands ?? {}).map(([id, profile]) => ({
            id,
            invocationTool: "ide_run_project_task",
            category: profile.category,
            description: profile.description,
            risk: commandRisk(profile.category),
            approvalRequired: approvalRequired(commandRisk(profile.category)),
            ...(profile.requireIsolatedLane === true ||
            commandRequiresIsolatedLane(id)
              ? { requiresIsolatedLane: true }
              : {}),
            variants: Object.keys(profile.variants),
          })),
          // Legacy captured clients already expose this bounded operation.
          ...(p.id === "kmj-codebridge" &&
          config.id === "kmj-codebridge-elite" &&
          p.writable
            ? [
                {
                  id: "autoops_fixed_maintenance_request",
                  invocationTool: "run_project_command",
                  category: "fixed_maintenance",
                  description:
                    "Explicitly request only the owner-enrolled fixed AutoOps maintenance socket, with pinned host policy, one-minute rate limit and a bounded execution receipt. No shell or production release.",
                  risk: "PRIVILEGED",
                  approvalRequired: true,
                  variants: ["RUN_FIXED_KMJ_AUTOOPS_MAINTENANCE"],
                },
              ]
            : []),
          // First-party compatibility profile for clients whose captured MCP
          // tool list omits the newer browser_qa_start operation.
          ...(p.id === "kmj-main-platform" && p.writable
            ? [
                {
                  id: "browser_public_qa",
                  invocationTool: "run_project_command",
                  category: "build",
                  description:
                    "Fixed-origin anonymous Chrome QA: start captures private screenshots; semantic returns bounded layout/accessibility diagnostics without screenshots. No arbitrary URL, login, shell, or sandbox bypass.",
                  risk: "TEST",
                  approvalRequired: false,
                  variants: ["start", "semantic"],
                },
                {
                  id: "main_platform_ui_deps",
                  invocationTool: "run_project_command",
                  category: "build",
                  description:
                    "Explicitly install SHA-pinned frontend dependencies into the private Main Platform CI worktree. Uses committed apps/platform/package-lock.json, ignores npm lifecycle scripts and never modifies the shared checkout.",
                  risk: "TEST",
                  approvalRequired: false,
                  variants: ["ci"],
                },
                {
                  id: "main_platform_php_deps",
                  invocationTool: "run_project_command",
                  category: "build",
                  description:
                    "Explicit, SHA-pinned PHP Composer install (ci), Wayfinder route generation (routes) or the Laravel test suite (test) in the same private Main Platform CI worktree. Fixed argv; tests use a fixed in-memory SQLite testing env. No Composer plugins/scripts, no production env/DB or shared checkout.",
                  risk: "TEST",
                  approvalRequired: false,
                  variants: ["ci", "routes", "test"],
                },
              ]
            : []),
          // Existing clients can invoke this fixed read-only supervisor
          // inventory without recapturing a new MCP tool catalog. Unlike
          // starting a backup, it NEVER starts a service or approves release.
          ...(p.id === "kmj-main-platform" &&
          p.writable &&
          config.id === "kmj-elite-main-platform" &&
          supervisor
            ? [
                {
                  id: "main_platform_offsite_status",
                  invocationTool: "run_project_command",
                  category: "inspect",
                  description:
                    "Read fixed KMJ-elite backup and health service/timer status via the approved root supervisor; no file contents, SSH access, transfer, restore, or release approval.",
                  risk: "READ",
                  approvalRequired: false,
                  variants: ["overview"],
                },
                {
                  id: "main_platform_local_backup_evidence",
                  invocationTool: "run_project_command",
                  category: "inspect",
                  description:
                    "Read fixed root-only local daily PGDMP and age cipher/sidecar freshness via Supervisor, no shell/argv or production changes; never proves remote restore or health unit success.",
                  risk: "READ",
                  approvalRequired: false,
                  variants: ["overview"],
                },
                {
                  id: "main_platform_backup_inventory",
                  invocationTool: "run_project_command",
                  category: "inspect",
                  description:
                    "Fixed read-only daily/vault inventory, orphan classification, retention PREVIEW and health unit status. No delete, backup, shell, secrets, restore proof or owner approval.",
                  risk: "READ",
                  approvalRequired: false,
                  variants: ["overview"],
                },
                {
                  id: "main_platform_health_unit_receipt",
                  invocationTool: "run_project_command",
                  category: "inspect",
                  description:
                    "Read only the exact health-check systemd unit invocation result and journal success marker; never prints log lines, runs a service or claims the timer triggered.",
                  risk: "READ",
                  approvalRequired: false,
                  variants: ["overview"],
                },
                {
                  id: "main_platform_offsite_diagnostic",
                  invocationTool: "run_project_command",
                  category: "inspect",
                  description:
                    "Explicitly run the fixed, root-owned SHA-pinned READ-ONLY exit-255 journal classifier via Supervisor. Requires the exact confirmation variant and execute permission; only fixed failure classes returned. No raw journal, SSH, keys, backup, restore or release approval.",
                  risk: "READ",
                  approvalRequired: true,
                  variants: [OFFSITE_DIAGNOSTIC_CONFIRMATION],
                },
                {
                  id: "main_platform_writer_identity_inspect",
                  invocationTool: "run_project_command",
                  category: "inspect",
                  description:
                    "Exact root-owned SHA-pinned read-only production FPM listener and writer identity diagnostic via trusted Supervisor. Requires execute grant and literal owner confirmation; no arbitrary path, shell, PID, port, release, permissions or broker start.",
                  risk: "READ",
                  approvalRequired: true,
                  variants: [WRITER_IDENTITY_INSPECT_CONFIRMATION],
                },
              ]
            : []),
          // Host-specific read-only storage inventory without root/sudo or
          // arbitrary args; supported even when the privileged supervisor is
          // not installed. Requires the existing project execute permission.
          ...(p.id === "kmj-cloudos" && p.writable && config.id === "google-vps"
            ? [
                {
                  id: "cloudos_host_storage_audit",
                  invocationTool: "run_project_command",
                  category: "inspect",
                  description:
                    "Read fixed Google VPS disk and CloudOS service sizes without sudo, file changes, arbitrary shell, or production release credit.",
                  risk: "READ",
                  approvalRequired: false,
                  variants: ["overview"],
                },
                {
                  id: "cloudos_n2_guest_readiness",
                  invocationTool: "run_project_command",
                  category: "inspect",
                  description:
                    "Fixed N2/KVM/guest tools inspection without sudo, arbitrary commands, VM starts or release credit.",
                  risk: "READ",
                  approvalRequired: false,
                  variants: ["check"],
                },
              ]
            : []),
          // Fixed host-specific loopback-only HTTPS audit. It cannot modify
          // nginx, services or certificates, and cannot prove public reachability.
          ...(p.id === "kmj-cloudos" &&
          p.writable &&
          config.id === "kmj-elite-cloudos"
            ? [
                {
                  id: "cloudos_origin_https_audit",
                  invocationTool: "run_project_command",
                  category: "inspect",
                  description:
                    "Check exact CloudOS loopback API and trusted SNI HTTPS on KMJ-elite without Nginx, TLS or production changes.",
                  risk: "READ",
                  approvalRequired: false,
                  variants: ["check"],
                },
              ]
            : []),
          // CloudOS already has an authorized QA runner, but older installed
          // agents report commands: [] and the shared checkout is dirty.
          // Expose a fixed, supervisor-independent, HEAD-pinned test lane.
          ...(p.id === "kmj-cloudos" && p.writable && p.gates?.full
            ? [
                {
                  id: "cloudos_release_qa",
                  invocationTool: "run_project_command",
                  category: "build",
                  description:
                    "Run CloudOS Python regression tests only in a detached, immutable-HEAD Git worktree; never the dirty shared checkout. This is NOT production release-gate credit.",
                  risk: "TEST",
                  approvalRequired: false,
                  variants: ["full"],
                },
              ]
            : []),
        ],
      };
    // An optional laneId resolves only to a worktree this project already
    // prepared; the job label records the lane so receipts show where it ran.
    const laneCwd = (laneId) => {
      if (laneId === undefined) return p.files.root;
      const lane = worktreeLanes()
        .entries(p.id, p.files.root)
        .find((row) => row.laneId === laneId);
      if (!lane) fail("WORKTREE_NOT_FOUND");
      // A quarantined Git link is never a valid working directory, even for
      // an otherwise approved non-pinned command.
      if (lane.broken) fail("WORKTREE_GIT_FAILED");
      return lane.path;
    };
    const laneLabel = (label, laneId) =>
      laneId !== undefined ? `${label}@${laneId}` : label;
    if (name === "ide_run_project_task") {
      // Only already-approved configured profiles. Do not expose the special
      // built-in supervisors or any caller-specified executable/shell.
      if (!permissions.includes("read")) fail("ACCESS_DENIED");
      const profile = (p.commands ?? {})[a.command];
      if (!profile || !Object.hasOwn(profile.variants ?? {}, a.variant))
        fail("IDE_COMMAND_NOT_CONFIGURED");
      const existing = await dispatchCore(
        "run_project_command",
        {
          device: a.device,
          project: p.id,
          command: a.command,
          variant: a.variant,
          requestKey: a.requestKey,
          ...(a.laneId === undefined ? {} : { laneId: a.laneId }),
          ...(a.expectedHead === undefined
            ? {}
            : { expectedHead: a.expectedHead }),
        },
        permissions,
      );
      if (!existing || typeof existing.id !== "string")
        fail("IDE_JOB_UNAVAILABLE");
      const state = await dispatchCore(
        "get_job_status",
        {
          device: a.device,
          project: p.id,
          job: existing.id,
          waitMs: a.waitMs,
          tailChars: 8192,
        },
        permissions,
      );
      return compactIdeJobReceipt(state);
    }
    if (name === "ide_job_receipt") {
      const state = await dispatchCore(
        "get_job_status",
        {
          device: a.device,
          project: p.id,
          job: a.job,
          waitMs: a.waitMs,
          tailChars: 8192,
        },
        permissions,
      );
      return compactIdeJobReceipt(state);
    }
    if (name === "run_project_command") {
      // Exact owner-confirmed fallback for older MCP catalogs. All accepted
      // parameters are fixed; requestKey is transport metadata, not a command.
      if (a.command === "autoops_fixed_maintenance_request") {
        if (
          a.variant !== "RUN_FIXED_KMJ_AUTOOPS_MAINTENANCE" ||
          a.laneId !== undefined ||
          a.expectedHead !== undefined
        )
          fail("COMMAND_NOT_ALLOWED");
        if (
          p.id !== "kmj-codebridge" ||
          config.id !== "kmj-codebridge-elite" ||
          !p.writable
        )
          fail("ACCESS_DENIED");
        const result = await requestAutoOpsFixedMaintenance({
          device: a.device,
          project: p.id,
          confirmation: a.variant,
        });
        return {
          command: a.command,
          variant: a.variant,
          ...result,
          rootShellGranted: false,
          productionReleaseApproved: false,
        };
      }
      // The CloudOS project has no administrator-configured command profiles
      // on its existing enrolled VPS, while the shared libvirt checkout is
      // dirty. Keep this compatible with older MCP clients and require the
      // existing execute grant. No root supervisor, shell, caller-selected
      // path/ref/args or deployment is needed.
      // Older MCP clients cannot see the newer dedicated diagnostic tool.
      // Reuse ONLY its already-reviewed pinned Supervisor operation through
      // this named profile. The variant itself is the explicit approval
      // literal; this does not grant a generic privileged read or shell.
      // Legacy MCP clients already advertise run_project_command. This named
      // variant is the *same* pinned root-owned inspect-only Supervisor action,
      // never an alternative command runner or release-approval mechanism.
      if (a.command === "main_platform_writer_identity_inspect") {
        if (
          a.variant !== WRITER_IDENTITY_INSPECT_CONFIRMATION ||
          a.laneId !== undefined ||
          a.expectedHead !== undefined
        )
          fail("COMMAND_NOT_ALLOWED");
        if (
          p.id !== "kmj-main-platform" ||
          config.id !== "kmj-elite-main-platform" ||
          !p.writable
        )
          fail("MAIN_PLATFORM_WRITER_INSPECT_NOT_AUTHORIZED");
        if (!supervisor) fail("SUPERVISOR_UNAVAILABLE");
        const received = await supervisor.request({
          op: "main_platform_writer_identity_inspect",
          confirmation: WRITER_IDENTITY_INSPECT_CONFIRMATION,
        });
        const state = received?.response ?? received;
        const evidence = state?.diagnostic;
        if (
          state?.mode !== "READ_ONLY_FIXED_DIAGNOSTIC" ||
          state?.scope !== "kmj-main-platform" ||
          state?.rootBrokerInstalled !== false ||
          state?.releaseApprovalGranted !== false ||
          state?.productionMutation !== "NONE" ||
          state?.rawProcessDataExposed !== false ||
          !evidence ||
          typeof evidence !== "object" ||
          Array.isArray(evidence) ||
          evidence.status !== "READY_FOR_OWNER_REVIEW_NOT_INSTALLED" ||
          !Number.isSafeInteger(evidence.productionPoolWorkers) ||
          evidence.productionPoolWorkers < 1 ||
          evidence.productionPoolWorkers > 1024 ||
          evidence.activationRequestCreated !== false ||
          evidence.brokerStarted !== false ||
          evidence.activationApproved !== false ||
          evidence.productionReleaseVerified !== false ||
          evidence.productionMutation !== "NONE"
        )
          fail("MAIN_PLATFORM_WRITER_INSPECT_UNVERIFIED");
        return {
          command: "main_platform_writer_identity_inspect",
          status: "READY_FOR_OWNER_REVIEW_NOT_INSTALLED",
          productionPoolWorkers: evidence.productionPoolWorkers,
          source: "FIXED_SHA_PINNED_SUPERVISOR",
          rootBrokerInstalled: false,
          releaseApprovalGranted: false,
          productionReleaseVerified: false,
          productionMutation: "NONE",
        };
      }
      if (a.command === "main_platform_offsite_diagnostic") {
        if (
          a.variant !== OFFSITE_DIAGNOSTIC_CONFIRMATION ||
          a.laneId !== undefined ||
          a.expectedHead !== undefined
        )
          fail("COMMAND_NOT_ALLOWED");
        if (
          p.id !== "kmj-main-platform" ||
          config.id !== "kmj-elite-main-platform" ||
          !p.writable
        )
          fail("MAIN_PLATFORM_OFFSITE_DIAGNOSTIC_NOT_AUTHORIZED");
        if (!supervisor) fail("SUPERVISOR_UNAVAILABLE");
        const received = await supervisor.request({
          op: "main_platform_offsite_diagnostic",
          confirmation: OFFSITE_DIAGNOSTIC_CONFIRMATION,
        });
        const state = received?.response ?? received;
        const diagnostic = state?.diagnostic;
        const classes = new Set(FAILURE_CLASSES);
        if (
          state?.mode !== "READ_ONLY_FIXED_DIAGNOSTIC" ||
          state?.scope !== "kmj-main-platform" ||
          state?.unit !== "kmj-elite-offsite-backup.service" ||
          state?.mutations !== "NONE" ||
          state?.rawJournalExposed !== false ||
          state?.recentBackupVerified !== false ||
          state?.restoreVerified !== false ||
          state?.productionReleaseApprovedByThisCheck !== false ||
          !diagnostic ||
          typeof diagnostic !== "object" ||
          Array.isArray(diagnostic) ||
          !classes.has(diagnostic.failure_class) ||
          !["EXACT_INVOCATION", "UNAVAILABLE"].includes(
            diagnostic.journal_scope,
          ) ||
          !["exit-code", "success", "signal", "timeout"].includes(
            diagnostic.result,
          ) ||
          !/^(?:[0-9]{1,3}|unknown)$/.test(diagnostic.exec_main_status ?? "")
        )
          fail("MAIN_PLATFORM_OFFSITE_DIAGNOSTIC_UNVERIFIED");
        const exit255Observed =
          diagnostic.exec_main_status === "255" &&
          diagnostic.result === "exit-code";
        if (diagnostic.failure_class === "NOT_EXIT_255") {
          const non255Observed =
            /^[0-9]{1,3}$/.test(diagnostic.exec_main_status) &&
            Number(diagnostic.exec_main_status) <= 254 &&
            diagnostic.load_state === "loaded" &&
            ["inactive/dead", "failed/failed"].includes(
              diagnostic.active_state,
            ) &&
            diagnostic.journal_scope === "UNAVAILABLE";
          if (!non255Observed)
            fail("MAIN_PLATFORM_OFFSITE_DIAGNOSTIC_UNVERIFIED");
        } else if (
          diagnostic.failure_class !== "UNKNOWN_EXIT_255_NEEDS_LOG" &&
          (!exit255Observed || diagnostic.journal_scope !== "EXACT_INVOCATION")
        )
          fail("MAIN_PLATFORM_OFFSITE_DIAGNOSTIC_UNVERIFIED");
        return {
          command: "main_platform_offsite_diagnostic",
          mode: "READ_ONLY_FIXED_DIAGNOSTIC",
          failureClass: diagnostic.failure_class,
          journalScope: diagnostic.journal_scope,
          exit255Observed,
          rawJournalExposed: false,
          candidateEncryptedOffsiteVerified: false,
          independentRestoreVerified: false,
          rollbackVerified: false,
          productionApprovalChanged: false,
        };
      }
      if (a.command === "main_platform_offsite_status") {
        if (
          a.variant !== "overview" ||
          a.laneId !== undefined ||
          a.expectedHead !== undefined
        )
          fail("COMMAND_NOT_ALLOWED");
        if (
          p.id !== "kmj-main-platform" ||
          config.id !== "kmj-elite-main-platform" ||
          !p.writable
        )
          fail("MAIN_PLATFORM_OFFSITE_STATUS_NOT_AUTHORIZED");
        if (!supervisor) fail("SUPERVISOR_UNAVAILABLE");
        // An installed supervisor returns fixed unit metadata only. Never
        // trust it as backup, restore, offsite transfer, or rollback evidence.
        // Avoid forwarding extra/unexpected fields from its response.
        const received = await supervisor.request({
          op: "main_platform_maintenance_status",
        });
        const state = received?.response ?? received;
        const service = state?.services?.offsiteBackup;
        const timer = state?.services?.offsiteBackupTimer;
        const health = state?.services?.healthCheck;
        const v3Service = state?.services?.v3DualLocalBackupService;
        const v3Timer = state?.services?.v3DualLocalBackupTimer;
        const safe = (unit) => ({
          installed: unit?.installed === true,
          activeState: ["active", "inactive", "failed"].includes(
            unit?.activeState,
          )
            ? unit.activeState
            : "unknown",
          result: ["success", "exit-code", "signal", "timeout"].includes(
            unit?.result,
          )
            ? unit.result
            : "unknown",
          execMainStatus:
            typeof unit?.execMainStatus === "string" &&
            /^(?:0|[1-9][0-9]{0,2})$/.test(unit.execMainStatus)
              ? unit.execMainStatus
              : null,
        });
        return {
          command: "main_platform_offsite_status",
          mode: "READ_ONLY",
          backupService: safe(service),
          backupTimer: safe(timer),
          healthCheck: safe(health),
          // Fixed V3 schedule is separate from the legacy offsite timer.
          // Unknown/missing fields are explicitly unverified, never healthy.
          v3BackupService: safe(v3Service),
          v3BackupTimer: safe(v3Timer),
          // Always explicitly distinguish service success from independent
          // proof of the current candidate's encrypted remote recovery.
          candidateEncryptedOffsiteVerified: false,
          independentRestoreVerified: false,
          rollbackVerified: false,
          productionApprovalChanged: false,
        };
      }
      if (a.command === "main_platform_local_backup_evidence") {
        if (
          a.variant !== "overview" ||
          a.laneId !== undefined ||
          a.expectedHead !== undefined
        )
          fail("COMMAND_NOT_ALLOWED");
        if (
          p.id !== "kmj-main-platform" ||
          config.id !== "kmj-elite-main-platform" ||
          !p.writable
        )
          fail("MAIN_PLATFORM_BACKUP_EVIDENCE_NOT_AUTHORIZED");
        if (!supervisor) fail("SUPERVISOR_UNAVAILABLE");
        const received = await supervisor.request({
          op: "main_platform_local_backup_evidence",
        });
        const evidence = received?.response ?? received;
        // Rebuild the receipt from allowlisted fields. Never pass through
        // arbitrary Supervisor response data to old captured MCP clients.
        const clean = (item) => ({
          state: ["MISSING", "PRESENT", "UNVERIFIED"].includes(item?.state)
            ? item.state
            : "UNVERIFIED",
          fresh: item?.fresh === true,
          stamp:
            typeof item?.stamp === "string" &&
            /^20[0-9]{6}T[0-9]{6}Z$/.test(item.stamp)
              ? item.stamp
              : null,
          ageHours:
            typeof item?.ageHours === "number" &&
            Number.isFinite(item.ageHours) &&
            item.ageHours >= 0 &&
            item.ageHours < 1000000
              ? item.ageHours
              : null,
          bytes:
            Number.isSafeInteger(item?.bytes) &&
            item.bytes >= 0 &&
            item.bytes <= 8 * 1024 ** 3
              ? item.bytes
              : null,
        });
        return {
          command: "main_platform_local_backup_evidence",
          mode: "READ_ONLY",
          daily: clean(evidence?.daily),
          vault: clean(evidence?.vault),
          localHealthArtifactsFresh:
            evidence?.localHealthArtifactsFresh === true,
          exactHealthUnitExitVerified: false,
          remoteShaReadbackVerified: false,
          independentRestoreVerified: false,
          productionReleaseApproved: false,
          rootShellExecuted: false,
          mutations: "NONE",
        };
      }
      if (a.command === "main_platform_backup_inventory") {
        if (
          a.variant !== "overview" ||
          a.laneId !== undefined ||
          a.expectedHead !== undefined
        )
          fail("COMMAND_NOT_ALLOWED");
        if (
          p.id !== "kmj-main-platform" ||
          config.id !== "kmj-elite-main-platform" ||
          !p.writable
        )
          fail("MAIN_PLATFORM_BACKUP_INVENTORY_NOT_AUTHORIZED");
        if (!supervisor) fail("SUPERVISOR_UNAVAILABLE");
        const received = await supervisor.request({
          op: "main_platform_backup_inventory",
        });
        const raw = received?.response ?? received;
        const natural = (number, limit) =>
          Number.isSafeInteger(number) && number >= 0 && number <= limit
            ? number
            : 0;
        const stamp = (value) =>
          typeof value === "string" && /^20[0-9]{6}T[0-9]{6}Z$/.test(value)
            ? value
            : null;
        const onlyStamps = (value) =>
          Array.isArray(value)
            ? value.slice(0, 3).map(stamp).filter(Boolean)
            : [];
        const daily = raw?.daily;
        const vault = raw?.vault;
        const preview = raw?.retentionPreview;
        const dailyInspected = daily?.status === "INSPECTED";
        const vaultInspected = vault?.status === "INSPECTED";
        const unitResult = [
          "success",
          "exit-code",
          "signal",
          "timeout",
        ].includes(raw?.healthUnit?.result)
          ? raw.healthUnit.result
          : "unknown";
        const healthExit =
          typeof raw?.healthUnit?.exitCode === "string" &&
          /^(?:0|[1-9][0-9]{0,2})$/.test(raw.healthUnit.exitCode)
            ? raw.healthUnit.exitCode
            : "unknown";
        const verdict = [
          "INSPECTION_BLOCKED",
          "LOCAL_ARTIFACTS_STALE_OR_MISSING",
          "HEALTH_UNIT_NOT_PASSING",
          "LOCAL_PRESENT_UNIT_MARKER_NOT_ATTESTED",
        ].includes(raw?.verdict)
          ? raw.verdict
          : "INSPECTION_BLOCKED";
        return {
          command: "main_platform_backup_inventory",
          mode: "READ_ONLY",
          daily: {
            status: dailyInspected ? "INSPECTED" : "BLOCKED",
            timestampedDirectoryCount: natural(
              daily?.timestampedDirectoryCount,
              512,
            ),
            validDumpCount: natural(daily?.validDumpCount, 512),
            missingDumpCount: natural(daily?.missingDumpCount, 512),
            newestStamp: stamp(daily?.newestStamp),
            newestFresh: daily?.newestFresh === true,
          },
          vault: {
            status: vaultInspected ? "INSPECTED" : "BLOCKED",
            cipherCount: natural(vault?.cipherCount, 512),
            pairedCount: natural(vault?.pairedCount, 512),
            cipherWithoutSidecarCount: natural(
              vault?.cipherWithoutSidecarCount,
              512,
            ),
            sidecarWithoutCipherCount: natural(
              vault?.sidecarWithoutCipherCount,
              512,
            ),
            newestStamp: stamp(vault?.newestStamp),
            newestFresh: vault?.newestFresh === true,
            cipherDigestComparedToSidecar: false,
            remoteRestoreVerified: false,
          },
          correlation: {
            sameNewestStamp: raw?.correlation?.sameNewestStamp === true,
            localArtifactsFresh: raw?.correlation?.localArtifactsFresh === true,
          },
          retentionPreview: {
            fixedKeepCount: 34,
            candidateDailyCount: natural(preview?.candidateDailyCount, 512),
            candidateCipherPairCount: natural(
              preview?.candidateCipherPairCount,
              512,
            ),
            exampleOldestDailyStamps: onlyStamps(
              preview?.exampleOldestDailyStamps,
            ),
            exampleOldestCipherPairStamps: onlyStamps(
              preview?.exampleOldestCipherPairStamps,
            ),
            inspectionComplete: preview?.inspectionComplete === true,
            policyApproved: false,
            deletionAuthorized: false,
          },
          healthUnit: {
            result: unitResult,
            exitCode: healthExit,
            ownInvocationMarkerVerified: false,
            scheduledTimerRunProven: false,
          },
          verdict,
          remoteSftpShaVerified: false,
          independentRestoreVerified: false,
          productionReleaseApproved: false,
          automaticRepairPerformed: false,
          shellExecuted: false,
          mutations: "NONE",
        };
      }
      if (a.command === "main_platform_health_unit_receipt") {
        if (
          a.variant !== "overview" ||
          a.laneId !== undefined ||
          a.expectedHead !== undefined
        )
          fail("COMMAND_NOT_ALLOWED");
        if (
          p.id !== "kmj-main-platform" ||
          config.id !== "kmj-elite-main-platform" ||
          !p.writable
        )
          fail("MAIN_PLATFORM_HEALTH_RECEIPT_NOT_AUTHORIZED");
        if (!supervisor) fail("SUPERVISOR_UNAVAILABLE");
        const received = await supervisor.request({
          op: "main_platform_health_unit_receipt",
        });
        const receipt = received?.response ?? received;
        const result = ["success", "exit-code", "signal", "timeout"].includes(
          receipt?.unitResult,
        )
          ? receipt.unitResult
          : "unknown";
        const code =
          typeof receipt?.unitExit === "string" &&
          /^(?:0|[1-9][0-9]{0,2})$/.test(receipt.unitExit)
            ? receipt.unitExit
            : "unknown";
        const marker = receipt?.healthPassMarkerInOwnInvocation === true;
        return {
          command: "main_platform_health_unit_receipt",
          mode: "READ_ONLY",
          unitResult: result,
          unitExit: code,
          invocationAvailable: receipt?.invocationAvailable === true,
          healthPassMarkerInOwnInvocation: marker,
          unitInvocationPass: result === "success" && code === "0" && marker,
          scheduledTimerRunProven: false,
          independentRestoreVerified: false,
          rawJournalExposed: false,
          mutations: "NONE",
        };
      }
      if (a.command === "cloudos_host_storage_audit") {
        if (
          a.variant !== "overview" ||
          a.laneId !== undefined ||
          a.expectedHead !== undefined
        )
          fail("COMMAND_NOT_ALLOWED");
        if (p.id !== "kmj-cloudos" || config.id !== "google-vps" || !p.writable)
          fail("CLOUDOS_HOST_AUDIT_NOT_AUTHORIZED");
        return runner.run({
          project: p.id,
          gate: "command:cloudos_host_storage_audit:overview:inspect",
          key: a.requestKey,
          cwd: p.files.root,
          command: "python3",
          args: ["-I", "-B", "-c", CLOUDOS_HOST_STORAGE_AUDIT_PYTHON],
          timeoutMs: 180000,
        });
      }
      if (a.command === "cloudos_n2_guest_readiness") {
        if (
          a.variant !== "check" ||
          a.laneId !== undefined ||
          a.expectedHead !== undefined
        )
          fail("COMMAND_NOT_ALLOWED");
        if (p.id !== "kmj-cloudos" || config.id !== "google-vps" || !p.writable)
          fail("CLOUDOS_N2_READINESS_NOT_AUTHORIZED");
        return runner.run({
          project: p.id,
          gate: "command:cloudos_n2_guest_readiness:check:inspect",
          key: a.requestKey,
          cwd: p.files.root,
          command: "python3",
          args: ["-I", "-B", "-c", CLOUDOS_N2_READINESS_PYTHON],
          timeoutMs: 30000,
        });
      }
      if (a.command === "cloudos_origin_https_audit") {
        if (
          a.variant !== "check" ||
          a.laneId !== undefined ||
          a.expectedHead !== undefined
        )
          fail("COMMAND_NOT_ALLOWED");
        if (
          p.id !== "kmj-cloudos" ||
          config.id !== "kmj-elite-cloudos" ||
          !p.writable
        )
          fail("CLOUDOS_ORIGIN_HTTPS_AUDIT_NOT_AUTHORIZED");
        return runner.run({
          project: p.id,
          gate: "command:cloudos_origin_https_audit:check:inspect",
          key: a.requestKey,
          cwd: p.files.root,
          command: "python3",
          args: ["-I", "-B", "-c", CLOUDOS_ELITE_ORIGIN_HTTPS_AUDIT_PYTHON],
          timeoutMs: 30000,
        });
      }
      if (a.command === "cloudos_release_qa") {
        if (a.variant !== "full" || a.laneId !== undefined)
          fail("COMMAND_NOT_ALLOWED");
        if (p.id !== "kmj-cloudos" || !p.writable)
          fail("CLOUDOS_QA_PROJECT_NOT_ALLOWED");
        const approvedFullGate = p.gates?.full;
        if (!approvedFullGate) fail("CLOUDOS_QA_GATE_NOT_CONFIGURED");
        const lane = worktreeLanes().prepareCurrentHead(
          p.id,
          p.files.root,
          "cloudos_qa",
          a.expectedHead,
        );
        const validate = () => {
          const row = worktreeLanes()
            .entries(p.id, p.files.root)
            .find((item) => item.laneId === lane.laneId);
          if (!row || row.head !== lane.head) fail("WORKTREE_HEAD_MISMATCH");
          if (row.dirty) fail("WORKTREE_HAS_UNSAVED_WORK");
          for (const name of [
            "KMJ_CloudOS_Phase1_COMPLETE_Release_Gates_v1.2.yaml",
            "KMJ_CloudOS_Phase2_COMPLETE_Release_Gates_v2.0.yaml",
          ]) {
            const file = path.join(row.path, name);
            let stat;
            try {
              stat = fs.lstatSync(file);
            } catch {
              fail("CLOUDOS_QA_MANIFEST_MISSING");
            }
            if (!stat.isFile() || stat.isSymbolicLink())
              fail("CLOUDOS_QA_MANIFEST_UNSAFE");
          }
          const testDir = path.join(row.path, "tests");
          let stat;
          try {
            stat = fs.lstatSync(testDir);
          } catch {
            fail("CLOUDOS_QA_TESTS_MISSING");
          }
          if (!stat.isDirectory() || stat.isSymbolicLink())
            fail("CLOUDOS_QA_TESTS_UNSAFE");
          return row.path;
        };
        return runner.run({
          ...approvedFullGate,
          project: p.id,
          gate: `command:cloudos_release_qa:full:build@${lane.laneId}#${lane.head}`,
          key: a.requestKey,
          cwd: validate(),
          beforeStart: validate,
        });
      }
      // Dependency setup is a separate opt-in action, not implicit CI logic.
      // The immutable HEAD is derived from the authorized checkout or an
      // existing private SHA-pinned detached lane selected with its exact SHA.
      if (a.command === "main_platform_ui_deps") {
        if (
          a.variant !== "ci" ||
          (a.laneId === undefined) !== (a.expectedHead === undefined)
        )
          fail("COMMAND_NOT_ALLOWED");
        if (p.id !== "kmj-main-platform" || !p.writable)
          fail("READ_ONLY_PROJECT");
        // Explicit selection reuses only a registered project-private lane.
        // No caller path, ref checkout, or shared worktree is accepted.
        const lane =
          a.laneId === undefined
            ? worktreeLanes().prepareCurrentHead(
                p.id,
                p.files.root,
                "mainplatform_ci",
              )
            : { laneId: a.laneId, head: a.expectedHead };
        const validate = () => {
          const row = worktreeLanes()
            .entries(p.id, p.files.root)
            .find((item) => item.laneId === lane.laneId);
          if (!row || row.head !== lane.head) fail("WORKTREE_HEAD_MISMATCH");
          if (row.dirty) fail("WORKTREE_HAS_UNSAVED_WORK");
          const appRoot = path.join(row.path, "apps", "platform");
          const manifest = path.join(appRoot, "package.json");
          const lockfile = path.join(appRoot, "package-lock.json");
          for (const name of [manifest, lockfile]) {
            let stat;
            try {
              stat = fs.lstatSync(name);
            } catch {
              fail("WORKTREE_DEPS_LOCK_MISSING");
            }
            if (
              !stat.isFile() ||
              stat.isSymbolicLink() ||
              stat.size < (name === manifest ? 32 : 128) ||
              stat.size > 2 * 1024 * 1024
            )
              fail("WORKTREE_DEPS_LOCK_UNSAFE");
          }
          let pkg;
          let locked;
          try {
            pkg = JSON.parse(fs.readFileSync(manifest, "utf8"));
            locked = JSON.parse(fs.readFileSync(lockfile, "utf8"));
          } catch {
            fail("WORKTREE_DEPS_LOCK_INVALID");
          }
          if (
            pkg.name !== "@kmjtechno/main-platform" ||
            pkg.devDependencies?.["vite-plus"] !== "0.3.0" ||
            locked.lockfileVersion !== 3 ||
            locked.packages?.[""]?.name !== pkg.name ||
            locked.packages?.[""]?.devDependencies?.["vite-plus"] !== "0.3.0" ||
            locked.packages?.["node_modules/vite-plus"]?.version !== "0.3.0"
          )
            fail("WORKTREE_DEPS_LOCK_MISMATCH");
          return row.path;
        };
        const cwd = validate();
        // The agent runner deliberately strips inherited HOME and secrets.
        // npm otherwise falls back to the service user's read-only home
        // (/var/lib/kmjcode/.npm under the hardened systemd sandbox).
        // Put its cache in the already authorized agent-private state root,
        // not the shared checkout or an arbitrary caller-supplied directory.
        const npmCache = path.join(
          laneStateDir,
          "npm-cache",
          createHash("sha256")
            .update(p.id + ":" + lane.head)
            .digest("hex"),
        );
        return runner.run({
          project: p.id,
          gate: `command:main_platform_ui_deps:ci:build@${lane.laneId}#${lane.head}`,
          key: a.requestKey,
          cwd,
          beforeStart: validate,
          command: process.platform === "win32" ? "npm.cmd" : "npm",
          args: [
            "--prefix",
            "apps/platform",
            "--cache",
            npmCache,
            "ci",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "--prefer-offline",
          ],
          timeoutMs: 180000,
        });
      }
      // Separate explicit opt-in PHP setup for the SAME SHA-pinned, isolated
      // Main Platform CI lane used by the npm profile. Never use the shared
      // checkout or accept caller-selected paths, new refs or env vars.
      if (a.command === "main_platform_php_deps") {
        if (
          !["ci", "routes", "test"].includes(a.variant) ||
          (a.laneId === undefined) !== (a.expectedHead === undefined)
        )
          fail("COMMAND_NOT_ALLOWED");
        if (p.id !== "kmj-main-platform" || !p.writable)
          fail("READ_ONLY_PROJECT");
        // Explicit selection reuses only a registered project-private lane.
        // No caller path, ref checkout, or shared worktree is accepted.
        const lane =
          a.laneId === undefined
            ? worktreeLanes().prepareCurrentHead(
                p.id,
                p.files.root,
                "mainplatform_ci",
              )
            : { laneId: a.laneId, head: a.expectedHead };
        const validate = () => {
          const row = worktreeLanes()
            .entries(p.id, p.files.root)
            .find((item) => item.laneId === lane.laneId);
          if (!row || row.head !== lane.head) fail("WORKTREE_HEAD_MISMATCH");
          if (row.dirty) fail("WORKTREE_HAS_UNSAVED_WORK");
          const appRoot = path.join(row.path, "apps", "platform");
          const appStat = fs.lstatSync(appRoot);
          if (!appStat.isDirectory() || appStat.isSymbolicLink())
            fail("WORKTREE_APP_ROOT_UNSAFE");
          const manifest = path.join(appRoot, "composer.json");
          const lockfile = path.join(appRoot, "composer.lock");
          for (const name of [manifest, lockfile]) {
            let stat;
            try {
              stat = fs.lstatSync(name);
            } catch {
              fail("WORKTREE_COMPOSER_LOCK_MISSING");
            }
            if (
              !stat.isFile() ||
              stat.isSymbolicLink() ||
              stat.size < (name === manifest ? 128 : 512) ||
              stat.size > 5 * 1024 * 1024
            )
              fail("WORKTREE_COMPOSER_LOCK_UNSAFE");
          }
          let manifestData;
          let lock;
          try {
            manifestData = JSON.parse(fs.readFileSync(manifest, "utf8"));
            lock = JSON.parse(fs.readFileSync(lockfile, "utf8"));
          } catch {
            fail("WORKTREE_COMPOSER_LOCK_INVALID");
          }
          if (
            manifestData.name !== "kmjtechno/kmj-main-platform" ||
            manifestData.require?.["laravel/wayfinder"] === undefined ||
            !/^[a-f0-9]{32}$/.test(lock["content-hash"] ?? "") ||
            !Array.isArray(lock.packages) ||
            !lock.packages.some((pkg) => pkg.name === "laravel/framework") ||
            !lock.packages.some((pkg) => pkg.name === "laravel/wayfinder")
          )
            fail("WORKTREE_COMPOSER_LOCK_MISMATCH");
          if (a.variant === "routes" || a.variant === "test") {
            const autoload = path.join(appRoot, "vendor", "autoload.php");
            let stat;
            try {
              stat = fs.lstatSync(autoload);
            } catch {
              fail("WORKTREE_PHP_VENDOR_NOT_INSTALLED");
            }
            if (!stat.isFile() || stat.isSymbolicLink())
              fail("WORKTREE_PHP_VENDOR_UNSAFE");
          }
          return row.path;
        };
        const cwd = validate();
        return runner.run({
          project: p.id,
          gate: `command:main_platform_php_deps:${a.variant}:build@${lane.laneId}#${lane.head}`,
          key: a.requestKey,
          cwd,
          beforeStart: validate,
          command:
            a.variant === "ci"
              ? process.platform === "win32"
                ? "composer.bat"
                : "composer"
              : "php",
          args:
            a.variant === "ci"
              ? [
                  "--no-cache",
                  "--working-dir",
                  "apps/platform",
                  "install",
                  "--no-interaction",
                  "--no-progress",
                  "--prefer-dist",
                  "--no-plugins",
                  "--no-scripts",
                  "--no-ansi",
                ]
              : a.variant === "test"
                ? [
                    "apps/platform/vendor/phpunit/phpunit/phpunit",
                    "--configuration",
                    "apps/platform/phpunit.xml",
                    "--colors=never",
                  ]
                : [
                    "apps/platform/artisan",
                    "wayfinder:generate",
                    "--with-form",
                    "--no-ansi",
                  ],
          timeoutMs:
            a.variant === "ci"
              ? 300000
              : a.variant === "test"
                ? 900000
                : 120000,
        });
      }
      // Use an already captured client command schema for the same fixed-origin
      // browser job; no arbitrary scripts, paths, URL or terminal execution.
      if (a.command === "browser_public_qa") {
        if (
          !["start", "semantic"].includes(a.variant) ||
          a.laneId !== undefined ||
          a.expectedHead !== undefined
        )
          fail("COMMAND_NOT_ALLOWED");
        if (p.id !== "kmj-main-platform" || !p.writable)
          fail("BROWSER_QA_PROJECT_NOT_ALLOWED");
        if (!laneStateDir) fail("BROWSER_QA_STATE_UNAVAILABLE");
        const script = fileURLToPath(
          new URL("../scripts/browser-public-qa.mjs", import.meta.url),
        );
        if (!fs.existsSync(script)) fail("BROWSER_QA_RUNTIME_NOT_DEPLOYED");
        const receiptKey = createHash("sha256")
          .update(p.id + ":" + a.requestKey)
          .digest("hex");
        if (a.variant === "semantic") {
          return runner.run({
            project: p.id,
            gate: "browser-semantic:kmj-public",
            key: a.requestKey,
            cwd: p.files.root,
            command: process.execPath,
            args: [
              script,
              "kmj_public",
              path.join(laneStateDir, "browser-semantic", receiptKey),
              "semantic",
            ],
            timeoutMs: 120000,
          });
        }
        return runner.run({
          project: p.id,
          gate: "browser-qa:kmj-public",
          key: a.requestKey,
          cwd: p.files.root,
          command: process.execPath,
          args: [
            script,
            "kmj_public",
            path.join(laneStateDir, "browser-qa", receiptKey),
          ],
          timeoutMs: 120000,
        });
      }
      const profile = (p.commands ?? {})[a.command];
      const variant = profile?.variants?.[a.variant];
      const codebridgeDevProfile = [
        "codebridge_dev_deps",
        "codebridge_dev_verify",
      ].includes(a.command);
      if (
        codebridgeDevProfile &&
        (config.id !== "kmj-codebridge-elite" || p.id !== "kmj-codebridge")
      )
        fail("CODEBRIDGE_DEV_PROFILE_NOT_ALLOWLISTED");
      if (!profile || !variant) fail("COMMAND_NOT_ALLOWED");
      // Legacy Studio profiles have fixed shared checkout/build paths in argv.
      // Changing cwd alone cannot isolate them. Never issue a false lane receipt.
      if (
        p.id === "kmj-calibration-studio" &&
        (a.laneId !== undefined || a.expectedHead !== undefined) &&
        [
          "studio_configure",
          "studio_build",
          "studio_test",
          "studio_run",
          "studio_hardware",
          "studio_git_read",
          "studio_desktop_ui",
          "studio_desktop_capture",
        ].includes(a.command)
      )
        fail("STUDIO_SHARED_PROFILE_LANE_DENIED");
      // Retired integration: stale explicitly configured profiles must not run.
      if (a.command === "vioso_rig_preflight") fail("COMMAND_NOT_ALLOWED");
      if (
        a.command === "calibration_studio_qt_qa" &&
        p.id !== "kmj-calibration-studio"
      )
        fail("CALIBRATION_STUDIO_QA_PROJECT_NOT_ALLOWED");
      if (profile.category !== "inspect" && !p.writable)
        fail("READ_ONLY_PROJECT");
      // Opt-in fixed CI profiles can derive an isolated QA lane from the
      // authorized checkout's exact HEAD. Calibration auto-preparation is
      // restricted to the enrolled Calibration Pro project, never Studio or
      // an unrelated CMake source tree. The caller supplies no ref or path.
      const isPinnedPowerShell = variant.powershellScript !== undefined;
      const autoLanePrefix =
        a.command === "main_platform_ui_ci"
          ? "mainplatform_ci"
          : a.command === "calibration_v4_qa" && p.id === "kmj-calibration-pro"
            ? "calibration_v4_qa"
            : a.command === "calibration_studio_qt_qa" &&
                p.id === "kmj-calibration-studio"
              ? "calibration_studio_qa"
              : isPinnedPowerShell
                ? "windows_ps_" + a.command.slice(0, 15)
                : null;
      const autoLane =
        autoLanePrefix !== null &&
        a.laneId === undefined &&
        a.expectedHead === undefined
          ? worktreeLanes().prepareCurrentHead(
              p.id,
              p.files.root,
              autoLanePrefix,
            )
          : null;
      const selectedLaneId = autoLane?.laneId ?? a.laneId;
      const selectedHead = autoLane?.head ?? a.expectedHead;
      const pinned =
        commandRequiresIsolatedLane(a.command) ||
        profile.requireIsolatedLane === true ||
        isPinnedPowerShell ||
        selectedHead !== undefined;
      if (pinned && !selectedLaneId) fail("WORKTREE_LANE_REQUIRED");
      if (pinned && !selectedHead) fail("WORKTREE_EXPECTED_HEAD_REQUIRED");
      const verify = () => {
        const lane = worktreeLanes()
          .entries(p.id, p.files.root)
          .find((row) => row.laneId === selectedLaneId);
        if (!lane) fail("WORKTREE_NOT_FOUND");
        if (lane.head !== selectedHead) fail("WORKTREE_HEAD_MISMATCH");
        if (lane.dirty) fail("WORKTREE_HAS_UNSAVED_WORK");
        return lane.path;
      };
      const cwd = pinned ? verify() : laneCwd(selectedLaneId);
      // The rootless job environment does not inherit HOME. Use the fixed
      // private agent-state cache, rather than a read-only service home or
      // a caller-selected path. The exact lane SHA is already verified.
      let commandArgs = variant.args;
      if (codebridgeDevProfile) {
        if (!laneStateDir || profile.command !== "npm")
          fail("CODEBRIDGE_DEV_PROFILE_CONFIG_INVALID");
        const npmCache = path.join(
          laneStateDir,
          "npm-cache",
          createHash("sha256")
            .update(p.id + ":" + selectedHead)
            .digest("hex"),
        );
        commandArgs = ["--cache", npmCache, ...variant.args];
      }
      const approvedPowerShell = isPinnedPowerShell
        ? approvedPowerShellInvocation({ cwd, profile, variant })
        : null;
      const beforeStart = () => {
        const verifiedCwd = pinned ? verify() : cwd;
        if (isPinnedPowerShell) {
          // SHA, path and reparse checks are repeated AFTER the queue wait.
          const current = approvedPowerShellInvocation({
            cwd: verifiedCwd,
            profile,
            variant,
          });
          if (
            current.command !== approvedPowerShell.command ||
            JSON.stringify(current.args) !==
              JSON.stringify(approvedPowerShell.args)
          )
            fail("POWERSHELL_SCRIPT_CHANGED_BEFORE_START");
        }
      };
      let gate =
        laneLabel(
          `command:${a.command}:${a.variant}:${profile.category}`,
          selectedLaneId,
        ) + (pinned ? `#${selectedHead}` : "");
      // Keep SHA/lane receipts readable by existing archive readers on rollback.
      if (pinned && gate.length > 128)
        gate = `command@${selectedLaneId}#${selectedHead}`;
      return runner.run({
        project: p.id,
        gate,
        key: a.requestKey,
        cwd,
        ...(pinned || isPinnedPowerShell ? { beforeStart } : {}),
        command: approvedPowerShell?.command ?? profile.command,
        args: approvedPowerShell?.args ?? commandArgs,
        timeoutMs: variant.timeoutMs,
        ...(variant.artifacts ? { artifacts: variant.artifacts } : {}),
      });
    }
    if (name === "browser_agentic_observe") {
      if (p.id !== "kmj-main-platform" || !p.writable)
        fail("BROWSER_AGENTIC_PROJECT_NOT_ALLOWED");
      if (
        config.browserAgentic?.enabled !== true ||
        !config.browserAgentic.entrySha256
      )
        fail("BROWSER_AGENTIC_OWNER_OPT_IN_REQUIRED");
      const script = fileURLToPath(
        new URL("../scripts/browser-browsentic-observe.mjs", import.meta.url),
      );
      if (!fs.existsSync(script)) fail("BROWSER_AGENTIC_RUNTIME_NOT_DEPLOYED");
      return runner.run({
        project: p.id,
        gate: "browser-agentic:read-only",
        key: a.requestKey,
        cwd: p.files.root,
        command: process.execPath,
        args: [script, "kmj_owner_browser", config.browserAgentic.entrySha256],
        timeoutMs: 45000,
      });
    }
    if (name === "browser_runtime_status")
      return {
        ...browserRuntimeStatus(),
        agentic: browserAgenticReadiness(config.browserAgentic),
      };
    if (name === "browser_fast_probe") {
      if (p.id !== "kmj-main-platform" || !p.writable)
        fail("BROWSER_QA_PROJECT_NOT_ALLOWED");
      if (!laneStateDir) fail("BROWSER_QA_STATE_UNAVAILABLE");
      const script = fileURLToPath(
        new URL("../scripts/browser-moli-fast.mjs", import.meta.url),
      );
      if (!fs.existsSync(script)) fail("BROWSER_FAST_RUNTIME_NOT_DEPLOYED");
      const receiptKey = createHash("sha256")
        .update(p.id + ":" + a.requestKey)
        .digest("hex");
      return runner.run({
        project: p.id,
        gate: "browser-fast:kmj-public",
        key: a.requestKey,
        cwd: p.files.root,
        command: process.execPath,
        args: [
          script,
          "kmj_public",
          path.join(laneStateDir, "browser-fast", receiptKey),
        ],
        timeoutMs: 180000,
      });
    }
    if (name === "browser_qa_start") {
      if (p.id !== "kmj-main-platform" || !p.writable)
        fail("BROWSER_QA_PROJECT_NOT_ALLOWED");
      if (!laneStateDir) fail("BROWSER_QA_STATE_UNAVAILABLE");
      // This executable is a first-party release file, not caller-provided
      // project code or arbitrary shell. The source is independent of repo
      // modifications; its destination is outside the project checkout.
      const script = fileURLToPath(
        new URL("../scripts/browser-public-qa.mjs", import.meta.url),
      );
      if (!fs.existsSync(script)) fail("BROWSER_QA_RUNTIME_NOT_DEPLOYED");
      const receiptKey = createHash("sha256")
        .update(p.id + ":" + a.requestKey)
        .digest("hex");
      return runner.run({
        project: p.id,
        gate: "browser-qa:kmj-public",
        key: a.requestKey,
        cwd: p.files.root,
        command: process.execPath,
        args: [
          script,
          "kmj_public",
          path.join(laneStateDir, "browser-qa", receiptKey),
        ],
        timeoutMs: 120000,
      });
    }
    if (name === "browser_fast_probe_receipt") {
      if (p.id !== "kmj-main-platform") fail("BROWSER_QA_PROJECT_NOT_ALLOWED");
      const job = runner.get(a.job, p.id);
      if (!job || job.gate !== "browser-fast:kmj-public")
        fail("BROWSER_FAST_JOB_NOT_FOUND");
      if (!["succeeded", "failed"].includes(job.state))
        return { job: a.job, state: job.state, ready: false };
      const internal = runner.jobs.get(a.job) ?? runner.archive.get(a.job);
      if (!laneStateDir || !internal || typeof internal.key !== "string")
        fail("BROWSER_FAST_STATE_UNAVAILABLE");
      const receiptKey = createHash("sha256")
        .update(p.id + ":" + internal.key)
        .digest("hex");
      const directory = path.join(laneStateDir, "browser-fast", receiptKey);
      let proof;
      try {
        proof = verifiedFastReceipt(directory);
      } catch {
        fail("BROWSER_FAST_RECEIPT_INVALID");
      }
      return { job: a.job, state: job.state, ...proof };
    }
    if (name === "browser_qa_receipt") {
      if (p.id !== "kmj-main-platform") fail("BROWSER_QA_PROJECT_NOT_ALLOWED");
      const job = runner.get(a.job, p.id);
      if (
        !job ||
        !["browser-qa:kmj-public", "browser-semantic:kmj-public"].includes(
          job.gate,
        )
      )
        fail("BROWSER_QA_JOB_NOT_FOUND");
      if (!["succeeded", "failed"].includes(job.state))
        return { job: a.job, state: job.state, ready: false };
      const internalJob = runner.jobs.get(a.job) ?? runner.archive.get(a.job);
      if (!laneStateDir || !internalJob || typeof internalJob.key !== "string")
        fail("BROWSER_QA_STATE_UNAVAILABLE");
      const receiptKey = createHash("sha256")
        .update(p.id + ":" + internalJob.key)
        .digest("hex");
      const semantic = job.gate === "browser-semantic:kmj-public";
      const reportPath = path.join(
        laneStateDir,
        semantic ? "browser-semantic" : "browser-qa",
        receiptKey,
        "receipt.json",
      );
      let data;
      try {
        const stat = fs.lstatSync(reportPath);
        if (
          !stat.isFile() ||
          stat.isSymbolicLink() ||
          stat.nlink !== 1 ||
          stat.size > 32768
        )
          fail("BROWSER_QA_RECEIPT_INVALID");
        data = JSON.parse(fs.readFileSync(reportPath, "utf8"));
      } catch {
        fail("BROWSER_QA_RECEIPT_NOT_AVAILABLE");
      }
      if (semantic) {
        try {
          const proof = compactSemanticReceipt(data);
          if (
            (job.state === "succeeded") !==
            (proof.verdict === "SEMANTIC_HEALTH_PASS")
          )
            fail("BROWSER_QA_RECEIPT_INVALID");
          if (a.baselineJob === undefined)
            return { job: a.job, state: job.state, ...proof };
        } catch {
          fail("BROWSER_QA_RECEIPT_INVALID");
        }
        if (a.baselineJob === a.job) fail("BROWSER_SEMANTIC_BASELINE_INVALID");
        const baseline = runner.get(a.baselineJob, p.id);
        const internal =
          runner.jobs.get(a.baselineJob) ?? runner.archive.get(a.baselineJob);
        if (
          baseline?.gate !== "browser-semantic:kmj-public" ||
          baseline.state !== "succeeded" ||
          typeof internal?.key !== "string"
        )
          fail("BROWSER_SEMANTIC_BASELINE_INVALID");
        const baselineKey = createHash("sha256")
          .update(p.id + ":" + internal.key)
          .digest("hex");
        const baselinePath = path.join(
          laneStateDir,
          "browser-semantic",
          baselineKey,
          "receipt.json",
        );
        try {
          const stat = fs.lstatSync(baselinePath);
          if (
            !stat.isFile() ||
            stat.isSymbolicLink() ||
            stat.nlink !== 1 ||
            stat.size > 32768
          )
            fail("BROWSER_SEMANTIC_BASELINE_INVALID");
          const prior = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
          return {
            job: a.job,
            state: job.state,
            baselineJob: a.baselineJob,
            ...compareSemanticReceipts(prior, data),
          };
        } catch {
          fail("BROWSER_SEMANTIC_BASELINE_INVALID");
        }
      }
      if (a.baselineJob !== undefined) {
        if (a.baselineJob === a.job || job.state !== "succeeded")
          fail("BROWSER_VISUAL_BASELINE_INVALID");
        const baseline = runner.get(a.baselineJob, p.id);
        const baselineInternal =
          runner.jobs.get(a.baselineJob) ?? runner.archive.get(a.baselineJob);
        if (
          baseline?.gate !== "browser-qa:kmj-public" ||
          baseline.state !== "succeeded" ||
          typeof baselineInternal?.key !== "string"
        )
          fail("BROWSER_VISUAL_BASELINE_INVALID");
        const key = createHash("sha256")
          .update(p.id + ":" + baselineInternal.key)
          .digest("hex");
        const baselineDirectory = path.join(laneStateDir, "browser-qa", key);
        const priorPath = path.join(baselineDirectory, "receipt.json");
        let prior;
        try {
          const stat = fs.lstatSync(priorPath);
          if (
            !stat.isFile() ||
            stat.isSymbolicLink() ||
            stat.nlink !== 1 ||
            stat.size < 2 ||
            stat.size > 32768
          )
            fail("BROWSER_VISUAL_BASELINE_INVALID");
          prior = JSON.parse(fs.readFileSync(priorPath, "utf8"));
          return {
            job: a.job,
            state: job.state,
            baselineJob: a.baselineJob,
            ...compareVisualReceipts(
              prior,
              data,
              baselineDirectory,
              path.dirname(reportPath),
            ),
          };
        } catch {
          fail("BROWSER_VISUAL_BASELINE_INVALID");
        }
      }
      if (
        data.schema !== "kmj-browser-v1" ||
        data.target !== "kmj_public" ||
        !Array.isArray(data.samples) ||
        data.samples.length > 9
      )
        fail("BROWSER_QA_RECEIPT_INVALID");
      const names = new Set();
      for (const sample of data.samples) {
        if (
          !/^(desktop|tablet|mobile)-(home|products|login)\.png$/.test(
            sample.screenshot ?? "",
          ) ||
          names.has(sample.screenshot) ||
          !/^[a-f0-9]{64}$/.test(sample.sha256 ?? "") ||
          !Number.isInteger(sample.bytes) ||
          sample.bytes < 64 ||
          sample.bytes > 8 * 1024 * 1024
        )
          fail("BROWSER_QA_RECEIPT_INVALID");
        names.add(sample.screenshot);
        const filePath = path.join(path.dirname(reportPath), sample.screenshot);
        let actual;
        try {
          const stat = fs.lstatSync(filePath);
          if (
            !stat.isFile() ||
            stat.isSymbolicLink() ||
            stat.size !== sample.bytes
          )
            fail("BROWSER_QA_RECEIPT_INVALID");
          actual = createHash("sha256")
            .update(fs.readFileSync(filePath))
            .digest("hex");
        } catch {
          fail("BROWSER_QA_RECEIPT_INVALID");
        }
        if (actual !== sample.sha256) fail("BROWSER_QA_RECEIPT_INVALID");
      }
      if (data.verdict === "PASS" && names.size !== 9)
        fail("BROWSER_QA_RECEIPT_INCOMPLETE");
      return {
        job: a.job,
        state: job.state,
        verdict: data.verdict === "PASS" ? "PASS" : "FAIL",
        reason: /^[A-Z_]{4,80}$/.test(data.reason ?? "") ? data.reason : null,
        sampledAt: data.checkedAt,
        samples: data.samples.map((sample) => ({
          viewport: sample.viewport,
          path: sample.path,
          httpStatus: sample.httpStatus,
          brokenImages: sample.brokenImages,
          pendingImages:
            Number.isInteger(sample.pendingImages) &&
            sample.pendingImages >= 0 &&
            sample.pendingImages <= 9999
              ? sample.pendingImages
              : null,
          failedImages:
            Number.isInteger(sample.failedImages) &&
            sample.failedImages >= 0 &&
            sample.failedImages <= 9999
              ? sample.failedImages
              : null,
          overflowPx: sample.overflowPx,
          exceptions: sample.exceptions,
          failures: sample.failures,
          screenshotSha256: sample.sha256,
          screenshotBytes: sample.bytes,
        })),
      };
    }
    if (name === "run_quality_gate") {
      const gate = p.gates[a.gate];
      if (!gate) fail("GATE_NOT_ALLOWED");
      if (!p.writable) fail("READ_ONLY_PROJECT");
      // Capture the approved detached worktree identity before queueing.
      // Revalidate immediately before execution, since another chat may
      // modify the lane while the single permitted job slot is occupied.
      const selected =
        a.laneId === undefined
          ? null
          : worktreeLanes()
              .entries(p.id, p.files.root)
              .find((row) => row.laneId === a.laneId);
      if (a.laneId !== undefined && !selected) fail("WORKTREE_NOT_FOUND");
      const verifyLane = () => {
        const row = worktreeLanes()
          .entries(p.id, p.files.root)
          .find((item) => item.laneId === a.laneId);
        if (!row || row.head !== selected.head || row.path !== selected.path)
          fail("WORKTREE_HEAD_MISMATCH");
        if (row.dirty) fail("WORKTREE_HAS_UNSAVED_WORK");
        return row.path;
      };
      const cwd = selected ? verifyLane() : p.files.root;
      return runner.run({
        project: p.id,
        gate: laneLabel(a.gate, a.laneId),
        key: a.requestKey,
        cwd,
        ...(selected ? { beforeStart: verifyLane } : {}),
        ...gate,
      });
    }
    if (name === "get_job_status") {
      let state = runner.peekState(a.job, p.id);
      // At most MAX_JOB_WAITERS calls wait at once; beyond that the call answers immediately
      // (never an error), so a burst of long waits cannot pile up timers or CPU on the agent.
      if (
        a.waitMs > 0 &&
        ["queued", "running"].includes(state) &&
        jobWaiters < MAX_JOB_WAITERS
      ) {
        jobWaiters += 1;
        try {
          const deadline = Date.now() + a.waitMs;
          while (["queued", "running"].includes(state)) {
            const remaining = deadline - Date.now();
            if (remaining <= 0) break;
            await new Promise((resolve) =>
              setTimeout(resolve, Math.min(250, remaining)),
            );
            state = runner.peekState(a.job, p.id);
          }
        } finally {
          jobWaiters -= 1;
        }
      }
      let job = runner.get(a.job, p.id);
      if (
        a.tailChars !== undefined &&
        typeof job.output === "string" &&
        job.output.length > a.tailChars
      ) {
        job = {
          ...job,
          output: job.output.slice(job.output.length - a.tailChars),
          outputChars: job.output.length,
          outputTailOnly: true,
        };
      }
      if (
        job.gate === "browser-fast:kmj-public" &&
        ["succeeded", "failed"].includes(job.state)
      ) {
        try {
          const receipt = await dispatchCore(
            "browser_fast_probe_receipt",
            { device: a.device, project: p.id, job: a.job },
            permissions,
          );
          job = { ...job, browserFastReceipt: receipt };
        } catch {
          job = {
            ...job,
            browserFastReceipt: {
              verified: false,
              error: "BROWSER_FAST_RECEIPT_INVALID",
            },
          };
        }
      }
      // Preserve browser QA receipt integrity even when an older connected
      // ChatGPT client only captured get_job_status (not browser_qa_receipt).
      // Reuse the exact same project-authorized, hash-verifying read handler.
      // A failed/absent receipt never becomes a false PASS and must not mask
      // the ordinary terminal job status or safe diagnostic output.
      if (
        ["browser-qa:kmj-public", "browser-semantic:kmj-public"].includes(
          job.gate,
        ) &&
        ["succeeded", "failed"].includes(job.state)
      ) {
        try {
          const receipt = await dispatchCore(
            "browser_qa_receipt",
            { device: a.device, project: p.id, job: a.job },
            permissions,
          );
          job = {
            ...job,
            browserQaReceipt: { verified: true, ...receipt },
          };
        } catch (error) {
          job = {
            ...job,
            browserQaReceipt: {
              verified: false,
              error: publicError(error).error,
            },
          };
        }
      }
      return job;
    }
    if (name === "cancel_job") return runner.cancel(a.job, p.id);
    fail("UNKNOWN_TOOL");
  };

  return async function dispatch(name, input, permissions) {
    const definition = definitions[name];
    if (
      !audit ||
      !definition ||
      definition.access === "read" ||
      name === "list_devices"
    )
      return dispatchCore(name, input, permissions);

    let a;
    try {
      a = strictSchemas.get(name).parse(input);
    } catch {
      return dispatchCore(name, input, permissions);
    }
    if (a.device !== config.id || !permissions.includes(definition.access))
      return dispatchCore(name, input, permissions);
    const p = projects.get(a.project);
    if (!p) return dispatchCore(name, input, permissions);

    const risk =
      name === "run_project_command" || name === "ide_run_project_task"
        ? ["cloudos_host_storage_audit", "cloudos_n2_guest_readiness"].includes(
            a.command,
          )
          ? "READ"
          : [
                "browser_public_qa",
                "main_platform_ui_deps",
                "main_platform_php_deps",
                "cloudos_release_qa",
              ].includes(a.command)
            ? "TEST"
            : commandRisk((p.commands ?? {})[a.command]?.category)
        : toolRisk(name, definition);
    const attempt = audit.append(p.id, {
      device: config.id,
      tool: name,
      access: definition.access,
      risk,
      phase: "attempt",
      outcome: "pending",
    });

    let result;
    try {
      result = await dispatchCore(name, input, permissions);
    } catch (error) {
      audit.append(p.id, {
        device: config.id,
        tool: name,
        access: definition.access,
        risk,
        phase: "result",
        outcome: "failed",
        correlationId: attempt.id,
        error: typeof error?.code === "string" ? error.code : "INTERNAL_ERROR",
      });
      throw error;
    }

    audit.append(p.id, {
      device: config.id,
      tool: name,
      access: definition.access,
      risk,
      phase: "result",
      outcome: "succeeded",
      correlationId: attempt.id,
    });
    return result;
  };
}
