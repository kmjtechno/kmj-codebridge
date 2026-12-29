import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { execFileSync, spawnSync } from "node:child_process";
import util from "node:util";
import {
  downloadPinnedHttpsBytes,
  downloadVerifiedReleaseArchive,
  extractVerifiedRuntimeArchive,
  isPublicReleaseAddress,
  releaseDirectoryName,
  resolvePublicReleaseAddress,
  safeReleasePath,
  validateArchiveEntries,
  validateRuntimeArchiveEntries,
  validateWindowsRuntimeArchiveEntries,
  verifyReleaseArchive,
  verifyReleaseManifest,
} from "../src/update.js";

function fixture(overrides = {}) {
  const archive = Buffer.from("verified release archive");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const manifest = {
    schema: 1,
    product: "KMJ CodeBridge",
    channel: "stable",
    sequence: 42,
    version: "0.2.0",
    revision: "a".repeat(40),
    archive: "https://downloads.kmjtechno.com/codebridge/0.2.0.tar.gz",
    sha256: createHash("sha256").update(archive).digest("hex"),
    bytes: archive.length,
    nodeMajor: 24,
    publishedAt: "2026-10-03T00:00:00Z",
    keyId: "release-2026",
    ...overrides,
  };
  const bytes = Buffer.from(JSON.stringify(manifest));
  const signature = sign(null, bytes, privateKey).toString("base64url");
  const keys = {
    "release-2026": publicKey.export({ type: "spki", format: "pem" }),
  };
  return { archive, manifest, bytes, signature, keys, privateKey };
}

test("verifies exact signed manifest bytes with an Ed25519 key", () => {
  const f = fixture();
  assert.deepEqual(
    verifyReleaseManifest(f.bytes, f.signature, f.keys),
    f.manifest,
  );
});

test("enforces a monotonically increasing signed release sequence", () => {
  const f = fixture();
  assert.deepEqual(
    verifyReleaseManifest(f.bytes, f.signature, f.keys, {
      minimumSequence: 41,
    }),
    f.manifest,
  );
  for (const minimumSequence of [42, 43])
    assert.throws(
      () =>
        verifyReleaseManifest(f.bytes, f.signature, f.keys, {
          minimumSequence,
        }),
      /UPDATE_ROLLBACK_REJECTED/,
    );
});

test("rejects tampered manifest bytes and unknown signing keys", () => {
  const f = fixture();
  const tampered = Buffer.from(
    JSON.stringify({ ...f.manifest, version: "9.9.9" }),
  );
  assert.throws(
    () => verifyReleaseManifest(tampered, f.signature, f.keys),
    /UPDATE_SIGNATURE_INVALID/,
  );
  assert.throws(
    () => verifyReleaseManifest(f.bytes, f.signature, {}),
    /UPDATE_KEY_UNKNOWN/,
  );
});

test("rejects non-Ed25519 signing keys", () => {
  const f = fixture();
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey;
  assert.throws(
    () =>
      verifyReleaseManifest(f.bytes, f.signature, {
        "release-2026": rsa.export({ type: "spki", format: "pem" }),
      }),
    /UPDATE_KEY_INVALID/,
  );
});

test("requires exact archive size and SHA-256", () => {
  const f = fixture();
  assert.deepEqual(verifyReleaseArchive(f.archive, f.manifest), {
    bytes: f.archive.length,
    sha256: f.manifest.sha256,
  });
  assert.throws(
    () =>
      verifyReleaseArchive(
        Buffer.concat([f.archive, Buffer.from("x")]),
        f.manifest,
      ),
    /UPDATE_ARCHIVE_SIZE_MISMATCH/,
  );
  assert.throws(
    () =>
      verifyReleaseArchive(Buffer.from("different archive"), {
        ...f.manifest,
        bytes: Buffer.byteLength("different archive"),
      }),
    /UPDATE_ARCHIVE_HASH_MISMATCH/,
  );
});

test("release target is deterministic and contained under the release root", () => {
  const f = fixture();
  assert.equal(releaseDirectoryName(f.manifest), `0.2.0-${"a".repeat(12)}`);
  assert.equal(
    safeReleasePath("/opt/kmj-codebridge/releases", f.manifest),
    path.resolve("/opt/kmj-codebridge/releases", `0.2.0-${"a".repeat(12)}`),
  );
});

