#!/usr/bin/env node
// Owner-local qualification of an independently drained, private snapshot.
// Never point this command at the live job directory or a production DB.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  captureDrainedJournalArchive,
  importDrainedJournalArchiveShadow,
  verifyDrainedJournalArchiveShadow,
} from "../src/drained-journal-archive-shadow.js";

const fail = () => {
  throw new Error("DRAINED_SHADOW_QUALIFICATION_DENIED");
};

try {
  const [snapshotFlag, snapshot, outputFlag, output, confirm, ...rest] =
    process.argv.slice(2);
  if (
    process.platform !== "linux" ||
    typeof process.getuid !== "function" ||
    snapshotFlag !== "--snapshot" ||
    outputFlag !== "--output" ||
    confirm !== "--confirm-private-drained-copy" ||
    rest.length ||
    typeof snapshot !== "string" ||
    typeof output !== "string" ||
    !path.isAbsolute(snapshot) ||
    !path.isAbsolute(output) ||
    path.resolve(snapshot) !== snapshot ||
    path.resolve(output) !== output
  )
    fail();

  const parent = path.dirname(output);
  const parentStat = fs.lstatSync(parent);
  const relative = path.relative(snapshot, output);
  if (
    fs.realpathSync(parent) !== parent ||
    !parentStat.isDirectory() ||
    parentStat.uid !== process.getuid() ||
    (parentStat.mode & 0o077) !== 0 ||
    relative === "" ||
    (!path.isAbsolute(relative) &&
      relative !== ".." &&
      !relative.startsWith(".." + path.sep))
  )
    fail();

  const original = captureDrainedJournalArchive(snapshot);
  const reserved = fs.openSync(
    output,
    fs.constants.O_WRONLY |
      fs.constants.O_CREAT |
      fs.constants.O_EXCL |
      fs.constants.O_NOFOLLOW,
    0o600,
  );
  let db;
  const verifyOutput = () => {
    const opened = fs.fstatSync(reserved);
    const current = fs.lstatSync(output);
    if (
      !current.isFile() ||
      current.dev !== opened.dev ||
      current.ino !== opened.ino ||
      current.nlink !== 1 ||
      current.uid !== process.getuid() ||
      (current.mode & 0o077) !== 0
    )
      fail();
  };
  try {
    verifyOutput();
    db = new DatabaseSync(output);
    const initial = importDrainedJournalArchiveShadow(db, original);
    db.close();
    db = null;
    verifyOutput();
    db = new DatabaseSync(output, { readOnly: true });
    const restored = verifyDrainedJournalArchiveShadow(
      db,
      captureDrainedJournalArchive(snapshot),
    );
    if (JSON.stringify(initial) !== JSON.stringify(restored)) fail();
    db.close();
    db = null;
    verifyOutput();
    fs.fsyncSync(reserved);
    console.log(
      JSON.stringify({
        status: "PRIVATE_COPY_SHADOW_REOPEN_VERIFIED",
        ...restored,
        sourceDrainedAttestation: "OPERATOR_REQUIRED",
        restoreWithOriginalArchiveKey: "NOT_PERFORMED",
        productionMutation: false,
      }),
    );
  } finally {
    try {
      db?.close();
    } finally {
      fs.closeSync(reserved);
    }
  }
} catch {
  // Never print paths, log bytes, source data, DB details or HMAC material.
  console.error("DRAINED_SHADOW_QUALIFICATION_DENIED");
  process.exitCode = 1;
}
