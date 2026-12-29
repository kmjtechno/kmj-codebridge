import fs from "node:fs";
import https from "node:https";
import { lookup as dnsLookup } from "node:dns/promises";
import { execFileSync } from "node:child_process";
import {
  createHash,
  createPublicKey,
  randomUUID,
  verify as verifySignature,
} from "node:crypto";
import path from "node:path";
import zlib from "node:zlib";
import { z } from "zod";
import { CodeBridgeError, fail } from "./errors.js";

const MAX_EXTRACTED_TAR_BYTES = 128 * 1024 * 1024;

function isUnsafeLiteralHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host === "::" ||
    host === "::1" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local")
  )
    return true;
  if (host.includes(":")) return true;

  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((octet) => octet > 255)) return true;
  const [a, b] = octets;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

const httpsArchive = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !isUnsafeLiteralHost(url.hostname) &&
      url.pathname.endsWith(".tar.gz") &&
      !/["\\\s]/.test(value)
    );
  }, "Requires a public HTTPS tar.gz URL");

export const releaseManifestSchema = z
  .object({
    schema: z.literal(1),
    product: z.literal("KMJ CodeBridge"),
    channel: z.enum(["stable", "beta"]),
    sequence: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    version: z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/),
    revision: z.string().regex(/^[a-f0-9]{40}$/),
    archive: httpsArchive,
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    bytes: z.number().int().min(1).max(536870912),
    nodeMajor: z.literal(24),
    publishedAt: z.string().datetime({ offset: true }),
    keyId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
  })
  .strict();

function manifestBytes(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input, "utf8");
  if (bytes.length < 2 || bytes.length > 65536) fail("UPDATE_MANIFEST_INVALID");
  return bytes;
}

function signatureBytes(input) {
  if (typeof input !== "string" || !/^[A-Za-z0-9_-]{64,256}$/.test(input))
    fail("UPDATE_SIGNATURE_INVALID");
  try {
    const bytes = Buffer.from(input, "base64url");
    if (bytes.length !== 64) fail("UPDATE_SIGNATURE_INVALID");
    return bytes;
  } catch {
    fail("UPDATE_SIGNATURE_INVALID");
  }
}

export function verifyReleaseManifest(
  rawManifest,
  rawSignature,
  trustedKeys,
  { minimumSequence = -1 } = {},
) {
  const bytes = manifestBytes(rawManifest);
  let manifest;
  try {
    manifest = releaseManifestSchema.parse(JSON.parse(bytes.toString("utf8")));
  } catch {
    fail("UPDATE_MANIFEST_INVALID");
  }

  if (
    !Number.isSafeInteger(minimumSequence) ||
    minimumSequence < -1 ||
    manifest.sequence <= minimumSequence
  )
    fail("UPDATE_ROLLBACK_REJECTED");

  const encodedKey = trustedKeys?.[manifest.keyId];
  if (typeof encodedKey !== "string" || encodedKey.length < 32)
    fail("UPDATE_KEY_UNKNOWN");

  let key;
  try {
    key = createPublicKey(encodedKey);
  } catch {
    fail("UPDATE_KEY_INVALID");
  }
  if (key.asymmetricKeyType !== "ed25519") fail("UPDATE_KEY_INVALID");

  const signature = signatureBytes(rawSignature);
  if (!verifySignature(null, bytes, key, signature))
    fail("UPDATE_SIGNATURE_INVALID");

  return manifest;
}

export function verifyReleaseArchive(archive, manifest) {
  if (!Buffer.isBuffer(archive)) fail("UPDATE_ARCHIVE_INVALID");
  if (archive.length !== manifest.bytes) fail("UPDATE_ARCHIVE_SIZE_MISMATCH");
  const sha256 = createHash("sha256").update(archive).digest("hex");
  if (sha256 !== manifest.sha256) fail("UPDATE_ARCHIVE_HASH_MISMATCH");
  return { bytes: archive.length, sha256 };
}

export function releaseDirectoryName(manifest) {
  releaseManifestSchema.parse(manifest);
  return `${manifest.version}-${manifest.revision.slice(0, 12)}`;
}