test("archive layout rejects absolute and traversal entries", () => {
  assert.equal(
    validateArchiveEntries([
      "kmj-codebridge/package.json",
      "kmj-codebridge/src/cli.js",
    ]),
    true,
  );
  for (const entries of [
    ["/etc/passwd"],
    ["../outside"],
    ["release/../../outside"],
    ["release/../outside"],
    ["release/src/../package.json"],
    ["release/./src/cli.js"],
    ["release//src/cli.js"],
    ["./release/package.json"],
    ["release/.."],
    ["release\\windows-path"],
  ])
    assert.throws(
      () => validateArchiveEntries(entries),
      /UPDATE_ARCHIVE_LAYOUT_INVALID/,
    );
});

test("release-root traversal is rejected even with otherwise valid required members", () => {
  const f = fixture();
  const root = `kmj-codebridge-${releaseDirectoryName(f.manifest)}`;
  const valid = [`${root}/`, `${root}/package.json`, `${root}/src/cli.js`];
  for (const member of [
    `${root}/../outside`,
    `${root}/../${root}/package.json`,
    `${root}/src/../package.json`,
    `${root}/./src/cli.js`,
    `${root}//src/cli.js`,
    `${root}/..`,
  ]) {
    assert.throws(
      () => validateRuntimeArchiveEntries([...valid, member], f.manifest),
      /UPDATE_ARCHIVE_LAYOUT_INVALID/,
      member,
    );
  }
});

test("manifest rejects unsafe archive URLs and unexpected fields", () => {
  for (const overrides of [
    { archive: "http://downloads.example/release.tar.gz" },
    { archive: "https://user:pass@downloads.example/release.tar.gz" },
    { archive: "https://localhost/release.tar.gz" },
    { archive: "https://127.0.0.1/release.tar.gz" },
    { archive: "https://10.1.2.3/release.tar.gz" },
    { archive: "https://192.168.1.2/release.tar.gz" },
    { archive: "https://[::1]/release.tar.gz" },
    { archive: "https://host.local/release.tar.gz" },
    { archive: "https://downloads.example/release.zip" },
    { extra: "not-allowed" },
  ]) {
    const f = fixture(overrides);
    assert.throws(
      () => verifyReleaseManifest(f.bytes, f.signature, f.keys),
      /UPDATE_MANIFEST_INVALID/,
    );
  }
});

test("release downloader accepts only public IPv4 DNS answers", async () => {
  assert.equal(isPublicReleaseAddress("1.1.1.1"), true);
  for (const address of [
    "127.0.0.1",
    "10.0.0.1",
    "100.64.0.1",
    "169.254.1.2",
    "172.16.0.1",
    "192.168.1.1",
    "192.0.2.1",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "::1",
    "2001:db8::1",
  ])
    assert.equal(isPublicReleaseAddress(address), false, address);

  await assert.rejects(
    () =>
      resolvePublicReleaseAddress("downloads.example", async () => [
        { address: "1.1.1.1", family: 4 },
        { address: "10.0.0.1", family: 4 },
      ]),
    /UPDATE_DOWNLOAD_ADDRESS_REJECTED/,
  );
  assert.deepEqual(
    await resolvePublicReleaseAddress("downloads.example", async () => [
      { address: "1.1.1.1", family: 4 },
      { address: "8.8.8.8", family: 4 },
    ]),
    { address: "1.1.1.1", family: 4 },
  );
});

test("release downloader pins verified bytes and rejects redirects", async (t) => {
  const f = fixture();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-update-download-"));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const request = async () => {
    const response = Readable.from([f.archive]);
    response.statusCode = 200;
    response.headers = { "content-length": String(f.archive.length) };
    return response;
  };
  const result = await downloadVerifiedReleaseArchive(f.manifest, workDir, {
    resolveAddress: async () => ({ address: "1.1.1.1", family: 4 }),
    request,
  });
  assert.equal(fs.readFileSync(result.path).toString(), f.archive.toString());
  assert.equal(result.bytes, f.archive.length);
  assert.equal(result.sha256, f.manifest.sha256);

  await assert.rejects(
    () =>
      downloadVerifiedReleaseArchive(f.manifest, workDir, {
        resolveAddress: async () => ({ address: "1.1.1.1", family: 4 }),
        request: async () => {
          const response = Readable.from([]);
          response.statusCode = 302;
          response.headers = {
            location: "https://example.com/elsewhere.tar.gz",
          };
          return response;
        },
      }),
    /UPDATE_DOWNLOAD_REDIRECT/,
  );
});

