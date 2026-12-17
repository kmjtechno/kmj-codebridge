import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import {
  buildRelativeDependencyGraph,
  extractLexicalSymbols,
  GraphMetadataCache,
  graphContentMatch,
  graphQueryTerms,
  graphTermScore,
  findIdentifierLocations,
  languageForExtension,
  REPO_INTELLIGENCE_ADAPTER,
  selectGraphFiles,
} from "./repo-intelligence.js";
export const MAX_FILE_BYTES = 262144;
export const MAX_LARGE_EDIT_BYTES = 2 * 1024 * 1024;
export const MAX_RANGE_INSPECTION_BYTES = 32 * 1024 * 1024;
const MAX_RANGE_CONTENT_CHARS = 32768;
export const hash = (text) => createHash("sha256").update(text).digest("hex");
// Always-protected names: dotfile credential stores, SSH identities and key
// material, whatever the rest of the name says.
const deniedAlways =
  /(^\.env($|\.)|^\.git$|^\.ssh$|^\.aws$|^\.azure$|^\.kube$|^\.npmrc$|^\.netrc$|^id_(rsa|ed25519)|\.(pem|key|p12|pfx|keystore)$)/i;
// A credential-like word remains protected even in a source-code extension.
// Only narrowly reviewed source identifiers with known non-credential meaning
// are exempt. Never infer that .ts, .js, .py or other extensions mean a file
// is safe: githubtoken.ts and credentialStore.js can still hold credentials.
// Filename-based protection is defense-in-depth, not a secret-content proof.
const sensitiveWord = /credential|secret|token/i;
const sensitiveSegment = /^(credentials?|secrets?|tokens?)$/i;
const safeSourceIdentifiers =
  /^(?:tst_)?designtokens?$|^tokeniz(?:er|ers|ation|ations|ing)$|^secretmanagerclient$/i;
const safeSourceExtensions = new Set([
  ".c",
  ".cc",
  ".cpp",
  ".cxx",
  ".h",
  ".hh",
  ".hpp",
  ".hxx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".kt",
  ".cs",
  ".swift",
  ".rb",
  ".php",
  ".css",
  ".scss",
  ".qml",
]);
export function isDeniedName(name) {
  if (deniedAlways.test(name)) return true;
  if (!sensitiveWord.test(name)) return false;
  if (name.split(/[._\- ]+/).some((part) => sensitiveSegment.test(part)))
    return true;
  const extension = path.extname(name).toLowerCase();
  const stem = name.slice(0, name.length - extension.length);
  return !(
    safeSourceExtensions.has(extension) && safeSourceIdentifiers.test(stem)
  );
}
const denied = { test: isDeniedName };
const skipped = new Set([
  "node_modules",
  "vendor",
  "dist",
  "build",
  ".venv",
  ".superpowers",
]);
const decoder = new TextDecoder("utf-8", { fatal: true });
export class ProjectFiles {
  #graphMetadata = new GraphMetadataCache();

