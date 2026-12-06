import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AutopilotJournal } from "../src/autopilot.js";
import { tryFileSymlink } from "./windows-symlink-capability.js";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-mission-atomic-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, journal: new AutopilotJournal(root) };
}

test("mission journal leaves old fixed temporary paths alone", (t) => {
  const { root, journal } = fixture(t);
  const old = path.join(root, "state.json.tmp");
  const decoy = path.join(root, "preserved.txt");
  fs.writeFileSync(decoy, "preserve");
  if (!tryFileSymlink(t, decoy, old)) {
    t.skip("file symlinks unavailable");
    return;
  }
  const task = journal.enqueue({
    project: "p1",
    key: "atomic",
    objective: "Retain the exact task",
  });
  assert.equal(fs.readFileSync(decoy, "utf8"), "preserve");
  assert.equal(fs.lstatSync(old).isSymbolicLink(), true);
  const reopened = new AutopilotJournal(root);
  assert.equal(reopened.state.tasks[0].id, task.id);
  assert.ok(!fs.readdirSync(root).some((name) => name.startsWith(".state.")));
});

test("mission journal refuses linked targets without overwriting evidence", (t) => {
  const { root, journal } = fixture(t);
  journal.persist();
  const file = path.join(root, "state.json");
  const alias = path.join(root, "other-state");
  const original = fs.readFileSync(file, "utf8");
  fs.linkSync(file, alias);
  assert.throws(() => new AutopilotJournal(root), /CORRUPT_AUTOPILOT_STATE/);
  assert.throws(() => journal.persist(), /CORRUPT_AUTOPILOT_STATE/);
  assert.equal(fs.readFileSync(alias, "utf8"), original);
  assert.equal(fs.readFileSync(file, "utf8"), original);
});

test("mission journal rejects a state symlink on load and persist", (t) => {
  const { root, journal } = fixture(t);
  const file = path.join(root, "state.json");
  const decoy = path.join(root, "other-state");
  fs.writeFileSync(decoy, '{"version":2,"tasks":[],"missions":[]}');
  if (!tryFileSymlink(t, decoy, file)) {
    t.skip("file symlinks unavailable");
    return;
  }
  const before = fs.readFileSync(decoy, "utf8");
  assert.throws(() => new AutopilotJournal(root), /CORRUPT_AUTOPILOT_STATE/);
  assert.throws(() => journal.persist(), /CORRUPT_AUTOPILOT_STATE/);
  assert.equal(fs.readFileSync(decoy, "utf8"), before);
});
