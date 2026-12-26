import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const SERVICE_NAME = "kmj-codebridge-cli";
const DEFAULT_ACCOUNT = "default";

function defaultFallbackPath(homeDir = os.homedir()) {
  return path.join(homeDir, ".config", "kmj-codebridge", "credentials.json");
}

function readFallbackStore(filePath) {
  if (!fs.existsSync(filePath)) return {};
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeFallbackStore(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tmpPath, filePath);
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // Best-effort permission lock on non-POSIX filesystems.
    }
  }
}

export function detectCredentialBackend(platform = process.platform) {
  if (platform === "darwin") return "macos-keychain";
  if (platform === "win32") return "windows-dpapi";
  if (platform === "linux") return "linux-secret-tool";
  return "private-file";
}

export function createCredentialStore(options = {}) {
  const platform = options.platform ?? process.platform;
  const service = options.service ?? SERVICE_NAME;
  const account = options.account ?? DEFAULT_ACCOUNT;
  const fallbackPath =
    options.fallbackPath ?? defaultFallbackPath(options.homeDir);
  const runCommand =
    options.runCommand ??
    ((cmd, args, opts = {}) =>
      execFileSync(cmd, args, {
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 8000,
        ...opts,
      }));
  const preferredBackend = options.forceFileFallback
    ? "private-file"
    : detectCredentialBackend(platform);

  function save(payload) {
    const serialized = JSON.stringify(payload);
    if (preferredBackend === "macos-keychain") {
      try {
        runCommand("security", [
          "add-generic-password",
          "-U",
          "-s",
          service,
          "-a",
          account,
          "-w",
          serialized,
        ]);
        return { ok: true, backend: "macos-keychain" };
      } catch {
        // Fall through to private 0600 file when keychain is locked/headless.
      }
    }

    if (preferredBackend === "windows-dpapi") {
      try {
        const b64 = Buffer.from(serialized, "utf8").toString("base64");
        const script = [
          "Add-Type -AssemblyName System.Security;",
          `$b=[Convert]::FromBase64String('${b64}');`,
          "$p=[Security.Cryptography.ProtectedData]::Protect(",
          "  $b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser",
          ");",
          "[Convert]::ToBase64String($p)",
        ].join(" ");
        const protectedB64 = String(
          runCommand("powershell.exe", [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            script,
          ]),
        ).trim();
        const store = readFallbackStore(fallbackPath);
        store[account] = { encoding: "dpapi-base64", blob: protectedB64 };
        writeFallbackStore(fallbackPath, store);
        return { ok: true, backend: "windows-dpapi" };
      } catch {
        // Fall through to private file if DPAPI PowerShell call fails.
      }
    }

    if (preferredBackend === "linux-secret-tool") {
      try {
        runCommand(
          "secret-tool",
          [
            "store",
            "--label=KMJ CodeBridge CLI",
            "service",
            service,
            "account",
            account,
          ],
          { input: serialized },
        );
        return { ok: true, backend: "linux-secret-tool" };
      } catch {
        // Fall through to private 0600 file on headless Linux servers.
      }
    }

    const store = readFallbackStore(fallbackPath);
    store[account] = { encoding: "json", payload };
    writeFallbackStore(fallbackPath, store);
    return { ok: true, backend: "private-file", path: fallbackPath };
  }

  function load() {
    if (preferredBackend === "macos-keychain") {
      try {
        const raw = String(
          runCommand("security", [
            "find-generic-password",
            "-s",
            service,
            "-a",
            account,
            "-w",
          ]),
        ).trim();
        if (raw) {
          return {
            found: true,
            backend: "macos-keychain",
            payload: JSON.parse(raw),
          };
        }
      } catch {
        // Check fallback store below.
      }
    }

    if (preferredBackend === "linux-secret-tool") {
      try {
        const raw = String(
          runCommand("secret-tool", [
            "lookup",
            "service",
            service,
            "account",
            account,
          ]),
        ).trim();
        if (raw) {
          return {
            found: true,
            backend: "linux-secret-tool",
            payload: JSON.parse(raw),
          };
        }
      } catch {
        // Check fallback store below.
      }
    }

    const store = readFallbackStore(fallbackPath);
    const entry = store[account];
    if (!entry) return { found: false, backend: preferredBackend };

    if (entry.encoding === "dpapi-base64" && typeof entry.blob === "string") {
      const script = [
        "Add-Type -AssemblyName System.Security;",
        `$p=[Convert]::FromBase64String('${entry.blob}');`,
        "$b=[Security.Cryptography.ProtectedData]::Unprotect(",
        "  $p,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser",
        ");",
        "[Text.Encoding]::UTF8.GetString($b)",
      ].join(" ");
      const raw = String(
        runCommand("powershell.exe", [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          script,
        ]),
      ).trim();
      return {
        found: true,
        backend: "windows-dpapi",
        payload: JSON.parse(raw),
      };
    }

    return {
      found: true,
      backend: "private-file",
      payload: entry.payload ?? null,
    };
  }

  function clear() {
    if (preferredBackend === "macos-keychain") {
      try {
        runCommand("security", [
          "delete-generic-password",
          "-s",
          service,
          "-a",
          account,
        ]);
      } catch {
        // Ignore if not present in keychain.
      }
    } else if (preferredBackend === "linux-secret-tool") {
      try {
        runCommand("secret-tool", [
          "clear",
          "service",
          service,
          "account",
          account,
        ]);
      } catch {
        // Ignore if not present in secret-tool.
      }
    }

    const store = readFallbackStore(fallbackPath);
    if (Object.prototype.hasOwnProperty.call(store, account)) {
      delete store[account];
      writeFallbackStore(fallbackPath, store);
    }
    return { ok: true, backend: preferredBackend };
  }

  return {
    backend: preferredBackend,
    fallbackPath,
    save,
    load,
    clear,
  };
}
