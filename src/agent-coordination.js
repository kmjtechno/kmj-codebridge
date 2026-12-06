import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { redact } from "./jobs.js";

// Device-local, project-scoped, pull-based communication between authorized
// MCP clients. No background worker, external account, remote inference,
// arbitrary shell, or untrusted process identity is introduced here.
const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
const PROJECT = /^[A-Za-z0-9_-]{1,64}$/;
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const KINDS = new Set(["issue", "analysis", "proposal", "handoff", "result"]);
const GATES = new Set(["unknown", "pass", "fail", "blocked"]);
const MAX_MESSAGES = 256;
const MAX_MESSAGE_BYTES = 2048;
const MAX_SNAPSHOT_ATTEMPTS = 3;
// A full mailbox previously stayed full forever: every later post failed with
// COORDINATION_CAPACITY_REACHED and the continuation bridge stalled on a live
// agent. At capacity, evict only the oldest notes past a minimum retention age
// down to a low-water mark. Fresh notes are never evicted, so a burst of posts
// still fails closed instead of erasing recent handoffs.
export const COORDINATION_MAX_MESSAGES = MAX_MESSAGES;
export const COORDINATION_LOW_WATER = 192;
export const COORDINATION_MIN_RETENTION_MS = 60 * 60 * 1000;
// Evicted notes are MOVED (atomic same-filesystem rename) into a per-project
// archive outside the live mailbox; nothing is deleted. When the archive is
// full, eviction stops and posting fails closed with CAPACITY_REACHED.
export const COORDINATION_ARCHIVE_MAX = 100000;

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

function existingPrivateDir(dir) {
  let stat;
  try {
    stat = fs.lstatSync(dir);
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (process.platform !== "win32" && (stat.mode & 0o077) !== 0)
  )
    fail("COORDINATION_DIR_UNSAFE");
  return true;
}

function checkDir(dir) {
  fs.mkdirSync(dir, { mode: 0o700, recursive: true });
  if (!existingPrivateDir(dir)) fail("COORDINATION_DIR_UNSAFE");
}

function safeNote(value) {
  if (
    typeof value !== "string" ||
    value.trim() !== value ||
    value.length < 1 ||
    value.length > 500 ||
    /[\x00-\x1f\x7f]/.test(value) ||
    /https?:\/\/|-----BEGIN |(?:sk|ghp|gho|ghu|ghs|ghr)-?[A-Za-z0-9_-]{18,}/i.test(
      value,
    ) ||
    redact(value) !== value
  )
    fail("COORDINATION_SENSITIVE_OR_INVALID_NOTE");
  return value;
}

function safeRow(row, project, expectedId) {
  if (
    !row ||
    typeof row !== "object" ||
    row.version !== 1 ||
    row.project !== project ||
    row.id !== expectedId ||
    !DIGEST.test(row.id) ||
    !KEY.test(row.actor) ||
    !KEY.test(row.requestKey) ||
    !KEY.test(row.recipient) ||
    !KINDS.has(row.kind) ||
    !GATES.has(row.reportedGate) ||
    (row.replyTo !== null && !DIGEST.test(row.replyTo)) ||
    (row.evidenceSha !== null && !SHA.test(row.evidenceSha)) ||
    !Number.isSafeInteger(row.createdAtEpochMs) ||
    typeof row.note !== "string"
  )
    return false;
  try {
    safeNote(row.note);
  } catch {
    return false;
  }
  const { digest, ...payload } = row;
  return DIGEST.test(digest ?? "") && digest === hash(JSON.stringify(payload));
}

export class AgentCoordination {
  constructor(stateDir, { now = Date.now } = {}) {
    if (typeof now !== "function") fail("COORDINATION_INVALID_CLOCK");
    this.base = path.join(stateDir, "agent-coordination");
    this.now = now;
    checkDir(this.base);
    // Staging is outside per-project mailboxes, so list() never observes a
    // partially written JSON file from another agent process.
    this.staging = path.join(this.base, ".staging");
    checkDir(this.staging);
    // Sibling of the live mailbox on the same state filesystem, so archiving
    // is an atomic rename and list()/rows() never see archived files.
    this.archiveBase = path.join(stateDir, "agent-coordination-archive");
  }

  directory(project) {
    if (!PROJECT.test(project)) fail("COORDINATION_INVALID_PROJECT");
    const dir = path.join(this.base, project);
    checkDir(dir);
    return dir;
  }

  filename(dir, id) {
    if (!DIGEST.test(id)) fail("COORDINATION_INVALID_MESSAGE");
    return path.join(dir, id + ".json");
  }