test("release downloader retries partial file writes before attesting bytes", async (t) => {
  const f = fixture();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-update-partial-"));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const originalWrite = fs.writeSync;
  t.mock.method(
    fs,
    "writeSync",
    (fd, buffer, offset = 0, length = buffer.length - offset) =>
      originalWrite(fd, buffer, offset, Math.min(3, length)),
  );
  const result = await downloadVerifiedReleaseArchive(f.manifest, workDir, {
    resolveAddress: async () => ({ address: "1.1.1.1", family: 4 }),
    request: async () => {
      const response = Readable.from([f.archive]);
      response.statusCode = 200;
      response.headers = {};
      return response;
    },
  });
  assert.deepEqual(fs.readFileSync(result.path), f.archive);
  assert.equal(result.bytes, f.archive.length);
  assert.equal(result.sha256, f.manifest.sha256);
});

test("release downloader fails closed and removes a stalled partial file", async (t) => {
  const f = fixture();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-update-stalled-"));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  t.mock.method(fs, "writeSync", () => 0);
  await assert.rejects(
    () =>
      downloadVerifiedReleaseArchive(f.manifest, workDir, {
        resolveAddress: async () => ({ address: "1.1.1.1", family: 4 }),
        request: async () => {
          const response = Readable.from([f.archive]);
          response.statusCode = 200;
          response.headers = {};
          return response;
        },
      }),
    /UPDATE_DOWNLOAD_FAILED/,
  );
  assert.deepEqual(fs.readdirSync(workDir), []);
});

test("release metadata fetch is DNS-pinned, bounded and rejects redirects", async () => {
  const resolveAddress = async () => ({ address: "1.1.1.1", family: 4 });
  const body = await downloadPinnedHttpsBytes(
    "https://downloads.example/manifest.json",
    {
      resolveAddress,
      request: async (_url, options) => {
        assert.equal(options.address, "1.1.1.1");
        assert.equal(options.family, 4);
        assert.match(options.accept, /application\/json/);
        const response = Readable.from([Buffer.from("manifest")]);
        response.statusCode = 200;
        response.headers = {};
        return response;
      },
    },
  );
  assert.equal(body.toString(), "manifest");

  await assert.rejects(
    () =>
      downloadPinnedHttpsBytes("https://downloads.example/manifest.json", {
        resolveAddress,
        request: async () => {
          const response = Readable.from([]);
          response.statusCode = 302;
          response.headers = {
            location: "https://other.example/manifest.json",
          };
          return response;
        },
      }),
    /UPDATE_DOWNLOAD_REDIRECT/,
  );

  await assert.rejects(
    () =>
      downloadPinnedHttpsBytes("https://downloads.example/manifest.json", {
        maxBytes: 4,
        resolveAddress,
        request: async () => {
          const response = Readable.from([Buffer.from("12345")]);
          response.statusCode = 200;
          response.headers = {};
          return response;
        },
      }),
    /UPDATE_METADATA_TOO_LARGE/,
  );
});

test("runtime archive requires one exact release root", () => {
  const f = fixture();
  const root = `kmj-codebridge-${releaseDirectoryName(f.manifest)}`;
  assert.equal(
    validateRuntimeArchiveEntries(
      [`${root}/`, `${root}/package.json`, `${root}/src/cli.js`],
      f.manifest,
    ),
    root,
  );
  for (const entries of [
    ["other/package.json", "other/src/cli.js"],
    [`${root}/package.json`, "other/src/cli.js"],
    [`${root}/../outside`],
  ])
    assert.throws(
      () => validateRuntimeArchiveEntries(entries, f.manifest),
      /UPDATE_ARCHIVE_LAYOUT_INVALID/,
    );
});