export function safeReleasePath(releasesDir, manifest) {
  if (typeof releasesDir !== "string" || !path.isAbsolute(releasesDir))
    fail("UPDATE_RELEASE_ROOT_INVALID");
  const root = path.resolve(releasesDir);
  const target = path.resolve(root, releaseDirectoryName(manifest));
  if (path.dirname(target) !== root) fail("UPDATE_RELEASE_PATH_INVALID");
  return target;
}

export function validateArchiveEntries(entries) {
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > 10000)
    fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
  for (const entry of entries) {
    if (typeof entry !== "string" || entry.length < 1 || entry.length > 4096)
      fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
    if (entry.includes("\0") || entry.includes("\\"))
      fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
    const normalized = path.posix.normalize(entry);
    // Reject *non-canonical* tar names before stripping the release root.
    // A name like "release/../outside" normalizes inside the archive, yet
    // tar extraction may interpret the original ".." component differently.
    // Directory names ending in "/" remain canonical and are permitted.
    if (
      entry.startsWith("/") ||
      normalized !== entry ||
      normalized === "." ||
      normalized === ".." ||
      normalized.startsWith("../")
    )
      fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
  }
  return true;
}

export function isPublicReleaseAddress(address) {
  if (typeof address !== "string") return false;
  const match = address.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((octet) => octet > 255)) return false;
  const [a, b, c] = octets;
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

export async function resolvePublicReleaseAddress(
  hostname,
  lookup = dnsLookup,
) {
  let answers;
  try {
    answers = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    fail("UPDATE_DOWNLOAD_DNS_FAILED");
  }
  if (!Array.isArray(answers) || answers.length < 1)
    fail("UPDATE_DOWNLOAD_DNS_FAILED");
  const ipv4 = answers.filter((answer) => Number(answer?.family) === 4);
  if (
    ipv4.length < 1 ||
    ipv4.some((answer) => !isPublicReleaseAddress(answer.address))
  )
    fail("UPDATE_DOWNLOAD_ADDRESS_REJECTED");
  return { address: ipv4[0].address, family: 4 };
}

function openPinnedHttpsResponse(
  url,
  {
    address,
    family,
    timeoutMs = 15000,
    accept = "application/gzip, application/octet-stream",
  } = {},
) {
  return new Promise((resolve, reject) => {
    const request = https.get(
      url,
      {
        headers: {
          accept,
          "accept-encoding": "identity",
          "user-agent": "KMJ-CodeBridge-Updater/1",
        },
        lookup: (_hostname, options, callback) => {
          if (options.all) callback(null, [{ address, family }]);
          else callback(null, address, family);
        },
      },
      resolve,
    );
    request.setTimeout(Math.max(1000, Math.min(timeoutMs, 60000)), () => {
      request.destroy(new Error("timeout"));
    });
    request.once("error", () =>
      reject(new CodeBridgeError("UPDATE_DOWNLOAD_FAILED")),
    );
  });
}

export async function downloadPinnedHttpsBytes(
  value,
  {
    maxBytes = 65536,
    resolveAddress = resolvePublicReleaseAddress,
    request = openPinnedHttpsResponse,
  } = {},
) {
  if (
    typeof value !== "string" ||
    !Number.isInteger(maxBytes) ||
    maxBytes < 1 ||
    maxBytes > 1024 * 1024
  )
    fail("UPDATE_METADATA_INVALID");

  let url;
  try {
    url = new URL(value);
  } catch {
    fail("UPDATE_METADATA_URL_INVALID");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    isUnsafeLiteralHost(url.hostname) ||
    /["\\\s]/.test(value)
  )
    fail("UPDATE_METADATA_URL_INVALID");

  const pinned = await resolveAddress(url.hostname);
  if (!pinned || pinned.family !== 4 || !isPublicReleaseAddress(pinned.address))
    fail("UPDATE_DOWNLOAD_ADDRESS_REJECTED");

  const response = await request(url, {
    address: pinned.address,
    family: pinned.family,
    timeoutMs: 15000,
    accept: "application/json, text/plain, application/octet-stream",
  });
  const status = Number(response?.statusCode ?? 0);
  if (status >= 300 && status < 400) {
    response.resume?.();
    fail("UPDATE_DOWNLOAD_REDIRECT");
  }
  if (status !== 200) {
    response.resume?.();
    fail("UPDATE_METADATA_DOWNLOAD_FAILED");
  }

  const encoding = String(
    response.headers?.["content-encoding"] ?? "",
  ).toLowerCase();
  if (encoding && encoding !== "identity") {
    response.resume?.();
    fail("UPDATE_DOWNLOAD_ENCODING_REJECTED");
  }

  if (!response || typeof response[Symbol.asyncIterator] !== "function")
    fail("UPDATE_METADATA_DOWNLOAD_FAILED");

  const chunks = [];
  let bytes = 0;
  for await (const chunk of response) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += data.length;
    if (bytes > maxBytes) fail("UPDATE_METADATA_TOO_LARGE");
    chunks.push(data);
  }
  if (bytes < 1) fail("UPDATE_METADATA_INVALID");
  return Buffer.concat(chunks, bytes);
}