  constructor(root) {
    if (!path.isAbsolute(root)) fail("ROOT_MUST_BE_ABSOLUTE");
    this.root = fs.realpathSync(root);
    if (!fs.statSync(this.root).isDirectory()) fail("INVALID_ROOT");
  }
  resolve(relative, allowMissing = false) {
    if (
      typeof relative !== "string" ||
      !relative ||
      relative.length > 1024 ||
      path.isAbsolute(relative) ||
      /[\\:\x00-\x1f]/.test(relative)
    )
      fail("INVALID_PATH");
    const parts = relative.split("/");
    if (
      parts.some(
        (p) =>
          !p ||
          p === "." ||
          p === ".." ||
          /[. ]$/.test(p) ||
          /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(p),
      )
    )
      fail("INVALID_PATH");
    if (parts.some((p) => denied.test(p))) fail("PATH_DENIED");
    let current = this.root;
    for (let i = 0; i < parts.length; i++) {
      current = path.join(current, parts[i]);
      let st;
      try {
        st = fs.lstatSync(current);
      } catch (e) {
        if (e.code === "ENOENT" && allowMissing && i === parts.length - 1)
          return current;
        fail("FILE_NOT_FOUND");
      }
      if (st.isSymbolicLink()) fail("SYMLINK_DENIED");
      if (i < parts.length - 1 && !st.isDirectory()) fail("INVALID_PATH");
      if (i === parts.length - 1 && (!st.isFile() || st.nlink !== 1))
        fail(st.nlink > 1 ? "HARDLINK_DENIED" : "NOT_REGULAR_FILE");
    }
    return current;
  }
  list(relative = "") {
    if (typeof relative !== "string" || relative.length > 1024)
      fail("INVALID_PATH");
    let dir = this.root;
    if (relative) {
      if (path.isAbsolute(relative) || /[\\:\x00-\x1f]/.test(relative))
        fail("INVALID_PATH");
      const parts = relative.split("/");
      if (
        parts.some(
          (p) =>
            !p || p === "." || p === ".." || /[. ]$/.test(p) || denied.test(p),
        )
      )
        fail("INVALID_PATH");
      for (const part of parts) {
        dir = path.join(dir, part);
        let st;
        try {
          st = fs.lstatSync(dir);
        } catch {
          fail("FILE_NOT_FOUND");
        }
        if (st.isSymbolicLink() || !st.isDirectory()) fail("INVALID_PATH");
      }
    }
    const entries = [];
    let truncated = false;
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (
        denied.test(item.name) ||
        skipped.has(item.name) ||
        item.isSymbolicLink() ||
        item.name.startsWith(".codebridge-")
      )
        continue;
      if (entries.length >= 500) {
        truncated = true;
        break;
      }
      entries.push({
        name: item.name,
        type: item.isDirectory()
          ? "directory"
          : item.isFile()
            ? "file"
            : "other",
      });
    }
    return { path: relative, entries, truncated };
  }
  tree(relative = "", maxDepth = 3, maxEntries = 100) {
    if (
      !Number.isInteger(maxDepth) ||
      maxDepth < 0 ||
      maxDepth > 5 ||
      !Number.isInteger(maxEntries) ||
      maxEntries < 1 ||
      maxEntries > 200
    )
      fail("INVALID_TREE_LIMIT");
    const entries = [];
    let truncated = false;
    const walk = (dir, depth) => {
      const listing = this.list(dir);
      for (const entry of listing.entries) {
        if (entries.length >= maxEntries) {
          truncated = true;
          return;
        }
        if (entry.type === "other") continue;
        const relativePath = dir ? `${dir}/${entry.name}` : entry.name;
        entries.push({ path: relativePath, type: entry.type, depth });
        if (entry.type === "directory" && depth < maxDepth) {
          walk(relativePath, depth + 1);
          if (entries.length >= maxEntries) {
            truncated = true;
            return;
          }
        }
      }
      if (listing.truncated) truncated = true;
    };
    walk(relative, 0);
    return { path: relative, entries, truncated, maxDepth, maxEntries };
  }
  integrityManifest(relative = "", maxDepth = 2, maxFiles = 40) {
    if (
      !Number.isInteger(maxDepth) ||
      maxDepth < 0 ||
      maxDepth > 5 ||
      !Number.isInteger(maxFiles) ||
      maxFiles < 1 ||
      maxFiles > 60
    )
      fail("INVALID_MANIFEST_LIMIT");

    // Share the ordinary project explorer's denylist and no-symlink policy.
    // Collect at most 200 paths; never recurse into excluded build caches,
    // credentials, node_modules, or outside the approved project root.
    const walk = this.tree(relative, maxDepth, 200);
    const entries = [];
    let bytesHashed = 0;
    let truncated = walk.truncated;
    for (const item of walk.entries) {
      if (item.type !== "file") continue;
      if (entries.length >= maxFiles) {
        truncated = true;
        break;
      }
      this.assertCommanderPath(item.path);
      const info = this.fileInfo(item.path);
      // All returned digests are from the same guarded ProjectFiles.read
      // path as ordinary MCP reads. Never return source content.
      if (info.bytes > MAX_FILE_BYTES || bytesHashed + info.bytes > 1048576) {
        entries.push({
          path: item.path,
          bytes: info.bytes,
          status: "too_large",
          sha256: null,
        });
        continue;
      }
      try {
        const read = this.read(item.path);
        entries.push({
          path: item.path,
          bytes: read.bytes,
          status: "hashed",
          sha256: read.sha256,
        });
        bytesHashed += read.bytes;
      } catch (error) {
        if (
          error?.message !== "BINARY_FILE" &&
          error?.message !== "FILE_TOO_LARGE"
        )
          throw error;
        entries.push({
          path: item.path,
          bytes: info.bytes,
          status: "non_text",
          sha256: null,
        });
      }
    }

    // This digest represents the bounded *manifest*, not the whole project
    // when traversal is truncated. It is neither a Git commit nor an
    // attestation that all files were tested or unchanged.
    const snapshotSha256 = hash(
      JSON.stringify({ path: relative, entries, truncated }),
    );
    return {
      path: relative,
      entries,
      files: entries.length,
      bytesHashed,
      truncated,
      snapshotSha256,
      coverage: truncated ? "partial" : "bounded",
    };
  }
  fileInfo(relative) {
    const target = this.resolve(relative);
    const fd = fs.openSync(
      target,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
    );
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.nlink !== 1)
        fail(st.nlink > 1 ? "HARDLINK_DENIED" : "NOT_REGULAR_FILE");
      return {
        path: relative,
        type: "file",
        bytes: st.size,
        modifiedAt: st.mtime.toISOString(),
      };
    } finally {
      fs.closeSync(fd);
    }
  }
  assertCommanderPath(relative) {
    if (
      typeof relative !== "string" ||
      relative
        .split("/")
        .some((part) => skipped.has(part) || part.startsWith(".codebridge-"))
    )
      fail("PATH_DENIED");
  }
  createDirectory(relative) {
    this.assertCommanderPath(relative);
    const target = this.resolve(relative, true);
    try {
      fs.mkdirSync(target, { mode: 0o700 });
    } catch (error) {
      if (error.code === "EEXIST") fail("DIRECTORY_EXISTS");
      throw error;
    }
    return { path: relative, created: true };
  }
  moveFile(from, to, expectedHash) {
    if (from === to) fail("INVALID_MOVE");
    this.assertCommanderPath(from);
    this.assertCommanderPath(to);
    if (
      typeof expectedHash !== "string" ||
      !/^[a-f0-9]{64}$/.test(expectedHash)
    )
      fail("INVALID_HASH");
    const source = this.resolve(from);
    const destination = this.resolve(to, true);
    const sourceFd = fs.openSync(
      source,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
    );
    let copied = false;
    let removed = false;
    try {
      const stat = fs.fstatSync(sourceFd);
      if (!stat.isFile() || stat.nlink !== 1)
        fail(stat.nlink > 1 ? "HARDLINK_DENIED" : "NOT_REGULAR_FILE");
      if (stat.size > MAX_FILE_BYTES) fail("FILE_TOO_LARGE");
      const contents = Buffer.alloc(stat.size);
      const count = fs.readSync(sourceFd, contents, 0, contents.length, 0);
      if (count !== stat.size || hash(contents) !== expectedHash)
        fail("CONTENT_CONFLICT");

      // wx gives exclusive creation: an existing destination is NEVER replaced.
      const destinationFd = fs.openSync(destination, "wx", 0o600);
      copied = true;
      try {
        fs.writeFileSync(destinationFd, contents);
        fs.fsyncSync(destinationFd);
      } finally {
        fs.closeSync(destinationFd);
      }

      // Refuse to remove the source after a replacement or concurrent edit.
      const current = fs.lstatSync(source);
      const sourceNow = fs.fstatSync(sourceFd);
      if (
        !current.isFile() ||
        current.isSymbolicLink() ||
        current.nlink !== 1 ||
        current.dev !== stat.dev ||
        current.ino !== stat.ino ||
        sourceNow.size !== stat.size
      )
        fail("CONTENT_CONFLICT");
      const verified = Buffer.alloc(stat.size);
      const n = fs.readSync(sourceFd, verified, 0, verified.length, 0);
      if (n !== stat.size || hash(verified) !== expectedHash)
        fail("CONTENT_CONFLICT");

      const copiedFd = fs.openSync(
        destination,
        fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
      );
      try {
        const copyStat = fs.fstatSync(copiedFd);
        if (copyStat.size > MAX_FILE_BYTES) fail("FILE_TOO_LARGE");
        const copy = Buffer.alloc(copyStat.size);
        const bytes = fs.readSync(copiedFd, copy, 0, copy.length, 0);
        if (
          !copyStat.isFile() ||
          copyStat.nlink !== 1 ||
          bytes !== stat.size ||
          hash(copy) !== expectedHash
        )
          fail("COPY_INTEGRITY_FAILED");
      } finally {
        fs.closeSync(copiedFd);
      }

      fs.unlinkSync(source);
      removed = true;
      return { from, to, sha256: expectedHash, bytes: stat.size, moved: true };
    } catch (error) {
      // On an incomplete move, only clean up bytes still matching our copy.
      // Do not delete a destination subsequently modified by another writer.
      if (copied && !removed) {
        try {
          const dst = fs.lstatSync(destination);
          if (dst.isFile() && !dst.isSymbolicLink() && dst.nlink === 1) {
            const bytes = fs.readFileSync(destination);
            if (hash(bytes) === expectedHash) fs.unlinkSync(destination);
          }
        } catch {}
      }
      if (error.code === "EEXIST") fail("DESTINATION_EXISTS");
      throw error;
    } finally {
      fs.closeSync(sourceFd);
    }
  }
  copyFile(from, to, expectedHash) {
    if (from === to) fail("INVALID_COPY");
    this.assertCommanderPath(from);
    this.assertCommanderPath(to);
    if (
      typeof expectedHash !== "string" ||
      !/^[a-f0-9]{64}$/.test(expectedHash)
    )
      fail("INVALID_HASH");

    const source = this.resolve(from);
    const destination = this.resolve(to, true);
    const sourceFd = fs.openSync(
      source,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
    );
    let created = false;
    try {
      const st = fs.fstatSync(sourceFd);
      if (!st.isFile() || st.nlink !== 1)
        fail(st.nlink > 1 ? "HARDLINK_DENIED" : "NOT_REGULAR_FILE");
      if (st.size > MAX_FILE_BYTES) fail("FILE_TOO_LARGE");
      const bytes = Buffer.alloc(st.size);
      if (fs.readSync(sourceFd, bytes, 0, st.size, 0) !== st.size)
        fail("CONTENT_CONFLICT");
      if (hash(bytes) !== expectedHash) fail("CONTENT_CONFLICT");

      // Exclusive create: no destination overwrite, including symlinks.
      const destinationFd = fs.openSync(destination, "wx", 0o600);
      created = true;
      try {
        fs.writeFileSync(destinationFd, bytes);
        fs.fsyncSync(destinationFd);
      } finally {
        fs.closeSync(destinationFd);
      }

      // Reopen the copy without following links; verify its full contents.
      const destinationCheck = fs.openSync(
        destination,
        fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
      );
      try {
        const actual = fs.fstatSync(destinationCheck);
        if (
          !actual.isFile() ||
          actual.nlink !== 1 ||
          actual.size !== bytes.length
        )
          fail("COPY_INTEGRITY_FAILED");
        const verified = Buffer.alloc(actual.size);
        if (
          fs.readSync(destinationCheck, verified, 0, verified.length, 0) !==
            verified.length ||
          hash(verified) !== expectedHash
        )
          fail("COPY_INTEGRITY_FAILED");
      } finally {
        fs.closeSync(destinationCheck);
      }
      return {
        from,
        to,
        sha256: expectedHash,
        bytes: bytes.length,
        copied: true,
      };
    } catch (error) {
      if (created) {
        try {
          const current = fs.lstatSync(destination);
          if (
            current.isFile() &&
            !current.isSymbolicLink() &&
            current.nlink === 1
          ) {
            const bytes = fs.readFileSync(destination);
            if (hash(bytes) === expectedHash) fs.unlinkSync(destination);
          }
        } catch {}
      }
      if (error.code === "EEXIST") fail("DESTINATION_EXISTS");
      throw error;
    } finally {
      fs.closeSync(sourceFd);
    }
  }
  read(relative, { includeHash = true } = {}) {
    const target = this.resolve(relative);
    const fd = fs.openSync(
      target,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
    );
    try {
      const st = fs.fstatSync(fd, { bigint: true });
      if (!st.isFile() || st.nlink !== 1n) fail("NOT_REGULAR_FILE");
      if (st.size > BigInt(MAX_FILE_BYTES)) fail("FILE_TOO_LARGE");
      const size = Number(st.size);
      // Keep the small allocation, but read through EOF (or the sentinel
      // byte). A short read alone does not establish EOF or stable content.
      const buf = Buffer.alloc(size + 1);
      let n = 0;
      while (n < buf.length) {
        const read = fs.readSync(fd, buf, n, buf.length - n, n);
        if (read === 0) break;
        n += read;
      }
      const after = fs.fstatSync(fd, { bigint: true });
      if (n > MAX_FILE_BYTES || after.size > BigInt(MAX_FILE_BYTES))
        fail("FILE_TOO_LARGE");
      if (
        n !== size ||
        !after.isFile() ||
        after.nlink !== 1n ||
        after.dev !== st.dev ||
        after.ino !== st.ino ||
        after.size !== st.size ||
        after.mtimeNs !== st.mtimeNs ||
        after.ctimeNs !== st.ctimeNs
      )
        fail("CONTENT_CONFLICT");
      const bytes = buf.subarray(0, n);
      if (bytes.includes(0)) fail("BINARY_FILE");
      let content;
      try {
        content = decoder.decode(bytes);
      } catch {
        fail("BINARY_FILE");
      }
      return {
        path: relative,
        content,
        sha256: includeHash ? hash(bytes) : null,
        bytes: n,
      };
    } finally {
      fs.closeSync(fd);
    }
  }
  // Restricted large-file lane: unlike read(), returns full content ONLY to
  // the agent process. MCP exposes hashes and bounded, redacted line slices.
  // The existing 256 KiB full-file read/write limit remains untouched.
  readForLargeEdit(relative) {
    const target = this.resolve(relative);
    const fd = fs.openSync(
      target,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
    );
    try {
      const before = fs.fstatSync(fd);
      if (!before.isFile() || before.nlink !== 1) fail("NOT_REGULAR_FILE");
      if (before.size > MAX_LARGE_EDIT_BYTES) fail("FILE_TOO_LARGE");
      const bytes = Buffer.alloc(before.size);
      let offset = 0;
      while (offset < bytes.length) {
        const read = fs.readSync(
          fd,
          bytes,
          offset,
          bytes.length - offset,
          offset,
        );
        if (read < 1) fail("CONTENT_CONFLICT");
        offset += read;
      }
      const after = fs.fstatSync(fd);
      if (
        after.dev !== before.dev ||
        after.ino !== before.ino ||
        after.size !== before.size ||
        after.mtimeMs !== before.mtimeMs ||
        after.ctimeMs !== before.ctimeMs
      )
        fail("CONTENT_CONFLICT");
      if (bytes.includes(0)) fail("BINARY_FILE");
      let content;
      try {
        content = decoder.decode(bytes);
      } catch {
        fail("BINARY_FILE");
      }
      return {
        path: relative,
        content,
        sha256: hash(bytes),
        bytes: bytes.length,
      };
    } finally {
      fs.closeSync(fd);
    }
  }
  inspectLarge(relative) {
    const { path: filePath, sha256, bytes } = this.readForLargeEdit(relative);
    return { path: filePath, sha256, bytes, contentReturned: false };
  }
  readLargeRange(relative, startLine = 1, maxLines = 60) {
    if (
      !Number.isInteger(startLine) ||
      startLine < 1 ||
      !Number.isInteger(maxLines) ||
      maxLines < 1 ||
      maxLines > 100
    )
      fail("INVALID_RANGE");
    const file = this.readForLargeEdit(relative);
    const lines = file.content.split("\n");
    const start = Math.min(startLine - 1, lines.length);
    const end = Math.min(start + maxLines, lines.length);
    const content = lines.slice(start, end).join("\n");
    if (content.length > 8192) fail("RANGE_TOO_LARGE");
    return {
      path: relative,
      sha256: file.sha256,
      bytes: file.bytes,
      startLine,
      endLine: end,
      totalLines: lines.length,
      hasMore: end < lines.length,
      content,
    };
  }
  editLarge(relative, oldText, newText, expectedHash, allowChange) {
    if (
      typeof oldText !== "string" ||
      oldText.length < 1 ||
      typeof newText !== "string" ||
      oldText.includes("\0") ||
      newText.includes("\0") ||
      Buffer.byteLength(oldText) > 65536 ||
      Buffer.byteLength(newText) > 65536 ||
      typeof allowChange !== "function"
    )
      fail("INVALID_CONTENT");
    const before = this.readForLargeEdit(relative);
    if (before.sha256 !== expectedHash) fail("CONTENT_CONFLICT");
    const first = before.content.indexOf(oldText);
    if (first < 0) fail("EDIT_TEXT_NOT_FOUND");
    if (before.content.indexOf(oldText, first + oldText.length) !== -1)
      fail("EDIT_TEXT_AMBIGUOUS");
    const content =
      before.content.slice(0, first) +
      newText +
      before.content.slice(first + oldText.length);
    if (Buffer.byteLength(content) > MAX_LARGE_EDIT_BYTES)
      fail("FILE_TOO_LARGE");
    if (!allowChange(before.content, content))
      fail("SENSITIVE_CONTENT_PROTECTED");
    const target = this.resolve(relative);
    const original = fs.statSync(target);
    const tmp = path.join(
      path.dirname(target),
      `.codebridge-${randomUUID()}.large`,
    );
    try {
      const fd = fs.openSync(tmp, "wx", original.mode & 0o777);
      try {
        fs.writeFileSync(fd, content);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      // Fail closed if another writer changed the original while staging.
      if (this.readForLargeEdit(relative).sha256 !== expectedHash)
        fail("CONTENT_CONFLICT");
      fs.renameSync(tmp, target);
      return {
        path: relative,
        previous_sha256: expectedHash,
        sha256: hash(content),
        bytes: Buffer.byteLength(content),
        changed: content !== before.content,
      };
    } finally {
      try {
        fs.unlinkSync(tmp);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
  }
  readTail(relative, maxLines = 40) {
    if (!Number.isInteger(maxLines) || maxLines < 1 || maxLines > 200)
      fail("INVALID_TAIL_LIMIT");
    // A bounded tail on a large source file is read-only inspection, not a
    // privileged full-file read. Reuse the same guarded streaming UTF-8
    // range/digest implementation as read_file_range; no symlink/ACL bypass.
    if (this.fileInfo(relative).bytes > MAX_FILE_BYTES) {
      const first = this.readLargeInspectionRange(relative, 1, 1);
      const requestedStart = Math.max(1, first.totalLines - maxLines + 1);
      const last = this.readLargeInspectionRange(
        relative,
        requestedStart,
        maxLines,
      );
      if (
        first.sha256 !== last.sha256 ||
        first.bytes !== last.bytes ||
        first.totalLines !== last.totalLines
      )
        fail("CONTENT_CONFLICT");
      // Never return half a UTF-8 code point or an oversized partial line.
      // Preserve only complete returned lines in the existing 8192-byte cap.
      const lines = last.returnedLineNumbers.length
        ? last.content.split("\n")
        : [];
      let start = lines.length;
      let used = 0;
      for (let i = lines.length - 1; i >= 0; i--) {
        const cost =
          Buffer.byteLength(lines[i], "utf8") + (start < lines.length ? 1 : 0);
        if (used + cost > 8192) break;
        start = i;
        used += cost;
      }
      const lineNumbers = last.returnedLineNumbers.slice(start);
      return {
        path: relative,
        content: lines.slice(start).join("\n"),
        sha256: last.sha256,
        bytes: last.bytes,
        startLine: lineNumbers[0] ?? requestedStart,
        totalLines: last.totalLines,
        linesReturned: lineNumbers.length,
        contentTruncated:
          last.contentTruncated ||
          lineNumbers.length <
            Math.min(maxLines, last.totalLines - requestedStart + 1),
        inspectionOnly: true,
      };
    }
    // Preserve the existing small-file read behavior and 256 KiB full-file
    // read/write boundary. Large-file inspection is strictly read-only.
    const file = this.read(relative);
    const lines = file.content.split("\n");
    const first = Math.max(0, lines.length - maxLines);
    const selected = lines.slice(first).join("\n");
    // Bound caller-visible content even if one line is extremely long.
    // Gateway redacts recognized secret bindings before delivery.
    const contentTruncated = selected.length > 8192;
    return {
      path: relative,
      content: contentTruncated ? selected.slice(-8192) : selected,
      sha256: file.sha256,
      bytes: file.bytes,
      startLine: first + 1,
      totalLines: lines.length,
      linesReturned: lines.length - first,
      contentTruncated,
    };
  }
  // Larger inspection is read-only. Stream the whole bounded file to obtain
  // its raw digest and line count, but never return a partial oversized line.
  // The caller still applies the ordinary content redactor.
  readLargeInspectionRange(relative, startLine, maxLines) {
    const target = this.resolve(relative);
    const fd = fs.openSync(
      target,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
    );
    try {
      const before = fs.fstatSync(fd, { bigint: true });
      const same = (stat) =>
        stat.isFile() &&
        stat.nlink === 1n &&
        stat.dev === before.dev &&
        stat.ino === before.ino &&
        stat.size === before.size &&
        stat.mtimeNs === before.mtimeNs &&
        stat.ctimeNs === before.ctimeNs;
      if (!same(before) || !same(fs.lstatSync(target, { bigint: true })))
        fail("CONTENT_CONFLICT");
      if (before.size > BigInt(MAX_RANGE_INSPECTION_BYTES))
        fail("FILE_TOO_LARGE");

      const utf8 = new TextDecoder("utf-8", { fatal: true });
      const digest = createHash("sha256");
      const buffer = Buffer.alloc(64 * 1024);
      const selected = [];
      const returnedLineNumbers = [];
      let line = 1;
      let pending = "";
      let oversized = false;
      let returnedChars = 0;
      let omittedLines = 0;
      let bytesRead = 0;
      const inRange = () => line >= startLine && line - startLine < maxLines;
      const add = (part) => {
        if (!inRange() || oversized) return;
        if (pending.length + part.length > MAX_RANGE_CONTENT_CHARS) {
          pending = "";
          oversized = true;
        } else {
          pending += part;
        }
      };
      const finishLine = () => {
        if (inRange()) {
          const cost = pending.length + (selected.length ? 1 : 0);
          if (oversized || returnedChars + cost > MAX_RANGE_CONTENT_CHARS) {
            omittedLines += 1;
          } else {
            selected.push(pending);
            returnedLineNumbers.push(line);
            returnedChars += cost;
          }
        }
        pending = "";
        oversized = false;
        line += 1;
      };
      const consume = (text) => {
        const parts = text.split("\n");
        for (let i = 0; i < parts.length; i++) {
          add(parts[i]);
          if (i + 1 < parts.length) finishLine();
        }
      };
      const size = Number(before.size);
      while (bytesRead < size) {
        const count = fs.readSync(
          fd,
          buffer,
          0,
          Math.min(buffer.length, size - bytesRead),
          bytesRead,
        );
        if (count < 1) fail("CONTENT_CONFLICT");
        const bytes = buffer.subarray(0, count);
        if (bytes.includes(0)) fail("BINARY_FILE");
        digest.update(bytes);
        let text;
        try {
          text = utf8.decode(bytes, { stream: true });
        } catch {
          fail("BINARY_FILE");
        }
        consume(text);
        bytesRead += count;
      }
      try {
        consume(utf8.decode());
      } catch {
        fail("BINARY_FILE");
      }
      finishLine();
      const totalLines = line - 1;
      if (
        this.resolve(relative) !== target ||
        !same(fs.fstatSync(fd, { bigint: true })) ||
        !same(fs.lstatSync(target, { bigint: true }))
      )
        fail("CONTENT_CONFLICT");
      const endLine = Math.min(
        Math.min(startLine - 1, totalLines) + maxLines,
        totalLines,
      );
      return {
        path: relative,
        content: selected.join("\n"),
        sha256: digest.digest("hex"),
        bytes: bytesRead,
        startLine,
        endLine,
        totalLines,
        hasMore: endLine < totalLines,
        contentTruncated: omittedLines > 0,
        omittedLines,
        linesReturned: selected.length,
        returnedLineNumbers,
        inspectionOnly: true,
      };
    } finally {
      fs.closeSync(fd);
    }
  }
  readRange(relative, startLine = 1, maxLines = 200) {
    if (
      !Number.isInteger(startLine) ||
      startLine < 1 ||
      !Number.isInteger(maxLines) ||
      maxLines < 1 ||
      maxLines > 500
    )
      fail("INVALID_RANGE");
    if (this.fileInfo(relative).bytes > MAX_FILE_BYTES)
      return this.readLargeInspectionRange(relative, startLine, maxLines);
    const file = this.read(relative);
    const lines = file.content.split("\n");
    const start = Math.min(startLine - 1, lines.length);
    const end = Math.min(start + maxLines, lines.length);
    return {
      path: relative,
      content: lines.slice(start, end).join("\n"),
      sha256: file.sha256,
      bytes: file.bytes,
      startLine,
      endLine: end,
      totalLines: lines.length,
      hasMore: end < lines.length,
    };
  }
  preview(relative, content, expectedHash) {
    if (typeof content !== "string" || content.includes("\0"))
      fail("INVALID_CONTENT");
    if (Buffer.byteLength(content) > MAX_FILE_BYTES) fail("FILE_TOO_LARGE");
    const target = this.resolve(relative, true);
    const exists = fs.existsSync(target);
    const before = exists ? this.read(relative) : null;
    if ((before?.sha256 ?? null) !== expectedHash) fail("CONTENT_CONFLICT");
    return {
      path: relative,
      previous_sha256: before?.sha256 ?? null,
      sha256: hash(content),
      changed: before?.content !== content,
      bytes: Buffer.byteLength(content),
    };
  }
  write(relative, content, expectedHash) {
    const preview = this.preview(relative, content, expectedHash);
    const target = this.resolve(relative, true);
    const tmp = path.join(
      path.dirname(target),
      `.codebridge-${randomUUID()}.tmp`,
    );
    const mode = fs.existsSync(target)
      ? fs.statSync(target).mode & 0o777
      : 0o600;
    try {
      const fd = fs.openSync(tmp, "wx", mode);
      try {
        fs.writeFileSync(fd, content);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      this.preview(relative, content, expectedHash);
      fs.renameSync(tmp, target);
      return preview;
    } finally {
      try {
        fs.unlinkSync(tmp);
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
    }
  }
  edit(relative, oldText, newText, expectedHash) {
    if (
      typeof oldText !== "string" ||
      !oldText ||
      typeof newText !== "string" ||
      oldText.includes("\0") ||
      newText.includes("\0") ||
      Buffer.byteLength(oldText) > 65536 ||
      Buffer.byteLength(newText) > 65536
    )
      fail("INVALID_CONTENT");
    const before = this.read(relative);
    if (before.sha256 !== expectedHash) fail("CONTENT_CONFLICT");
    const first = before.content.indexOf(oldText);
    if (first < 0) fail("EDIT_TEXT_NOT_FOUND");
    if (before.content.indexOf(oldText, first + oldText.length) >= 0)
      fail("EDIT_TEXT_AMBIGUOUS");
    const content =
      before.content.slice(0, first) +
      newText +
      before.content.slice(first + oldText.length);
    return this.write(relative, content, expectedHash);
  }
  writeBatch(changes) {
    if (!Array.isArray(changes) || changes.length < 1 || changes.length > 50)
      fail("INVALID_BATCH");
    const seen = new Set();
    const staged = [];
    try {
      for (const change of changes) {
        if (
          !change ||
          typeof change.path !== "string" ||
          typeof change.content !== "string" ||
          !Object.hasOwn(change, "expectedHash")
        )
          fail("INVALID_BATCH");
        if (seen.has(change.path)) fail("DUPLICATE_PATH");
        seen.add(change.path);
        const preview = this.preview(
          change.path,
          change.content,
          change.expectedHash,
        );
        const target = this.resolve(change.path, true);
        const mode = fs.existsSync(target)
          ? fs.statSync(target).mode & 0o777
          : 0o600;
        const tmp = path.join(
          path.dirname(target),
          `.codebridge-${randomUUID()}.batch`,
        );
        const fd = fs.openSync(tmp, "wx", mode);
        try {
          fs.writeFileSync(fd, change.content);
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        staged.push({ change, preview, target, tmp });
      }

      for (const item of staged)
        this.preview(
          item.change.path,
          item.change.content,
          item.change.expectedHash,
        );

      const backups = [];
      try {
        for (const item of staged) {
          let backup = null;
          if (fs.existsSync(item.target)) {
            backup = path.join(
              path.dirname(item.target),
              `.codebridge-${randomUUID()}.backup`,
            );
            fs.renameSync(item.target, backup);
          }
          backups.push({ target: item.target, backup });
          fs.renameSync(item.tmp, item.target);
        }
      } catch (error) {
        for (let i = backups.length - 1; i >= 0; i--) {
          const { target, backup } = backups[i];
          try {
            if (fs.existsSync(target)) fs.unlinkSync(target);
          } catch {}
          if (backup) {
            try {
              fs.renameSync(backup, target);
            } catch {}
          }
        }
        throw error;
      }

      for (const { backup } of backups) {
        if (!backup) continue;
        try {
          fs.unlinkSync(backup);
        } catch {}
      }

      return {
        changed: staged.map(({ preview }) => preview),
        count: staged.length,
      };
    } finally {
      for (const { tmp } of staged) {
        try {
          fs.unlinkSync(tmp);
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      }
    }
  }
  repoIntelligence(
    identifier,
    operation = "both",
    maxFiles = 80,
    maxResults = 200,
  ) {
    if (
      typeof identifier !== "string" ||
      !/^[A-Za-z_$][A-Za-z0-9_$]{0,79}$/.test(identifier) ||
      !["definitions", "references", "both"].includes(operation) ||
      !Number.isInteger(maxFiles) ||
      maxFiles < 1 ||
      maxFiles > 200 ||
      !Number.isInteger(maxResults) ||
      maxResults < 1 ||
      maxResults > 500
    )
      fail("INVALID_REPO_INTELLIGENCE");

    const files = [];
    let visitedEntries = 0;
    let scannedBytes = 0;
    let resultCount = 0;
    let truncated = false;

    const walk = (dir, depth) => {
      if (
        depth > 12 ||
        truncated ||
        files.length >= maxFiles ||
        resultCount >= maxResults
      ) {
        truncated = true;
        return;
      }
      let entries;
      try {
        entries = fs.readdirSync(path.join(this.root, dir), {
          withFileTypes: true,
        });
      } catch {
        return;
      }
      for (const item of entries) {
        if (++visitedEntries > 4000 || scannedBytes >= 16 * 1024 * 1024) {
          truncated = true;
          return;
        }
        if (
          denied.test(item.name) ||
          skipped.has(item.name) ||
          item.isSymbolicLink() ||
          item.name.startsWith(".codebridge-")
        )
          continue;
        const relative = dir ? `${dir}/${item.name}` : item.name;
        if (item.isDirectory()) {
          walk(relative, depth + 1);
          if (truncated) return;
          continue;
        }
        if (!item.isFile()) continue;

        const language = languageForExtension(path.extname(item.name));
        if (!language) continue;
        let file;
        try {
          file = this.read(relative, { includeHash: false });
        } catch {
          continue;
        }
        scannedBytes += file.bytes;

        // Most files cannot contain the requested symbol. Avoid expensive
        // per-line regular expressions on those files, without skipping reads
        // or weakening path authorization.
        if (!file.content.includes(identifier)) continue;
        const allSymbols = extractLexicalSymbols(file.content, 1, identifier);
        const definitions = operation === "references" ? [] : allSymbols;
        const definitionLines = new Set(
          allSymbols.map((symbol) => symbol.line),
        );
        const remaining = Math.max(
          0,
          maxResults - resultCount - definitions.length,
        );
        const references =
          operation === "definitions" || remaining === 0
            ? []
            : findIdentifierLocations(file.content, identifier, remaining).map(
                (location) => ({
                  ...location,
                  isDefinition: definitionLines.has(location.line),
                }),
              );

        const count = definitions.length + references.length;
        if (!count) continue;
        resultCount += count;
        files.push({
          path: relative,
          language,
          definitions,
          references,
        });
        if (files.length >= maxFiles || resultCount >= maxResults) {
          truncated = true;
          return;
        }
      }
    };
    walk("", 0);

    return {
      adapter: REPO_INTELLIGENCE_ADAPTER,
      fallback: true,
      identifier,
      operation,
      files,
      fileCount: files.length,
      resultCount,
      visitedEntries,
      scannedBytes,
      truncated,
    };
  }
  repoMap(
    query = "",
    maxFiles = 80,
    maxSymbolsPerFile = 12,
    pathPrefix = "",
    pageOffset = 0,
    expectedInventoryDigest = null,
  ) {
    if (
      typeof query !== "string" ||
      query.length > 120 ||
      !Number.isInteger(maxFiles) ||
      maxFiles < 1 ||
      maxFiles > 200 ||
      !Number.isInteger(maxSymbolsPerFile) ||
      maxSymbolsPerFile < 1 ||
      maxSymbolsPerFile > 50 ||
      typeof pathPrefix !== "string" ||
      pathPrefix.length > 120 ||
      !Number.isSafeInteger(pageOffset) ||
      pageOffset < 0 ||
      pageOffset > 999 ||
      (expectedInventoryDigest !== null &&
        (typeof expectedInventoryDigest !== "string" ||
          !/^[a-f0-9]{64}$/.test(expectedInventoryDigest))) ||
      (pageOffset !== 0 && expectedInventoryDigest === null)
    )
      fail("INVALID_REPO_MAP");
    // Scope before traversing or hashing. Reuse the policy-checked list
    // boundary to reject traversal, symlink directories and denied names.
    // Unlike a ranking query, pathPrefix is a strict subtree restriction.
    if (pathPrefix !== "") {
      // A manually supplied subtree must not re-enter paths skipped by
      // the normal walker, including nested generated state directories.
      if (
        pathPrefix
          .split("/")
          .some(
            (segment) =>
              skipped.has(segment) || segment.startsWith(".codebridge-"),
          )
      )
        fail("INVALID_PATH");
      this.list(pathPrefix);
    }

    const manifests = new Set([
      "package.json",
      "composer.json",
      "pyproject.toml",
      "Cargo.toml",
      "go.mod",
      "pom.xml",
      "build.gradle",
      "build.gradle.kts",
      "Dockerfile",
      "Makefile",
      "README.md",
      "tsconfig.json",
    ]);
    const q = query.trim().toLowerCase();
    const terms = graphQueryTerms(query);
    const candidates = [];
    let visited = 0;
    let scannedBytes = 0;
    let truncated = false;
    let incomplete = false;

    const walk = (dir, depth) => {
      if (depth > 12 || truncated) {
        truncated = true;
        return;
      }
      let entries;
      try {
        entries = fs.readdirSync(path.join(this.root, dir), {
          withFileTypes: true,
        });
      } catch {
        incomplete = true;
        return;
      }
      for (const item of entries) {
        if (++visited > 4000 || scannedBytes >= 16 * 1024 * 1024) {
          truncated = true;
          return;
        }
        if (
          denied.test(item.name) ||
          skipped.has(item.name) ||
          item.isSymbolicLink() ||
          item.name.startsWith(".codebridge-")
        )
          continue;
        const rel = dir ? `${dir}/${item.name}` : item.name;
        if (item.isDirectory()) {
          walk(rel, depth + 1);
          if (truncated) return;
          continue;
        }
        if (!item.isFile()) continue;

        const ext = path.extname(item.name).toLowerCase();
        const language = languageForExtension(ext);
        const manifest = manifests.has(item.name);
        if (!language && !manifest) continue;

        let file;
        try {
          // Graph metadata is content-addressed; never skip this hash.
          file = this.read(rel);
        } catch {
          incomplete = true;
          continue;
        }
        if (scannedBytes + file.bytes > 16 * 1024 * 1024) {
          truncated = true;
          return;
        }
        scannedBytes += file.bytes;

        const { symbols, dependencyHints } = this.#graphMetadata.summarize(
          file,
          language,
          maxSymbolsPerFile,
        );

        let score = manifest ? 40 : 10;
        const lowerPath = rel.toLowerCase();
        const queryMatch = graphContentMatch(file.content, terms);
        if (q) {
          if (lowerPath.includes(q)) score += 120;
          if (symbols.some((symbol) => symbol.name.toLowerCase().includes(q)))
            score += 90;
          if (file.content.toLowerCase().includes(q)) score += 25;
          score += graphTermScore({ path: rel, symbols, queryMatch }, terms);
        }
        if (/^(src|app|lib|packages|apps)\//.test(rel)) score += 10;
        candidates.push({
          path: rel,
          bytes: file.bytes,
          language: language ?? "manifest",
          manifest,
          symbols,
          dependencyHints,
          score,
          ...(queryMatch ? { queryMatch } : {}),
          // Used only to reject stale cross-page inventories, not exposed
          // in ordinary file cards. Hash is read from stable file bytes.
          sourceSha256: file.sha256,
        });
        if (candidates.length >= 1000) {
          truncated = true;
          return;
        }
      }
    };
    walk(pathPrefix, 0);

    candidates.sort(
      (a, b) => b.score - a.score || a.path.localeCompare(b.path),
    );
    // Stable ranking + source digests make each offset conditional on the
    // same scoped content snapshot, not merely the same file count.
    const inventoryDigest = hash(
      JSON.stringify([
        query,
        pathPrefix,
        maxSymbolsPerFile,
        candidates.map((file) => [file.path, file.sourceSha256]),
      ]),
    );
    if (
      (expectedInventoryDigest !== null &&
        expectedInventoryDigest !== inventoryDigest) ||
      (pageOffset > 0 && pageOffset >= candidates.length)
    )
      fail("REPO_MAP_STALE_OR_INVALID_PAGE");
    // Rank once against the complete recognized inventory. Re-ranking a
    // sliced tail for each page can duplicate dependency neighbors and omit
    // other files, even when the fingerprint has not changed.
    const ordered = selectGraphFiles(candidates, q, candidates.length);
    const selected = ordered.slice(pageOffset, pageOffset + maxFiles);
    const dependencyGraph = buildRelativeDependencyGraph(selected, candidates);
    if (incomplete || truncated) dependencyGraph.truncated = true;
    const inventoryComplete = !incomplete && !truncated;
    const nextPageOffset =
      inventoryComplete && pageOffset + selected.length < candidates.length
        ? pageOffset + selected.length
        : null;
    return {
      query,
      pathPrefix,
      pageOffset,
      nextPageOffset,
      inventoryDigest,
      inventoryComplete,
      coverageComplete: inventoryComplete && nextPageOffset === null,
      files: selected.map(
        ({ score, dependencyHints, sourceSha256, ...file }) => file,
      ),
      dependencyGraph,
      count: selected.length,
      candidateFiles: candidates.length,
      visitedEntries: visited,
      scannedBytes,
      truncated:
        !inventoryComplete || pageOffset + selected.length < candidates.length,
    };
  }

  search(query, options = {}) {
    if (typeof query !== "string" || !query || query.length > 200)
      fail("INVALID_QUERY");
    const {
      maxResults = 100,
      pathPrefix = "",
      caseSensitive = true,
      extensions = null,
    } = options ?? {};
    if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 100)
      fail("INVALID_SEARCH_LIMIT");
    if (typeof caseSensitive !== "boolean") fail("INVALID_SEARCH_OPTION");
    if (
      extensions !== null &&
      (!Array.isArray(extensions) ||
        extensions.length < 1 ||
        extensions.length > 10 ||
        extensions.some(
          (e) => typeof e !== "string" || !/^\.[A-Za-z0-9]{1,10}$/.test(e),
        ))
    )
      fail("INVALID_SEARCH_EXTENSIONS");
    // A scoped search starts in an existing, policy-checked directory; list() rejects
    // traversal, absolute paths, symlinks and denied names exactly like list_directory.
    if (pathPrefix !== "") this.list(pathPrefix);
    const wanted = extensions
      ? new Set(extensions.map((e) => e.toLowerCase()))
      : null;
    const needle = caseSensitive ? query : query.toLowerCase();
    const matches = [];
    let visited = 0,
      bytes = 0,
      truncated = false,
      unreadableDirectories = 0;
    const walk = (dir, depth) => {
      if (depth > 12) {
        truncated = true;
        return;
      }
      let items;
      try {
        items = fs.readdirSync(path.join(this.root, dir), {
          withFileTypes: true,
        });
      } catch (error) {
        // A permission-restricted or vanished subdirectory (for example a
        // service-owned storage folder on a shared VPS checkout) must not
        // turn the whole search into INTERNAL_ERROR. The scoped root itself
        // still fails closed below; nested ones are skipped and counted.
        if (dir === pathPrefix) throw error;
        if (!["EACCES", "EPERM", "ENOENT", "ENOTDIR"].includes(error?.code))
          throw error;
        unreadableDirectories++;
        truncated = true;
        return;
      }
      for (const item of items) {
        if (
          ++visited > 2000 ||
          matches.length >= maxResults ||
          bytes >= 8 * 1024 * 1024
        ) {
          truncated = true;
          return;
        }
        if (
          denied.test(item.name) ||
          skipped.has(item.name) ||
          item.isSymbolicLink() ||
          item.name.startsWith(".codebridge-")
        )
          continue;
        const rel = dir ? `${dir}/${item.name}` : item.name;
        if (item.isDirectory()) {
          walk(rel, depth + 1);
          continue;
        }
        if (!item.isFile()) continue;
        if (wanted && !wanted.has(path.extname(item.name).toLowerCase()))
          continue;
        let file;
        try {
          const size = this.fileInfo(rel).bytes;
          // The old 256 KiB limit excluded valid large Qt/C++ source files
          // silently, even when a caller supplied a narrow query and suffix.
          // The guarded 2 MiB reader never publishes whole-file contents:
          // search_code still returns only bounded, redacted match excerpts.
          // Count inspected bytes BEFORE any read to honor the 8 MiB scan cap.
          if (
            size > MAX_LARGE_EDIT_BYTES ||
            bytes + size > 8 * 1024 * 1024
          ) {
            truncated = true;
            continue;
          }
          bytes += size;
          file =
            size > MAX_FILE_BYTES
              ? this.readForLargeEdit(rel)
              : this.read(rel, { includeHash: false });
        } catch {
          continue;
        }
        const haystack = caseSensitive
          ? file.content
          : file.content.toLowerCase();
        if (!haystack.includes(needle)) continue;
        const lines = file.content.split("\n");
        const lowerLines = caseSensitive ? lines : haystack.split("\n");
        for (let index = 0; index < lines.length; index++) {
          if (lowerLines[index].includes(needle)) {
            matches.push({
              path: rel,
              line: index + 1,
              text: lines[index].slice(0, 500),
            });
            if (matches.length >= maxResults) {
              truncated = true;
              break;
            }
          }
        }
      }
    };
    walk(pathPrefix, 0);
    return unreadableDirectories > 0
      ? { matches, truncated, unreadableDirectories }
      : { matches, truncated };
  }
}