// Keep the actual extraction assertion unchanged. If it fails on a host,
// repeat only the public synthetic fixture with bounded, categorical evidence.
// No stderr, environment values, filesystem paths or raw subprocess errors
// enter the reported diagnostic, and a successful re-probe never masks failure.
function matchSystemErrno(detail) {
  if (typeof util.getSystemErrorMessage !== "function") return null;
  const normalized = detail.trim().toLowerCase();
  for (const [name, code] of Object.entries(os.constants.errno)) {
    if (typeof code !== "number" || code <= 0) continue;
    try {
      const message = util.getSystemErrorMessage(-code);
      if (message && normalized.includes(message.toLowerCase())) return name;
    } catch {
      // Ignore unmapped platform errno constants.
    }
  }
  return null;
}

function archiveFailureClass(result) {
  const errno = result.error?.code;
  if (["EACCES", "EPERM", "ENOENT", "ETIMEDOUT", "ENOBUFS"].includes(errno))
    return errno;
  const stderr = String(result.stderr ?? "").slice(0, 8192);
  if (/cannot utime|cannot set time/i.test(stderr)) return "TIMESTAMP_RESTORE";
  if (/cannot change mode|cannot chmod/i.test(stderr)) return "MODE_RESTORE";
  if (/operation not permitted/i.test(stderr)) return "OPERATION_NOT_PERMITTED";
  if (/permission denied/i.test(stderr)) return "PERMISSION_DENIED";
  if (/read-only file system/i.test(stderr)) return "READ_ONLY_FILESYSTEM";
  if (/no space left/i.test(stderr)) return "NO_SPACE";
  const createOrOpen = stderr.match(/cannot (mkdir|create|open): ([^\r\n]+)/i);
  if (createOrOpen) {
    const operation = createOrOpen[1].toUpperCase();
    const detail = createOrOpen[2];
    for (const [pattern, code] of [
      [/no such file or directory/i, "ENOENT"],
      [/file exists/i, "EEXIST"],
      [/not a directory/i, "ENOTDIR"],
      [/is a directory/i, "EISDIR"],
      [/too many levels of symbolic links/i, "ELOOP"],
      [/invalid argument/i, "EINVAL"],
      [/input\/output error/i, "EIO"],
      [/disk quota exceeded/i, "EDQUOT"],
      [/device or resource busy/i, "EBUSY"],
      [/function not implemented/i, "ENOSYS"],
      [/operation not supported/i, "EOPNOTSUPP"],
      [/file name too long/i, "ENAMETOOLONG"],
      [/too many open files in system/i, "ENFILE"],
      [/too many open files/i, "EMFILE"],
      [/bad file descriptor/i, "EBADF"],
      [/bad address/i, "EFAULT"],
      [/cannot allocate memory/i, "ENOMEM"],
      [/text file busy/i, "ETXTBSY"],
      [/file too large/i, "EFBIG"],
      [/no such device or address/i, "ENXIO"],
      [/no such device/i, "ENODEV"],
      [/value too large/i, "EOVERFLOW"],
      [/stale file handle/i, "ESTALE"],
      [/invalid cross-device link/i, "EXDEV"],
      [/resource temporarily unavailable/i, "EAGAIN"],
      [/interrupted system call/i, "EINTR"],
      [/too many links/i, "EMLINK"],
      [/invalid or incomplete multibyte/i, "EILSEQ"],
      [/protocol error/i, "EPROTO"],
      [/inappropriate ioctl|not a typewriter/i, "ENOTTY"],
      [/broken pipe/i, "EPIPE"],
    ]) {
      if (pattern.test(detail)) return `${operation}_${code}`;
    }
    const systemErrno = matchSystemErrno(detail);
    if (systemErrno) return `${operation}_${systemErrno}`;
    return `${operation}_UNKNOWN`;
  }
  if (/cannot (mkdir|create|open)/i.test(stderr)) return "CREATE_OR_OPEN";
  if (/invalid option|unrecognized option/i.test(stderr)) return "TAR_OPTION";
  if (/unexpected end|unexpected EOF/i.test(stderr)) return "ARCHIVE_TRUNCATED";
  if (result.signal) return "SIGNALLED";
  return "UNCLASSIFIED";
}