function safeWorkDirectory(workDir) {
  if (typeof workDir !== "string" || !path.isAbsolute(workDir))
    fail("UPDATE_WORK_DIR_INVALID");
  const resolved = path.resolve(workDir);
  let stat;
  try {
    stat = fs.lstatSync(resolved);
  } catch {
    fail("UPDATE_WORK_DIR_INVALID");
  }
  if (!stat.isDirectory() || stat.isSymbolicLink())
    fail("UPDATE_WORK_DIR_INVALID");
  return resolved;
}

export async function downloadVerifiedReleaseArchive(
  manifest,
  workDir,
  {
    resolveAddress = resolvePublicReleaseAddress,
    request = openPinnedHttpsResponse,
  } = {},
) {
  releaseManifestSchema.parse(manifest);
  const root = safeWorkDirectory(workDir);
  const url = new URL(manifest.archive);
  const pinned = await resolveAddress(url.hostname);
  if (!pinned || pinned.family !== 4 || !isPublicReleaseAddress(pinned.address))
    fail("UPDATE_DOWNLOAD_ADDRESS_REJECTED");

  const response = await request(url, {
    address: pinned.address,
    family: pinned.family,
    timeoutMs: 15000,
  });
  const status = Number(response?.statusCode ?? 0);
  if (status >= 300 && status < 400) {
    response.resume?.();
    fail("UPDATE_DOWNLOAD_REDIRECT");
  }
  if (status !== 200) {
    response.resume?.();
    fail("UPDATE_DOWNLOAD_FAILED");
  }

  const encoding = String(
    response.headers?.["content-encoding"] ?? "",
  ).toLowerCase();
  if (encoding && encoding !== "identity") {
    response.resume?.();
    fail("UPDATE_DOWNLOAD_ENCODING_REJECTED");
  }
  const lengthHeader = response.headers?.["content-length"];
  if (lengthHeader !== undefined) {
    const declared = Number(lengthHeader);
    if (!Number.isSafeInteger(declared) || declared !== manifest.bytes) {
      response.resume?.();
      fail("UPDATE_ARCHIVE_SIZE_MISMATCH");
    }
  }
  if (!response || typeof response[Symbol.asyncIterator] !== "function")
    fail("UPDATE_DOWNLOAD_FAILED");

  const target = path.join(
    root,
    `.download-${releaseDirectoryName(manifest)}-${randomUUID()}.tar.gz`,
  );
  let fd = null;
  try {
    fd = fs.openSync(target, "wx", 0o600);
    const hash = createHash("sha256");
    let bytes = 0;
    for await (const chunk of response) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += data.length;
      if (bytes > manifest.bytes) fail("UPDATE_ARCHIVE_SIZE_MISMATCH");
      // A synchronous write can succeed with fewer bytes than requested.
      // Never attest the incoming hash until every byte has reached the file.
      let offset = 0;
      while (offset < data.length) {
        const remaining = data.length - offset;
        const written = fs.writeSync(fd, data, offset, remaining);
        if (!Number.isInteger(written) || written <= 0 || written > remaining)
          fail("UPDATE_DOWNLOAD_FAILED");
        offset += written;
      }
      hash.update(data);
    }
    if (bytes !== manifest.bytes) fail("UPDATE_ARCHIVE_SIZE_MISMATCH");
    const sha256 = hash.digest("hex");
    if (sha256 !== manifest.sha256) fail("UPDATE_ARCHIVE_HASH_MISMATCH");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    return { path: target, bytes, sha256 };
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
    try {
      fs.unlinkSync(target);
    } catch {}
    if (error instanceof CodeBridgeError) throw error;
    fail("UPDATE_DOWNLOAD_FAILED");
  }
}