  stagedLinkMatches(stat) {
    if (stat.nlink !== 2) return false;
    // Hard-link count two is valid only while our private staging file
    // and the published mailbox path refer to the same complete inode.
    // Do not relax the original external-hardlink rejection policy.
    const names = fs.readdirSync(this.staging);
    if (names.length > MAX_MESSAGES) return false;
    return names.some((name) => {
      if (!/^[a-f0-9-]{36}\.tmp$/.test(name)) return false;
      try {
        const candidate = fs.lstatSync(path.join(this.staging, name));
        return (
          candidate.isFile() &&
          !candidate.isSymbolicLink() &&
          candidate.dev === stat.dev &&
          candidate.ino === stat.ino &&
          candidate.nlink === 2
        );
      } catch {
        return false;
      }
    });
  }

  readMessage(dir, project, id) {
    return this.readMessageFile(this.filename(dir, id), project, id);
  }

  readMessageFile(file, project, id) {
    const stat = fs.lstatSync(file);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      // A transient second link is permitted only when it points to this
      // private staging directory; external hardlinks remain forbidden.
      (stat.nlink !== 1 &&
        !this.stagedLinkMatches(stat) &&
        fs.lstatSync(file).nlink !== 1) ||
      stat.size < 2 ||
      stat.size > MAX_MESSAGE_BYTES ||
      (process.platform !== "win32" && (stat.mode & 0o077) !== 0)
    )
      fail("COORDINATION_JOURNAL_CORRUPT");
    let row;
    try {
      row = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      // A concurrent archival rename can occur between lstat and read.
      // Let live callers retry or consult the archive on ENOENT only.
      if (error?.code === "ENOENT") throw error;
      fail("COORDINATION_JOURNAL_CORRUPT");
    }
    if (!safeRow(row, project, id)) fail("COORDINATION_JOURNAL_CORRUPT");
    return row;
  }

  // Read matching immutable historical records without migrating or
  // overwriting existing archives. Stream directory entries to keep memory
  // bounded, including on installations with large historical archives.
  visitArchivedMessages(project, id, visit) {
    if (!PROJECT.test(project) || !DIGEST.test(id))
      fail("COORDINATION_INVALID_MESSAGE");
    const archive = path.join(this.archiveBase, project);
    if (!existingPrivateDir(this.archiveBase) || !existingPrivateDir(archive))
      return false;
    const dir = fs.opendirSync(archive);
    let count = 0;
    let found = false;
    try {
      for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
        if (++count > COORDINATION_ARCHIVE_MAX)
          fail("COORDINATION_JOURNAL_CORRUPT");
        if (!entry.name.startsWith(id + ".")) continue;
        const match =
          /^([a-f0-9]{64})\.(0|[1-9][0-9]{0,15})(?:\.[1-9][0-9]{0,5})?\.json$/.exec(
            entry.name,
          );
        if (!match || match[1] !== id) fail("COORDINATION_JOURNAL_CORRUPT");
        const row = this.readMessageFile(
          path.join(archive, entry.name),
          project,
          id,
        );
        if (
          String(row.createdAtEpochMs) !== match[2] ||
          hash(JSON.stringify([project, row.actor, row.requestKey])) !== id
        )
          fail("COORDINATION_JOURNAL_CORRUPT");
        visit(row);
        found = true;
      }
    } finally {
      dir.closeSync();
    }
    return found;
  }

  archivedRequestMatches(project, id, body) {
    return this.visitArchivedMessages(project, id, (row) =>
      this.assertSameRequest(row, body),
    );
  }

  // Exact-ID historical lookup is deliberately separate from live paging.
  // Legacy duplicate rows must agree on the immutable request body.
  readById(project, id) {
    const dir = this.directory(project);
    let live = null;
    try {
      live = this.readMessage(dir, project, id);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    let oldest = null;
    const requestBody = ({
      version,
      project,
      id,
      createdAtEpochMs,
      digest,
      ...body
    }) => body;
    this.visitArchivedMessages(project, id, (row) => {
      if (live !== null) this.assertSameRequest(row, requestBody(live));
      if (oldest !== null) this.assertSameRequest(row, requestBody(oldest));
      if (oldest === null || row.createdAtEpochMs < oldest.createdAtEpochMs)
        oldest = row;
    });
    const message = live ?? oldest;
    if (message === null) fail("COORDINATION_MESSAGE_NOT_FOUND");
    if (
      hash(JSON.stringify([project, message.actor, message.requestKey])) !== id
    )
      fail("COORDINATION_JOURNAL_CORRUPT");
    return {
      project,
      message,
      storage: live === null ? "archive" : "live",
      automaticWorkerStarted: false,
      actorLabelsVerified: false,
      note: "The digest checks stored message integrity; actor and gate claims are not independently attested.",
    };
  }

  assertSameRequest(row, body) {
    if (Object.entries(body).some(([key, value]) => row[key] !== value))
      fail("COORDINATION_IDEMPOTENCY_CONFLICT");
  }

  existingReceipt(project, dir, id, body) {
    let live = null;
    try {
      live = this.readMessage(dir, project, id);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    if (live !== null) this.assertSameRequest(live, body);
    const archived = this.archivedRequestMatches(project, id, body);
    if (live !== null) return { project, id, reused: true, stored: true };
    if (archived)
      return { project, id, reused: true, stored: true, archived: true };
    return null;
  }

  rows(project) {
    const dir = this.directory(project);
    for (let attempt = 0; attempt < MAX_SNAPSHOT_ATTEMPTS; attempt++) {
      const filenames = fs.readdirSync(dir).sort();
      if (
        filenames.length > MAX_MESSAGES ||
        filenames.some((name) => !/^[a-f0-9]{64}\.json$/.test(name))
      )
        fail("COORDINATION_JOURNAL_CORRUPT");
      try {
        return filenames.map((name) =>
          this.readMessage(dir, project, name.slice(0, 64)),
        );
      } catch (error) {
        // Discard the entire partial snapshot, not just the missing row.
        // A genuine digest, JSON or filesystem safety failure still escapes.
        if (error?.code !== "ENOENT") throw error;
      }
    }
    fail("COORDINATION_MAILBOX_BUSY");
  }

  list(
    project,
    { limit = 25, after = null, latest = false, messageId = null } = {},
  ) {
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 50 ||
      typeof latest !== "boolean" ||
      (latest && after !== null) ||
      (after !== null && !DIGEST.test(after)) ||
      (messageId !== null &&
        (typeof messageId !== "string" ||
          !DIGEST.test(messageId) ||
          after !== null ||
          latest))
    )
      fail("COORDINATION_INVALID_QUERY");
    if (messageId !== null) return this.readById(project, messageId);
    const all = this.rows(project).sort(
      (a, b) =>
        a.createdAtEpochMs - b.createdAtEpochMs || a.id.localeCompare(b.id),
    );
    const start = latest
      ? Math.max(0, all.length - limit)
      : after === null
        ? 0
        : all.findIndex((row) => row.id === after) + 1;
    if (after !== null && start === 0) fail("COORDINATION_CURSOR_UNKNOWN");
    const page = all.slice(start, start + limit);
    return {
      project,
      messages: page.map(({ digest, ...row }) => row),
      nextCursor: start + limit < all.length ? page.at(-1).id : null,
      totalStored: all.length,
      ...(latest ? { latest: true } : {}),
      automaticWorkerStarted: false,
      actorLabelsVerified: false,
      note: "Authorized clients share this project mailbox; actor names and reported gates are claims, not signed task completion or actual agent presence.",
    };
  }

  post(
    project,
    {
      actor,
      recipient = "all",
      requestKey,
      kind,
      note,
      replyTo = null,
      evidenceSha = null,
      reportedGate = "unknown",
    } = {},
  ) {
    if (
      !KEY.test(actor ?? "") ||
      !KEY.test(recipient ?? "") ||
      !KEY.test(requestKey ?? "") ||
      !KINDS.has(kind) ||
      !GATES.has(reportedGate) ||
      (replyTo !== null && !DIGEST.test(replyTo)) ||
      (evidenceSha !== null && !SHA.test(evidenceSha))
    )
      fail("COORDINATION_INVALID_MESSAGE");
    safeNote(note);
    const dir = this.directory(project);
    return this.#withWriterLock(project, () =>
      this.#postLocked(project, dir, {
        actor,
        recipient,
        requestKey,
        kind,
        note,
        replyTo,
        evidenceSha,
        reportedGate,
      }),
    );
  }

  #withWriterLock(project, operation) {
    // Serialize all cooperating writers, including capacity checks and
    // archival. Keep locks out of the live and archive message directories.
    const locks = path.join(this.base, ".writer-locks");
    checkDir(locks);
    const lock = path.join(locks, project);
    try {
      fs.mkdirSync(lock, { mode: 0o700 });
    } catch (error) {
      if (error?.code === "EEXIST") fail("COORDINATION_MAILBOX_BUSY");
      throw error;
    }
    try {
      return operation();
    } finally {
      // Never recursively remove a lock or reclaim an abandoned lock on a
      // timeout: after interruption an operator must reconcile ownership.
      fs.rmdirSync(lock);
    }
  }

  #postLocked(project, dir, body) {
    const { actor, requestKey, replyTo } = body;
    // Actor + project + request key provides deterministic retry identity.
    const id = hash(JSON.stringify([project, actor, requestKey]));
    const file = this.filename(dir, id);
    // Existing replies stay idempotent after their parent is archived.
    // A genuinely new reply still requires a current live parent.
    const existing = this.existingReceipt(project, dir, id, body);
    if (existing) return existing;
    if (replyTo !== null) {
      if (!fs.existsSync(this.filename(dir, replyTo)))
        fail("COORDINATION_REPLY_NOT_FOUND");
      this.readMessage(dir, project, replyTo);
    }
    // One immutable file per message. The per-project writer lock also
    // serializes capacity admission and eviction across cooperating processes.
    const createdAtEpochMs = this.now();
    if (!Number.isSafeInteger(createdAtEpochMs) || createdAtEpochMs < 0)
      fail("COORDINATION_INVALID_CLOCK");
    const payload = { version: 1, project, id, createdAtEpochMs, ...body };
    const row = { ...payload, digest: hash(JSON.stringify(payload)) };
    const raw = JSON.stringify(row);
    if (Buffer.byteLength(raw) > MAX_MESSAGE_BYTES)
      fail("COORDINATION_MESSAGE_TOO_LARGE");
    // Reject an oversized message before any otherwise eligible archival.
    let evicted = 0;
    if (fs.readdirSync(dir).length >= MAX_MESSAGES)
      evicted = this.evictExpired(project, dir, createdAtEpochMs);
    if (fs.readdirSync(dir).length >= MAX_MESSAGES)
      fail("COORDINATION_CAPACITY_REACHED");
    if (evicted > 0) {
      const raced = this.existingReceipt(project, dir, id, body);
      if (raced) return raced;
    }
    // Publish a fully written and fsynced file with an atomic, no-replace
    // hard link. The previous "wx" final-file creation exposed a zero-length
    // or partial JSON file to concurrent list/retry calls.
    const stagedFile = path.join(this.staging, randomUUID() + ".tmp");
    let fd;
    try {
      fd = fs.openSync(stagedFile, "wx", 0o600);
      fs.writeFileSync(fd, raw, "utf8");
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;
      fs.linkSync(stagedFile, file);
    } catch (error) {
      if (error?.code === "EEXIST") {
        // A concurrent publisher may have already archived its message.
        const raced = this.existingReceipt(project, dir, id, body);
        if (raced) return raced;
      }
      throw error;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
      if (fs.existsSync(stagedFile)) fs.unlinkSync(stagedFile);
    }
    return evicted > 0
      ? { project, id, reused: false, stored: true, evicted }
      : { project, id, reused: false, stored: true };
  }

  evictExpired(project, dir, nowMs) {
    // rows() validates every stored message first; a damaged journal still
    // fails closed rather than being silently "repaired" by moving files.
    const rows = this.rows(project).sort(
      (a, b) =>
        a.createdAtEpochMs - b.createdAtEpochMs || a.id.localeCompare(b.id),
    );
    checkDir(this.archiveBase);
    const archive = path.join(this.archiveBase, project);
    checkDir(archive);
    let archived = fs.readdirSync(archive).length;
    const cutoff = nowMs - COORDINATION_MIN_RETENTION_MS;
    let remaining = rows.length;
    let evicted = 0;
    for (const row of rows) {
      if (remaining <= COORDINATION_LOW_WATER) break;
      if (row.createdAtEpochMs > cutoff) break;
      if (archived >= COORDINATION_ARCHIVE_MAX) break;
      // Never overwrite an earlier archived copy of a re-posted request key.
      let target = path.join(archive, `${row.id}.${row.createdAtEpochMs}.json`);
      for (let n = 1; fs.existsSync(target); n++)
        target = path.join(
          archive,
          `${row.id}.${row.createdAtEpochMs}.${n}.json`,
        );
      try {
        fs.renameSync(this.filename(dir, row.id), target);
        evicted++;
        archived++;
      } catch (error) {
        // A concurrent poster may have archived the same note already.
        if (error?.code !== "ENOENT") throw error;
      }
      remaining--;
    }
    return evicted;
  }
}