function diagnoseSyntheticExtraction(archive, staging, manifest) {
  let phase = "NOT_STARTED";
  let outcome = "NO_SUBPROCESS";
  try {
    extractVerifiedRuntimeArchive(archive, staging, manifest, {
      run(args) {
        phase =
          args[0] === "--extract"
            ? "EXTRACT"
            : args.includes("--verbose")
              ? "LIST_VERBOSE"
              : "LIST";
        const result = spawnSync("tar", args, {
          encoding: "utf8",
          timeout: 15000,
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
          env: { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LANG: "C.UTF-8" },
        });
        if (result.error || result.status !== 0) {
          const exit = Number.isInteger(result.status) ? result.status : "NONE";
          outcome = `TAR_${archiveFailureClass(result)}_EXIT_${exit}`;
          throw new Error("Synthetic archive diagnostic command failed");
        }
        outcome = "SUBPROCESS_OK";
        return result.stdout;
      },
    });
    return "REPROBE_PASS_ORIGINAL_FAILURE_RETAINED";
  } catch {
    return `${phase}_${outcome}_REPROBE_FAILED`;
  }
}

test("archive failure diagnostic reports categories without raw stderr", () => {
  assert.equal(
    archiveFailureClass({ stderr: "tar: private-path: Cannot utime: denied" }),
    "TIMESTAMP_RESTORE",
  );
  assert.equal(
    archiveFailureClass({ stderr: "unrecognized private-path content" }),
    "UNCLASSIFIED",
  );
  assert.equal(archiveFailureClass({ error: { code: "EACCES" } }), "EACCES");
  for (const [stderr, expected] of [
    [
      "tar: private-path: Cannot open: No such file or directory",
      "OPEN_ENOENT",
    ],
    ["tar: private-path: Cannot mkdir: File exists", "MKDIR_EEXIST"],
    ["tar: private-path: Cannot create: Not a directory", "CREATE_ENOTDIR"],
    [
      "tar: private-path: Cannot open: Operation not supported",
      "OPEN_EOPNOTSUPP",
    ],
    ["tar: private-path: Cannot open: Function not implemented", "OPEN_ENOSYS"],
    ["tar: private-path: Cannot open: Too many open files", "OPEN_EMFILE"],
    ["tar: private-path: Cannot open: private detail", "OPEN_UNKNOWN"],
  ]) {
    assert.equal(archiveFailureClass({ stderr }), expected);
  }
});

test(
  "safe runtime extraction strips only the verified release root and rejects symlinks",
  { skip: process.platform === "win32" && "POSIX updater contract" },
  (t) => {
    const f = fixture();
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "cb-update-extract-"));
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const rootName = `kmj-codebridge-${releaseDirectoryName(f.manifest)}`;
    const source = path.join(temp, rootName);
    fs.mkdirSync(path.join(source, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(source, "package.json"),
      JSON.stringify({
        name: "@kmjtechno/codebridge",
        version: f.manifest.version,
      }),
    );
    fs.writeFileSync(path.join(source, "src/cli.js"), "export {};\n");
    const archive = path.join(temp, "runtime.tar.gz");
    execFileSync("tar", ["-czf", archive, "-C", temp, rootName]);
    const staging = path.join(temp, "staging");
    fs.mkdirSync(staging);
    let extracted;
    try {
      extracted = extractVerifiedRuntimeArchive(archive, staging, f.manifest);
    } catch (error) {
      if (error?.code !== "UPDATE_ARCHIVE_EXTRACT_FAILED") throw error;
      const diagnosticStaging = path.join(temp, "diagnostic-staging");
      fs.mkdirSync(diagnosticStaging);
      const diagnostic = diagnoseSyntheticExtraction(
        archive,
        diagnosticStaging,
        f.manifest,
      );
      throw new Error(`UPDATE_ARCHIVE_EXTRACT_FAILED: ${diagnostic}`, {
        cause: error,
      });
    }
    assert.equal(extracted.root, rootName);
    assert.ok(fs.existsSync(path.join(staging, "package.json")));
    assert.ok(fs.existsSync(path.join(staging, "src/cli.js")));

    const unsafeRoot = path.join(temp, "unsafe", rootName);
    fs.mkdirSync(unsafeRoot, { recursive: true });
    fs.symlinkSync("/etc/passwd", path.join(unsafeRoot, "link"));
    const unsafeArchive = path.join(temp, "unsafe.tar.gz");
    execFileSync("tar", [
      "-czf",
      unsafeArchive,
      "-C",
      path.join(temp, "unsafe"),
      rootName,
    ]);
    const unsafeStaging = path.join(temp, "unsafe-staging");
    fs.mkdirSync(unsafeStaging);
    assert.throws(
      () =>
        extractVerifiedRuntimeArchive(unsafeArchive, unsafeStaging, f.manifest),
      /UPDATE_ARCHIVE_LAYOUT_INVALID/,
    );
  },
);