export function validateRuntimeArchiveEntries(entries, manifest) {
  releaseManifestSchema.parse(manifest);
  validateArchiveEntries(entries);
  if (new Set(entries).size !== entries.length)
    fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
  const root = `kmj-codebridge-${releaseDirectoryName(manifest)}`;
  if (
    entries.some(
      (entry) => entry !== `${root}/` && !entry.startsWith(`${root}/`),
    ) ||
    !entries.includes(`${root}/package.json`) ||
    !entries.includes(`${root}/src/cli.js`)
  )
    fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
  return root;
}

// Windows names have additional aliases and collisions that POSIX tar names
// do not. This is an admission check, not an extractor or an activation grant.
// The future Windows extractor must derive entries from the verified archive,
// reject non-regular entries, and enforce the protected destination ACL.
export function validateWindowsRuntimeArchiveEntries(entries, manifest) {
  const root = validateRuntimeArchiveEntries(entries, manifest);
  const seen = new Map();
  const invalid = () => fail("UPDATE_WINDOWS_ARCHIVE_LAYOUT_INVALID");
  for (const entry of entries) {
    if (entry === root + "/") continue;
    const relative = entry.slice(root.length + 1);
    const directory = relative.endsWith("/");
    const components = relative.replace(/\/$/, "").split("/");
    let spelling = "";
    for (let index = 0; index < components.length; index++) {
      const component = components[index];
      // A conservative portable name subset excludes ADS, control characters,
      // Unicode case-fold ambiguity and DOS short-name aliases.
      if (
        !/^[A-Za-z0-9._ -]{1,255}$/.test(component) ||
        /[. ]$/.test(component) ||
        /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)/i.test(
          component.split(".")[0].trimEnd(),
        )
      )
        invalid();
      spelling += (index ? "/" : "") + component;
      const key = spelling.toLowerCase();
      const leaf = index === components.length - 1;
      const kind = !leaf || directory ? "directory" : "file";
      const prior = seen.get(key);
      if (
        prior &&
        (prior.spelling !== spelling ||
          prior.kind !== kind ||
          (leaf && prior.explicit))
      )
        invalid();
      seen.set(key, {
        spelling,
        kind,
        explicit: (prior?.explicit ?? false) || leaf,
      });
    }
  }
  return root;
}

function defaultTarRun(args) {
  return execFileSync("tar", args, {
    encoding: "utf8",
    timeout: 15000,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
    env: {
      PATH: "/usr/sbin:/usr/bin:/sbin:/bin",
      LANG: "C.UTF-8",
    },
  });
}

function archiveListing(archivePath, run) {
  let namesText;
  let verboseText;
  try {
    namesText = run(["--list", "--gzip", "--file", archivePath]);
    verboseText = run([
      "--list",
      "--verbose",
      "--numeric-owner",
      "--gzip",
      "--file",
      archivePath,
    ]);
  } catch {
    fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
  }
  const entries = String(namesText)
    .split("\n")
    .filter((line) => line.length > 0);
  const metadata = String(verboseText)
    .split("\n")
    .filter((line) => line.length > 0);
  if (entries.length !== metadata.length) fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
  if (metadata.some((line) => !["-", "d"].includes(line[0])))
    fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
  validateArchiveEntries(entries);
  return entries;
}

function clearStagingDir(stagingDir) {
  try {
    for (const name of fs.readdirSync(stagingDir))
      fs.rmSync(path.join(stagingDir, name), {
        recursive: true,
        force: true,
      });
  } catch {}
}

function isTarExtractEnosys(error) {
  if (error?.code === "ENOSYS") return true;
  const stderr = String(error?.stderr ?? "");
  return /cannot (?:mkdir|create|open):[^\r\n]*function not implemented/i.test(
    stderr,
  );
}

function parseTarOctal(buffer, start, length) {
  const raw = buffer
    .subarray(start, start + length)
    .toString("ascii")
    .replace(/\0.*$/, "")
    .trim();
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
  const value = Number.parseInt(raw, 8);
  if (!Number.isSafeInteger(value) || value < 0)
    fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
  return value;
}

