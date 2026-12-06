// Nonprivileged, Linux server-side intent ledger. The gateway must provide
// authentic scoped context and a fresh observed ref. No execution or signing
// authority is established by a stored row. Never expose stateDir to clients.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  buildReleaseIntent,
  releaseIntentId,
} from "./universal-release-intent.js";

const MAX_ROWS = 4096;
const MAX_JSON_BYTES = 4096;
const MAX_DB_BYTES = 32 * 1024 * 1024;
const INTENT_TABLE_SQL =
  "CREATE TABLE intents (id TEXT PRIMARY KEY NOT NULL, intent_json TEXT NOT NULL) STRICT";

function need(ok, reason) {
  if (!ok) throw Error(reason);
}

function privateDirectory(directory) {
  const stat = fs.lstatSync(directory);
  need(
    stat.isDirectory() &&
      !stat.isSymbolicLink() &&
      stat.uid === process.getuid() &&
      (stat.mode & 0o077) === 0 &&
      fs.realpathSync(directory) === directory,
    "RELEASE_LEDGER_DIRECTORY_UNSAFE",
  );
}

function privateFile(file) {
  const stat = fs.lstatSync(file);
  need(
    stat.isFile() &&
      !stat.isSymbolicLink() &&
      stat.nlink === 1 &&
      stat.uid === process.getuid() &&
      (stat.mode & 0o077) === 0 &&
      stat.size <= MAX_DB_BYTES,
    "RELEASE_LEDGER_FILE_UNSAFE",
  );
}

