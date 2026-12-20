import assert from "node:assert/strict";
import test from "node:test";
import { buildChatWorkspaceOpen } from "../src/chat-workspace-open.js";

const scope = { device: "d1", project: "p1", lane: "coding" };
const checkpoint = {
  exists: true,
  revision: "a".repeat(64),
  objective: "Complete scoped fix",
  summary: "Independent verification pending",
  decisions: [],
  constraints: [],
  evidence: [],
  blockers: [],
  nextSteps: ["Review exact revision"],
};
const snapshot = {
  ...scope,
  writable: true,
  checkpoint,
  explorer: {
    entries: [{ path: "src/main.js", type: "file", depth: 1 }],
    truncated: false,
  },
  progress: { jobs: { recent: [] }, taskTrackingAvailable: true },
  browser: { fidelity: { installed: true } },
};

test("resume omits duplicate reads and browser tools", () => {
  const result = buildChatWorkspaceOpen(snapshot);
  assert.deepEqual(result.nextTools, [
    "project_file_info",
    "chat_lane_reserve",
    "verification_plan",
    "compact_session_save",
  ]);
  assert.equal(result.capabilities.browserRuntime, "AVAILABLE");
  assert.equal(result.browser.chromiumInstalled, true);
  assert.equal(result.developmentFlow.safety.ownerApprovalsRequired, true);
});

test("missing or truncated workspace suggests only necessary reads", () => {
  const result = buildChatWorkspaceOpen({
    ...snapshot,
    writable: false,
    explorer: { ...snapshot.explorer, truncated: true },
    progress: null,
  });
  assert.ok(result.nextTools.includes("project_tree"));
  assert.ok(result.nextTools.includes("list_project_jobs"));
  assert.ok(!result.nextTools.includes("chat_lane_reserve"));
});

test("blocked milestone suggests independent task verification", () => {
  const result = buildChatWorkspaceOpen({
    ...snapshot,
    checkpoint: { ...checkpoint, blockers: ["Independent review pending"] },
    progress: { ...snapshot.progress, nextReadyTaskId: "task-1" },
  });
  assert.deepEqual(result.nextTools, [
    "autopilot_status",
    "compact_session_save",
  ]);
  assert.equal(
    result.developmentFlow.work.independentTaskCandidate.executionAuthorized,
    false,
  );
});

test("incomplete guidance and older clients keep safe recovery choices", () => {
  const result = buildChatWorkspaceOpen({
    ...snapshot,
    checkpoint: { ...checkpoint, constraints: null },
    progress: { ...snapshot.progress, nextReadyTaskId: "task-1" },
  });
  assert.deepEqual(result.nextTools, ["compact_session_resume"]);
  const legacy = buildChatWorkspaceOpen({
    ...snapshot,
    checkpointSaveTool: "chat_continuity_save",
  });
  assert.ok(legacy.nextTools.includes("chat_continuity_save"));
  assert.ok(!legacy.nextTools.includes("compact_session_save"));
  const unavailable = buildChatWorkspaceOpen({
    ...snapshot,
    checkpointSaveTool: null,
  });
  assert.ok(!unavailable.nextTools.includes("chat_continuity_save"));
  assert.ok(!unavailable.nextTools.includes("compact_session_save"));
});