function tarHeaderChecksumValid(header) {
  const expected = parseTarOctal(header, 148, 8);
  let sum = 0;
  for (let i = 0; i < 512; i++) {
    sum += i >= 148 && i < 156 ? 0x20 : header[i];
  }
  return sum === expected;
}

function parsePaxHeaders(buffer) {
  const result = {};
  let offset = 0;
  while (offset < buffer.length) {
    const space = buffer.indexOf(0x20, offset);
    if (space <= offset) fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
    const length = Number.parseInt(
      buffer.subarray(offset, space).toString("ascii"),
      10,
    );
    if (
      !Number.isInteger(length) ||
      length <= space - offset + 1 ||
      offset + length > buffer.length ||
      buffer[offset + length - 1] !== 0x0a
    )
      fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
    const record = buffer
      .subarray(space + 1, offset + length - 1)
      .toString("utf8");
    const eq = record.indexOf("=");
    if (eq > 0) result[record.slice(0, eq)] = record.slice(eq + 1);
    offset += length;
  }
  return result;
}

function readTarString(buffer, start, length) {
  const slice = buffer.subarray(start, start + length);
  const zero = slice.indexOf(0);
  return (zero === -1 ? slice : slice.subarray(0, zero)).toString("utf8");
}

// Bounded pure-Node tar.gz fallback for hardened systemd units where
// RestrictSUIDSGID=yes blocks GNU tar's openat2(2) with ENOSYS. Uses only
// openat(2) with O_EXCL|O_NOFOLLOW, strips SUID/SGID/sticky bits, and enforces
// exact parity with the validated archive entry list.
function extractVerifiedTarGzInNode(
  archivePath,
  stagingDir,
  root,
  expectedEntries,
) {
  const tarBuffer = zlib.gunzipSync(fs.readFileSync(archivePath), {
    maxOutputLength: MAX_EXTRACTED_TAR_BYTES,
  });
  if (tarBuffer.length % 512 !== 0) fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
  const resolvedStaging = path.resolve(stagingDir);
  const extractedEntries = new Set();
  let globalPax = {};
  let nextPax = null;
  let nextLongName = null;
  let offset = 0;
  while (offset < tarBuffer.length) {
    const header = tarBuffer.subarray(offset, offset + 512);
    offset += 512;
    if (header.every((byte) => byte === 0)) break;
    if (!tarHeaderChecksumValid(header)) fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
    const typeFlag = String.fromCharCode(header[156]);
    const mode = parseTarOctal(header, 100, 8);
    let size = parseTarOctal(header, 124, 12);
    const pax = { ...globalPax, ...(nextPax ?? {}) };
    if (pax.size !== undefined) {
      const parsedSize = Number.parseInt(pax.size, 10);
      if (!Number.isSafeInteger(parsedSize) || parsedSize < 0)
        fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
      size = parsedSize;
    }
    const padded = Math.ceil(size / 512) * 512;
    if (offset + padded > tarBuffer.length)
      fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
    const payload = tarBuffer.subarray(offset, offset + size);
    offset += padded;

    if (typeFlag === "x") {
      nextPax = parsePaxHeaders(payload);
      continue;
    }
    if (typeFlag === "g") {
      globalPax = { ...globalPax, ...parsePaxHeaders(payload) };
      continue;
    }
    if (typeFlag === "L") {
      nextLongName = payload.toString("utf8").replace(/\0+$/, "");
      continue;
    }

    const nameField = readTarString(header, 0, 100);
    const prefixField = readTarString(header, 345, 155);
    const rawName =
      nextLongName ??
      pax.path ??
      (prefixField ? `${prefixField}/${nameField}` : nameField);
    nextPax = null;
    nextLongName = null;

    if (typeFlag !== "0" && typeFlag !== "\0" && typeFlag !== "5")
      fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
    const isDir = typeFlag === "5";
    const entryName =
      isDir && !rawName.endsWith("/") ? `${rawName}/` : rawName;
    validateArchiveEntries([entryName]);
    if (entryName !== `${root}/` && !entryName.startsWith(`${root}/`))
      fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
    if (extractedEntries.has(entryName)) fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
    extractedEntries.add(entryName);

    const relative = entryName.slice(root.length + 1);
    if (!relative) continue;
    const dest = path.resolve(resolvedStaging, relative);
    if (!dest.startsWith(`${resolvedStaging}${path.sep}`))
      fail("UPDATE_ARCHIVE_LAYOUT_INVALID");

    if (isDir) {
      fs.mkdirSync(dest, { recursive: true, mode: 0o755 });
    } else {
      fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o755 });
      const fileMode = (mode & 0o111) !== 0 ? 0o755 : 0o644;
      const flags =
        fs.constants.O_WRONLY |
        fs.constants.O_CREAT |
        fs.constants.O_EXCL |
        (fs.constants.O_NOFOLLOW ?? 0);
      const fd = fs.openSync(dest, flags, fileMode);
      try {
        let writtenTotal = 0;
        while (writtenTotal < payload.length) {
          const written = fs.writeSync(
            fd,
            payload,
            writtenTotal,
            payload.length - writtenTotal,
          );
          if (!Number.isInteger(written) || written <= 0)
            fail("UPDATE_ARCHIVE_EXTRACT_FAILED");
          writtenTotal += written;
        }
      } finally {
        fs.closeSync(fd);
      }
    }
  }
  if (
    extractedEntries.size !== expectedEntries.length ||
    expectedEntries.some((entry) => !extractedEntries.has(entry))
  )
    fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
}