function syncDirectory(directory) {
  const fd = fs.openSync(
    directory,
    fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW,
  );
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function prepareDatabase(stateDir, create = true) {
  need(
    process.platform === "linux" &&
      typeof process.getuid === "function" &&
      process.getuid() > 0 &&
      typeof stateDir === "string" &&
      path.isAbsolute(stateDir) &&
      path.resolve(stateDir) === stateDir,
    "RELEASE_LEDGER_HOST_UNSUPPORTED",
  );
  privateDirectory(stateDir);
  const directory = path.join(stateDir, "universal-release-intents-v1");
  if (create) {
    try {
      fs.mkdirSync(directory, { mode: 0o700 });
      syncDirectory(stateDir);
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    }
  }
  privateDirectory(directory);
  const file = path.join(directory, "requests.sqlite");
  if (create) {
    try {
      const fd = fs.openSync(file, "wx", 0o600);
      try {
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      syncDirectory(directory);
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    }
  }
  privateFile(file);
  const journal = file + "-journal";
  try {
    privateFile(journal);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  // Only the reviewed rollback-journal mode is supported by this ledger.
  for (const suffix of ["-wal", "-shm"]) {
    try {
      fs.lstatSync(file + suffix);
      throw Error("RELEASE_LEDGER_MODE_UNSUPPORTED");
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  return file;
}

function encode(intent) {
  const json = JSON.stringify(intent);
  need(
    Buffer.byteLength(json, "utf8") <= MAX_JSON_BYTES,
    "RELEASE_LEDGER_ROW_TOO_LARGE",
  );
  return json;
}

function verifyLedgerSchema(db) {
  const rows = db
    .prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY name LIMIT 3")
    .all();
  need(
    rows.length === 2 &&
      rows[0].type === "table" &&
      rows[0].name === "intents" &&
      rows[0].tbl_name === "intents" &&
      rows[0].sql === INTENT_TABLE_SQL &&
      rows[1].type === "index" &&
      rows[1].name === "sqlite_autoindex_intents_1" &&
      rows[1].tbl_name === "intents" &&
      rows[1].sql === null,
    "RELEASE_LEDGER_SCHEMA_UNSUPPORTED",
  );
}

function validateStored(raw, id, context, expectedProjectId) {
  need(
    typeof raw === "string" && Buffer.byteLength(raw, "utf8") <= MAX_JSON_BYTES,
    "RELEASE_LEDGER_ROW_INVALID",
  );
  let intent;
  try {
    intent = JSON.parse(raw);
  } catch {
    throw Error("RELEASE_LEDGER_ROW_INVALID");
  }
  need(
    intent &&
      intent.origin === context.origin &&
      intent.subjectId === context.subjectId &&
      releaseIntentId(intent) === id,
    "RELEASE_LEDGER_SCOPE_DENIED",
  );
  // The same subject's key may belong to another pilot project. Do not
  // expose that project's receipt or distinguish its presence from absence.
  if (expectedProjectId !== undefined && intent.projectId !== expectedProjectId)
    return null;
  // Rebuild at the original time, with the CURRENT authenticated scope.
  // Compare the complete canonical record, not just its reported digest.
  const rebuilt = buildReleaseIntent(
    {
      requestKey: intent.requestKey,
      projectId: intent.projectId,
      mode: intent.mode,
      notBefore: intent.notBefore,
    },
    context,
    {
      repository: intent.repository,
      branch: intent.branch,
      revision: intent.revision,
      observedAt: intent.observedAt,
    },
    intent.requestedAt,
  );
  need(encode(rebuilt) === raw, "RELEASE_LEDGER_ROW_INVALID");
  return rebuilt;
}

export class UniversalReleaseIntentStore {
  #db;

  constructor(stateDir) {
    const file = prepareDatabase(stateDir);
    const db = new DatabaseSync(file);
    this.#db = db;
    try {
      db.exec("PRAGMA busy_timeout = 3000; PRAGMA trusted_schema = OFF;");
      const mode = db.prepare("PRAGMA journal_mode = DELETE").get();
      need(mode.journal_mode === "delete", "RELEASE_LEDGER_MODE_UNSUPPORTED");
      db.exec("PRAGMA synchronous = FULL;");
      db.exec("BEGIN IMMEDIATE;");
      try {
        const version = db.prepare("PRAGMA user_version").get().user_version;
        if (version === 0) {
          need(
            db.prepare("SELECT count(*) AS n FROM sqlite_schema").get().n === 0,
            "RELEASE_LEDGER_SCHEMA_UNSUPPORTED",
          );
          db.exec(
            INTENT_TABLE_SQL + "; PRAGMA user_version = 1;",
          );
        } else {
          need(version === 1, "RELEASE_LEDGER_SCHEMA_UNSUPPORTED");
        }
        verifyLedgerSchema(db);
        db.exec("COMMIT;");
      } catch (error) {
        db.exec("ROLLBACK;");
        throw error;
      }
      privateFile(file);
    } catch (error) {
      db.close();
      throw error;
    }
  }

  // One ACID insert per subject/ingress/request key. No overwrite or deletion,
  // including when the original source changes. This is only a request ledger.
  record(request, context, observation, now = Date.now()) {
    const intent = buildReleaseIntent(request, context, observation, now);
    const id = releaseIntentId(intent);
    const db = this.#db;
    db.exec("BEGIN IMMEDIATE;");
    try {
      verifyLedgerSchema(db);
      const existing = db
        .prepare("SELECT intent_json FROM intents WHERE id = ?")
        .get(id);
      let stored = intent;
      let replay = false;
      if (existing) {
        stored = validateStored(existing.intent_json, id, context);
        need(
          stored.intentDigest === intent.intentDigest,
          "RELEASE_LEDGER_REQUEST_CONFLICT",
        );
        replay = true;
      } else {
        const count = db.prepare("SELECT count(*) AS n FROM intents").get().n;
        need(
          Number.isSafeInteger(count) && count < MAX_ROWS,
          "RELEASE_LEDGER_CAPACITY_REACHED",
        );
        db.prepare("INSERT INTO intents (id, intent_json) VALUES (?, ?)").run(
          id,
          encode(intent),
        );
      }
      db.exec("COMMIT;");
      return {
        id,
        intent: stored,
        replay,
        state: "REQUEST_RECORDED",
        authorization: "NONE",
        execution: "NOT_PERFORMED",
      };
    } catch (error) {
      db.exec("ROLLBACK;");
      throw error;
    }
  }

  close() {
    this.#db.close();
  }
}

// This read-only lookup cannot initialize or repair a missing ledger. The
// current server-derived subject and project scope are required on every read.
// A request receipt never asserts deployment, even if the caller calls it status.
export function readReleaseIntent(stateDir, requestKey, projectId, context) {
  need(
    typeof requestKey === "string" &&
      /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(requestKey) &&
      context &&
      Array.isArray(context.allowedProjectIds) &&
      context.allowedProjectIds.includes(projectId),
    "RELEASE_LEDGER_SCOPE_DENIED",
  );
  const id = releaseIntentId({
    origin: context.origin,
    subjectId: context.subjectId,
    requestKey,
  });
  const notFound = {
    state: "REQUEST_NOT_FOUND",
    authorization: "NONE",
    execution: "NOT_PERFORMED",
    liveStatus: "UNVERIFIED",
  };
  let file;
  try {
    file = prepareDatabase(stateDir, false);
  } catch (error) {
    if (error?.code === "ENOENT") return notFound;
    throw error;
  }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA query_only = ON; PRAGMA trusted_schema = OFF; BEGIN;");
    need(
      db.prepare("PRAGMA user_version").get().user_version === 1,
      "RELEASE_LEDGER_SCHEMA_UNSUPPORTED",
    );
    verifyLedgerSchema(db);
    const row = db
      .prepare("SELECT intent_json FROM intents WHERE id = ?")
      .get(id);
    if (!row) return notFound;
    const intent = validateStored(row.intent_json, id, context, projectId);
    if (!intent) return notFound;
    return {
      id,
      intent,
      state: "REQUEST_RECORDED",
      authorization: "NONE",
      execution: "NOT_PERFORMED",
      liveStatus: "UNVERIFIED",
    };
  } finally {
    db.close();
  }
}
