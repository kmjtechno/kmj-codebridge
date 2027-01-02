#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export function buildSeaConfig({
  entry = "src/v5-cli.js",
  blobPath = "dist/sea-prep.blob",
} = {}) {
  return {
    main: entry,
    output: blobPath,
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: true,
  };
}

export function resolveBinaryName(
  platform = process.platform,
  arch = process.arch,
) {
  const ext = platform === "win32" ? ".exe" : "";
  return `codebridge-${platform}-${arch}${ext}`;
}

export function computeFileSha256(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

export function runSeaBuild({
  rootDir = process.cwd(),
  outDir = "dist",
  entry = "src/v5-cli.js",
  planOnly = false,
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const absOut = path.resolve(rootDir, outDir);
  const configPath = path.join(absOut, "sea-config.json");
  const blobPath = path.join(absOut, "sea-prep.blob");
  const binaryName = resolveBinaryName(platform, arch);
  const binaryPath = path.join(absOut, binaryName);
  const seaConfig = buildSeaConfig({
    entry: path.resolve(rootDir, entry),
    blobPath,
  });

  if (planOnly) {
    return {
      ok: true,
      mode: "plan",
      binaryName,
      binaryPath,
      configPath,
      seaConfig,
    };
  }

  fs.mkdirSync(absOut, { recursive: true });
  fs.writeFileSync(
    configPath,
    `${JSON.stringify(seaConfig, null, 2)}\n`,
    "utf8",
  );
  execFileSync(process.execPath, ["--experimental-sea-config", configPath], {
    stdio: "inherit",
  });
  fs.copyFileSync(process.execPath, binaryPath);

  const postjectArgs = [
    "postject",
    binaryPath,
    "NODE_SEA_BLOB",
    blobPath,
    "--sentinel-fuse",
    "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
  ];
  if (platform === "darwin") {
    postjectArgs.push("--macho-segment-name", "NODE_SEA");
  }
  const npxBin = platform === "win32" ? "npx.cmd" : "npx";
  execFileSync(npxBin, postjectArgs, { stdio: "inherit" });

  const sha256 = computeFileSha256(binaryPath);
  const manifestPath = path.join(absOut, `${binaryName}.sha256.json`);
  fs.writeFileSync(
    manifestPath,
    `${JSON.stringify({ binaryName, platform, arch, sha256 }, null, 2)}\n`,
    "utf8",
  );
  return {
    ok: true,
    mode: "built",
    binaryName,
    binaryPath,
    manifestPath,
    sha256,
  };
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const planOnly =
    process.argv.includes("--plan") || process.argv.includes("--dry-run");
  const result = runSeaBuild({ planOnly });
  console.log(JSON.stringify(result, null, 2));
}