function validateExtractedTree(root) {
  const stack = [root];
  while (stack.length) {
    const current = stack.pop();
    for (const name of fs.readdirSync(current)) {
      const target = path.join(current, name);
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink()) fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
      if (stat.isDirectory()) stack.push(target);
      else if (!stat.isFile() || stat.nlink !== 1)
        fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
    }
  }
}

export function extractVerifiedRuntimeArchive(
  archivePath,
  stagingDir,
  manifest,
  { run = defaultTarRun, allowNodeFallback = run === defaultTarRun } = {},
) {
  if (process.platform === "win32") fail("UPDATE_ACTIVATION_UNSUPPORTED");
  releaseManifestSchema.parse(manifest);
  if (
    typeof archivePath !== "string" ||
    typeof stagingDir !== "string" ||
    !path.isAbsolute(archivePath) ||
    !path.isAbsolute(stagingDir)
  )
    fail("UPDATE_ARCHIVE_LAYOUT_INVALID");

  let archiveStat;
  let stagingStat;
  try {
    archiveStat = fs.lstatSync(archivePath);
    stagingStat = fs.lstatSync(stagingDir);
  } catch {
    fail("UPDATE_ARCHIVE_LAYOUT_INVALID");
  }
  if (
    !archiveStat.isFile() ||
    archiveStat.isSymbolicLink() ||
    !stagingStat.isDirectory() ||
    stagingStat.isSymbolicLink() ||
    fs.readdirSync(stagingDir).length !== 0
  )
    fail("UPDATE_ARCHIVE_LAYOUT_INVALID");

  const entries = archiveListing(archivePath, run);
  const root = validateRuntimeArchiveEntries(entries, manifest);
  try {
    try {
      run([
        "--extract",
        "--gzip",
        "--file",
        archivePath,
        "--directory",
        stagingDir,
        "--strip-components=1",
        "--no-same-owner",
        "--no-same-permissions",
        "--delay-directory-restore",
      ]);
    } catch (extractError) {
      if (!allowNodeFallback || !isTarExtractEnosys(extractError))
        throw extractError;
      clearStagingDir(stagingDir);
      extractVerifiedTarGzInNode(archivePath, stagingDir, root, entries);
    }
    validateExtractedTree(stagingDir);
    const pkg = path.join(stagingDir, "package.json");
    const cli = path.join(stagingDir, "src", "cli.js");
    if (
      !fs.existsSync(pkg) ||
      !fs.lstatSync(pkg).isFile() ||
      !fs.existsSync(cli) ||
      !fs.lstatSync(cli).isFile()
    )
      fail("UPDATE_STAGED_RUNTIME_INVALID");
    return { root, entries: entries.length };
  } catch (error) {
    clearStagingDir(stagingDir);
    if (error instanceof CodeBridgeError) throw error;
    fail("UPDATE_ARCHIVE_EXTRACT_FAILED");
  }
}
