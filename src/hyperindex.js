import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hash, ProjectFiles } from "./policy.js";
import { redact } from "./jobs.js";

const MAX_INDEX_ROWS = 2000;
const MAX_INDEX_TEXT_BYTES = 8 * 1024 * 1024;

export function safeIndexContent(text) {
  return redact(
    text.replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,
      (block) =>
        "[REDACTED PRIVATE KEY]" +
        "\n".repeat((block.match(/\n/g) || []).length),
    ),
  );
}

// Deliberately opt-in backend foundation. Never serves an unreconciled snapshot.
// Same Unix account is trusted, as in ProjectFiles; this is not a hostile-UID sandbox.
export class HyperIndex {
  constructor(files, stateDir) {
    if (process.platform === "win32")
      throw Error("INDEX_WINDOWS_ACL_UNVERIFIED");
    if (!(files instanceof ProjectFiles)) throw Error("INDEX_POLICY_REQUIRED");
    this.files = files;
    stateDir = path.resolve(stateDir);
    const state = fs.lstatSync(stateDir);
    if (
      !state.isDirectory() ||
      (process.getuid && state.uid !== process.getuid()) ||
      state.isSymbolicLink() ||
      state.mode & 0o077 ||
      fs.realpathSync(stateDir) !== path.resolve(stateDir)
    )
      throw Error("INDEX_STATE_UNSAFE");
    if (
      stateDir === files.root ||
      path.resolve(stateDir).startsWith(files.root + path.sep)
    )
      throw Error("INDEX_STATE_INSIDE_PROJECT");
    const filename = path.join(stateDir, "hyperindex.sqlite");
    const fd = fs.openSync(
      filename,
      fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW,
      0o600,
    );
    try {
      const s = fs.fstatSync(fd);
      if (
        !s.isFile() ||
        s.size > 64 * 1024 * 1024 ||
        s.nlink !== 1 ||
        s.mode & 0o077 ||
        (process.getuid && s.uid !== process.getuid())
      )
        throw Error("INDEX_FILE_UNSAFE");
    } finally {
      fs.closeSync(fd);
    }
    this.db = new DatabaseSync(filename);
    try {
      this.db.exec(
        'PRAGMA trusted_schema=OFF; PRAGMA journal_mode=MEMORY; PRAGMA max_page_count=16384; CREATE TABLE IF NOT EXISTS identity (root TEXT NOT NULL); CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, sha TEXT NOT NULL, content TEXT NOT NULL); CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(path UNINDEXED, content, tokenize="trigram");',
      );
      const identity = hash(files.root);
      const row = this.db.prepare("SELECT root FROM identity").get();
      if (row && row.root !== identity) throw Error("INDEX_PROJECT_MISMATCH");
      if (!row)
        this.db.prepare("INSERT INTO identity VALUES (?)").run(identity);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  close() {
    this.db.close();
  }
  refresh() {
    const accepted = new Map();
    let visited = 0,
      bytes = 0,
      redactedBytes = 0,
      truncated = false,
      exhausted = false,
      skipped = 0;
    const walk = (dir, depth) => {
      if (depth > 12) {
        truncated = true;
        return;
      }
      let listing;
      try {
        listing = this.files.list(dir);
      } catch {
        truncated = true;
        return;
      }
      if (listing.truncated) truncated = true;
      for (const entry of listing.entries) {
        if (visited >= MAX_INDEX_ROWS || bytes >= MAX_INDEX_TEXT_BYTES) {
          truncated = true;
          exhausted = true;
          return;
        }
        visited++;
        const relative = dir ? `${dir}/${entry.name}` : entry.name;
        if (entry.type === "directory") {
          walk(relative, depth + 1);
          if (exhausted) return;
          continue;
        }
        if (entry.type !== "file") continue;
        try {
          const file = this.files.read(relative);
          if (bytes + file.bytes > MAX_INDEX_TEXT_BYTES) {
            truncated = true;
            exhausted = true;
            return;
          }
          // Compute redaction once per observed file. Retain only the
          // policy-checked digest and sanitized content in the working map.
          const content = safeIndexContent(file.content);
          const contentBytes = Buffer.byteLength(content, "utf8");
          if (redactedBytes + contentBytes > MAX_INDEX_TEXT_BYTES) {
            truncated = true;
            exhausted = true;
            return;
          }
          bytes += file.bytes;
          redactedBytes += contentBytes;
          accepted.set(relative, { sha256: file.sha256, content });
        } catch {
          skipped++;
          truncated = true;
        }
      }
    };
    walk("", 0);
    let updated = 0,
      removed = 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const deleteFile = this.db.prepare("DELETE FROM files WHERE path=?");
      const deleteSearch = this.db.prepare("DELETE FROM search WHERE path=?");
      const insertFile = this.db.prepare("INSERT INTO files VALUES (?,?,?)");
      const insertSearch = this.db.prepare("INSERT INTO search VALUES (?,?)");
      const previous = this.db
        .prepare("SELECT path,sha,content FROM files LIMIT 2001")
        .all();
      if (previous.length > MAX_INDEX_ROWS) throw Error("INDEX_ROW_LIMIT");
      for (const row of previous) {
        const file = accepted.get(row.path);
        if (
          !file ||
          file.sha256 !== row.sha ||
          file.content !== row.content
        ) {
          deleteFile.run(row.path);
          deleteSearch.run(row.path);
          removed++;
        } else accepted.delete(row.path);
      }
      for (const [name, file] of accepted) {
        insertFile.run(name, file.sha256, file.content);
        insertSearch.run(name, file.content);
        updated++;
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.coverage = { visited, bytes, truncated, skipped, updated, removed };
    return this.coverage;
  }
  // An FTS candidate can silently omit a valid file if its content row is
  // missing. Check the bounded cache's logical file/content parity, including
  // duplicate and orphan rows, before treating a search as complete.
  rowParity({ query, candidates } = {}) {
    // Stream the two tables instead of materializing both arrays of
    // potentially large text rows. Equality and coverage checks are unchanged.
    const fileRows = this.db
      .prepare("SELECT path,content FROM files LIMIT 2001")
      .iterate();
    const searchRows = this.db.prepare(
      "SELECT path,content FROM search LIMIT 2001",
    );
    // Matching content rows do not prove that the FTS posting list includes
    // every exact substring hit. Check the query's candidate coverage as part
    // of the existing bounded parity scan, without another database walk.
    const candidatePaths = candidates
      ? new Set(candidates.map((row) => row.path))
      : null;
    let bytes = 0;
    const expected = new Map();
    for (const row of fileRows) {
      if (
        expected.size >= MAX_INDEX_ROWS ||
        typeof row.path !== "string" ||
        typeof row.content !== "string" ||
        expected.has(row.path)
      )
        return false;
      bytes += Buffer.byteLength(row.content, "utf8");
      if (bytes > MAX_INDEX_TEXT_BYTES) return false;
      if (
        candidatePaths &&
        row.content.includes(query) &&
        !candidatePaths.has(row.path)
      )
        return false;
      expected.set(row.path, row.content);
    }
    for (const row of searchRows.iterate()) {
      if (!expected.has(row.path) || expected.get(row.path) !== row.content)
        return false;
      expected.delete(row.path);
    }
    return expected.size === 0;
  }

  // Only an explicit execute-granted build performs SQLite and FTS physical
  // checks or repairs derived cache rows. No source data or owner files change.
  verifyIntegrity() {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const quick = this.db.prepare("PRAGMA quick_check(1)").all();
      if (quick.length !== 1 || quick[0].quick_check !== "ok")
        throw Error("INDEX_SQLITE_INTEGRITY_UNVERIFIED");
      let repaired = false;
      if (!this.rowParity()) {
        // Recreate derived FTS content solely from the freshly reconciled
        // redacted file table; do not remove or replace the database file.
        this.db.exec(
          "DELETE FROM search; INSERT INTO search(path,content) SELECT path,content FROM files;",
        );
        repaired = true;
      }
      if (!this.rowParity()) throw Error("INDEX_ROW_PARITY_UNVERIFIED");
      // FTS5's native integrity-check validates the posting index against
      // its internal content table; matching row counts alone is inadequate.
      this.db.exec("INSERT INTO search(search) VALUES ('integrity-check');");
      this.db.exec("COMMIT");
      return {
        integrityVerified: true,
        integrityScope: "SQLITE_AND_FTS_RECONCILED_SNAPSHOT",
        derivedRowsRepaired: repaired,
      };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  search(query, { maxResults = 100 } = {}) {
    if (typeof query !== "string" || !query || query.length > 200)
      throw Error("INVALID_QUERY");
    if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 100)
      throw Error("INVALID_SEARCH_LIMIT");
    const coverage = this.refresh();
    // Trigram phrases are only a candidate filter. Exact substring semantics and
    // current policy-checked bytes decide every returned line.
    const rows =
      query.length >= 3 && /^[\x20-\x7e]+$/.test(query)
        ? this.db
            .prepare(
              "SELECT search.path AS path, files.sha AS sha FROM search LEFT JOIN files ON files.path=search.path WHERE search MATCH ? ORDER BY search.path",
            )
            .all('"' + query.replaceAll('"', '""') + '"')
        : this.db.prepare("SELECT path,sha FROM files ORDER BY path").all();
    const matches = [];
    const indexConsistencyVerified = this.rowParity({
      query,
      candidates: rows,
    });
    let truncated = coverage.truncated || !indexConsistencyVerified;
    // Fetch candidate digests in one statement instead of one per file.
    // Missing/duplicate index rows are incomplete evidence, never extra hits.
    const seen = new Set();
    for (const row of rows) {
      if (!row.sha || seen.has(row.path)) {
        truncated = true;
        continue;
      }
      seen.add(row.path);
      let file;
      try {
        file = this.files.read(row.path);
      } catch {
        truncated = true;
        continue;
      }
      if (row.sha !== file.sha256) {
        truncated = true;
        continue;
      }
      for (const [i, line] of safeIndexContent(file.content)
        .split("\n")
        .entries())
        if (line.includes(query)) {
          if (matches.length === maxResults) {
            truncated = true;
            break;
          }
          matches.push({
            path: row.path,
            line: i + 1,
            text: line.slice(0, 500),
          });
        }
      if (matches.length === maxResults) {
        truncated = true;
        break;
      }
    }
    return {
      matches,
      truncated,
      freshness: "reconciled",
      indexConsistencyVerified,
      adapter: "sqlite-trigram-v1",
      coverage,
    };
  }
}