test(
  "safe runtime extraction falls back to bounded Node extractor on tar ENOSYS",
  { skip: process.platform === "win32" && "POSIX updater contract" },
  (t) => {
    const f = fixture();
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "cb-update-enosys-"));
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const rootName = `kmj-codebridge-${releaseDirectoryName(f.manifest)}`;
    const source = path.join(temp, rootName);
    fs.mkdirSync(path.join(source, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(source, "package.json"),
      JSON.stringify({
        name: "@kmjtechno/codebridge",
        version: f.manifest.version,
      }),
    );
    fs.writeFileSync(path.join(source, "src/cli.js"), "export {};\n");
    const archive = path.join(temp, "runtime.tar.gz");
    execFileSync("tar", ["-czf", archive, "-C", temp, rootName]);

    const staging = path.join(temp, "staging");
    fs.mkdirSync(staging);
    const extracted = extractVerifiedRuntimeArchive(
      archive,
      staging,
      f.manifest,
      {
        allowNodeFallback: true,
        run(args) {
          if (args[0] === "--extract") {
            const err = new Error("tar failed");
            err.stderr =
              "tar: src/cli.js: Cannot open: Function not implemented";
            throw err;
          }
          return execFileSync("tar", args, { encoding: "utf8" });
        },
      },
    );
    assert.equal(extracted.root, rootName);
    assert.equal(
      fs.readFileSync(path.join(staging, "src/cli.js"), "utf8"),
      "export {};\n",
    );
    assert.equal(
      fs.lstatSync(path.join(staging, "src/cli.js")).mode & 0o7000,
      0,
    );

    const deniedStaging = path.join(temp, "denied-staging");
    fs.mkdirSync(deniedStaging);
    assert.throws(
      () =>
        extractVerifiedRuntimeArchive(archive, deniedStaging, f.manifest, {
          allowNodeFallback: true,
          run(args) {
            if (args[0] === "--extract") {
              const err = new Error("tar failed");
              err.stderr = "tar: src/cli.js: Cannot open: Permission denied";
              throw err;
            }
            return execFileSync("tar", args, { encoding: "utf8" });
          },
        }),
      /UPDATE_ARCHIVE_EXTRACT_FAILED/,
    );
    assert.deepEqual(fs.readdirSync(deniedStaging), []);
  },
);

test("Windows archive admission accepts canonical paths and implicit directories", () => {
  const { manifest } = fixture();
  const root = "kmj-codebridge-" + releaseDirectoryName(manifest);
  const entries = [
    root + "/",
    root + "/package.json",
    root + "/src/cli.js",
    root + "/src/",
    root + "/docs/Read Me.md",
  ];
  assert.equal(validateWindowsRuntimeArchiveEntries(entries, manifest), root);
});

test("Windows archive admission rejects NTFS aliases and conflicting parents", () => {
  const { manifest } = fixture();
  const root = "kmj-codebridge-" + releaseDirectoryName(manifest);
  const valid = [root + "/package.json", root + "/src/cli.js"];
  for (const members of [
    ["src/CLI.js"],
    ["SRC/other.js"],
    ["src"],
    ["file", "file/child"],
    ["file/child", "file"],
    ["dir/", "DIR/"],
    ["dir/", "dir"],
    ["src/a."],
    ["src/a "],
    ["src/NUL.txt"],
    ["src/COM1"],
    ["src/LPT9.txt"],
    ["src/CON .txt"],
    ["src/a:b"],
    ["src/PROGRA~1"],
    ["src/a?b"],
    ["src/é.js"],
  ]) {
    assert.throws(
      () =>
        validateWindowsRuntimeArchiveEntries(
          [...valid, ...members.map((name) => root + "/" + name)],
          manifest,
        ),
      /UPDATE_WINDOWS_ARCHIVE_LAYOUT_INVALID/,
    );
  }
});
