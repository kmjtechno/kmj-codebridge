import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  createDapConnection,
  DapFrameDecoder,
} from "../src/ide-dap-transport.js";
import { createScopedDapSession } from "../src/ide-dap-session.js";

const source = {
  key: "src/example.cpp",
  path: path.resolve("src/example.cpp"),
  revision: "a".repeat(64),
};

function frame(value) {
  const body = Buffer.from(JSON.stringify(value));
  return Buffer.concat([
    Buffer.from("Content-Length: " + body.length + "\r\n\r\n"),
    body,
  ]);
}

function fixture(authorizeLocals, authorizePause) {
  let approved = true;
  let sources = [source];
  let closed = 0;
  const writes = [];
  const decoder = new DapFrameDecoder();
  const connection = createDapConnection({
    write(bytes) {
      writes.push(...decoder.push(bytes));
    },
    closeTransport() {
      closed++;
    },
  });
  const session = createScopedDapSession({
    connection,
    authorizeSession: () => approved,
    authorizeSources: () => sources,
    authorizeLocals,
    authorizePause,
  });
  function stop(threadId = 7) {
    session.receive(
      frame({
        type: "event",
        event: "stopped",
        body: { threadId, description: "private" },
      }),
    );
  }
  function reply(body, event) {
    const last = writes.at(-1);
    const response = frame({
      type: "response",
      command: last.command,
      request_seq: last.seq,
      success: true,
      body,
    });
    session.receive(event ? Buffer.concat([response, frame(event)]) : response);
  }
  return {
    session,
    writes,
    stop,
    reply,
    closed: () => closed,
    revoke: () => (approved = false),
    changeSources: (value) => (sources = value),
  };
}

test("debug inspection is fenced by real stopped events and fixed thread", async () => {
  const f = fixture();
  await assert.rejects(f.session.request("threads"), /DAP_STOP_REQUIRED/);
  f.stop();
  const pending = f.session.request("threads");
  assert.equal(f.writes[0].command, "threads");
  assert.deepEqual(f.writes[0].arguments, {});
  await assert.rejects(f.session.request("threads"), /DAP_SESSION_BUSY/);
  f.reply({
    threads: [
      { id: 7, name: "private process data" },
      { id: 9, name: "another private name" },
    ],
  });
  assert.deepEqual(await pending, {
    threads: [
      { id: 7, stopped: true },
      { id: 9, stopped: false },
    ],
  });
  await assert.rejects(
    f.session.request("stackTrace", { threadId: 9 }),
    /DAP_SESSION_ARGUMENTS_DENIED/,
  );
  assert.equal(f.writes.length, 1);
  f.session.close();
});

test("stack returns only approved source identifiers, not raw paths or names", async () => {
  const f = fixture();
  f.stop();
  const pending = f.session.request("stackTrace");
  assert.deepEqual(f.writes[0].arguments, {
    threadId: 7,
    startFrame: 0,
    levels: 32,
  });
  f.reply({
    stackFrames: [
      {
        id: 1,
        name: "private function",
        source: { path: source.path },
        line: 2,
        column: 3,
      },
      {
        id: 2,
        name: "foreign",
        source: { path: path.resolve("outside.cpp") },
        line: 1,
        column: 1,
      },
    ],
  });
  assert.deepEqual(await pending, {
    frames: [
      {
        id: 1,
        sourceKey: source.key,
        revision: source.revision,
        line: 2,
        column: 3,
      },
    ],
    omittedFrames: 1,
  });
  f.session.close();
});

test("breakpoint requests cannot include conditions or foreign source paths", async () => {
  const f = fixture();
  f.stop();
  await assert.rejects(
    f.session.request("setBreakpoints", {
      sourceKey: source.key,
      lines: [4],
      condition: "execute something",
    }),
    /DAP_BREAKPOINT_REQUEST_DENIED/,
  );
  await assert.rejects(
    f.session.request("setBreakpoints", {
      sourceKey: "foreign.cpp",
      lines: [4],
    }),
    /DAP_SOURCE_DENIED/,
  );
  const pending = f.session.request("setBreakpoints", {
    sourceKey: source.key,
    lines: [4, 10],
  });
  assert.deepEqual(f.writes[0].arguments, {
    source: { path: source.path },
    breakpoints: [{ line: 4 }, { line: 10 }],
    sourceModified: false,
  });
  f.reply({
    breakpoints: [
      { verified: true, line: 5, message: "private" },
      { verified: false },
    ],
  });
  assert.deepEqual(await pending, {
    sourceKey: source.key,
    revision: source.revision,
    breakpoints: [
      { requestedLine: 4, verified: true, line: 5 },
      { requestedLine: 10, verified: false },
    ],
  });
  f.session.close();
});

test("step completion alone never proves another stopped state", async () => {
  const f = fixture();
  f.stop();
  const step = f.session.request("next");
  assert.deepEqual(f.writes[0].arguments, { threadId: 7 });
  f.reply({});
  assert.deepEqual(await step, { state: "RUNNING" });
  await assert.rejects(f.session.request("stackTrace"), /DAP_STOP_REQUIRED/);
  f.stop(8);
  const next = f.session.request("stepIn");
  f.reply({}, { type: "event", event: "stopped", body: { threadId: 9 } });
  assert.deepEqual(await next, { state: "STOPPED" });
  assert.equal(f.session.status().stoppedThread, 9);
  f.session.close();
});

test("stale stop or source revision invalidates an in-flight result", async () => {
  for (const variant of ["continued", "revision"]) {
    const f = fixture();
    f.stop();
    const pending = assert.rejects(
      f.session.request("stackTrace"),
      /DAP_SESSION_REQUEST_UNVERIFIED/,
    );
    if (variant === "revision")
      f.changeSources([{ ...source, revision: "b".repeat(64) }]);
    f.reply(
      { stackFrames: [] },
      variant === "continued" ? { type: "event", event: "continued" } : null,
    );
    await pending;
    assert.equal(f.closed(), 1);
    assert.equal(f.session.status().state, "CLOSED");
  }
});

test("revoked authorization and lost events deny further debugger requests", async () => {
  const f = fixture();
  f.stop();
  f.revoke();
  await assert.rejects(
    f.session.request("threads"),
    /DAP_SESSION_AUTHORIZATION_LOST/,
  );
  assert.equal(f.writes.length, 0);
  assert.equal(f.closed(), 1);
  const other = fixture();
  other.session.receive(
    Buffer.concat(
      Array.from({ length: 33 }, () =>
        frame({ type: "event", event: "output", body: { output: "private" } }),
      ),
    ),
  );
  assert.equal(other.session.status().state, "CLOSED");
  assert.equal(other.closed(), 1);
});

test("unsupported debugger operations remain denied and termination closes", async () => {
  const f = fixture();
  f.stop();
  for (const method of ["attach", "evaluate", "setVariable", "launch"])
    await assert.rejects(
      f.session.request(method),
      /DAP_SESSION_METHOD_DENIED/,
    );
  f.session.receive(frame({ type: "event", event: "terminated" }));
  assert.equal(f.session.status().state, "CLOSED");
  assert.equal(f.writes.length, 0);
  assert.equal(f.closed(), 1);
});

async function inspectableFrame(f) {
  f.stop();
  const pending = f.session.request("stackTrace");
  f.reply({
    stackFrames: [
      {
        id: 1,
        source: { path: source.path },
        line: 4,
        column: 2,
      },
    ],
  });
  return (await pending).frames[0];
}

test("local inspection uses issued frame keys and separately admitted names", async () => {
  const f = fixture(() => ({
    passiveInspectionVerified: true,
    names: ["count", "ready", "message"],
  }));
  const current = await inspectableFrame(f);
  await assert.rejects(
    f.session.request("inspectLocals", { inspectionKey: "not-issued" }),
    /DAP_LOCAL_INSPECTION_DENIED/,
  );
  const result = f.session.request("inspectLocals", {
    inspectionKey: current.inspectionKey,
  });
  assert.deepEqual(f.writes.at(-1).arguments, { frameId: 1 });
  assert.equal(f.writes.at(-1).command, "scopes");
  f.reply({
    scopes: [
      {
        presentationHint: "locals",
        expensive: false,
        variablesReference: 8,
      },
      {
        presentationHint: "globals",
        expensive: false,
        variablesReference: 99,
      },
    ],
  });
  await new Promise(setImmediate);
  assert.equal(f.writes.at(-1).command, "variables");
  assert.deepEqual(f.writes.at(-1).arguments, {
    variablesReference: 8,
    start: 0,
    count: 64,
  });
  f.reply({
    variables: [
      { name: "count", value: "12", variablesReference: 0 },
      { name: "ready", value: "true", variablesReference: 0 },
      { name: "message", value: "private text", variablesReference: 0 },
      { name: "secret", value: "private token", variablesReference: 0 },
    ],
  });
  assert.deepEqual(await result, {
    locals: [
      { name: "count", preview: "12", status: "SCALAR_PREVIEW" },
      { name: "message", preview: null, status: "WITHHELD" },
      { name: "ready", preview: "true", status: "SCALAR_PREVIEW" },
    ],
    valuesAreAdapterReported: true,
    rawStringsExposed: false,
  });
  f.session.close();
});

test("new stopped generation invalidates all old inspection keys", async () => {
  const f = fixture(() => ({
    passiveInspectionVerified: true,
    names: ["count"],
  }));
  const first = await inspectableFrame(f);
  const second = await inspectableFrame(f);
  assert.notEqual(first.inspectionKey, second.inspectionKey);
  const before = f.writes.length;
  await assert.rejects(
    f.session.request("inspectLocals", { inspectionKey: first.inspectionKey }),
    /DAP_LOCAL_INSPECTION_DENIED/,
  );
  assert.equal(f.writes.length, before);
  f.session.close();
});

test("revoked local consent during scope request prevents variable access", async () => {
  let allowed = true;
  const f = fixture(() => ({
    passiveInspectionVerified: allowed,
    names: ["count"],
  }));
  const current = await inspectableFrame(f);
  const pending = assert.rejects(
    f.session.request("inspectLocals", {
      inspectionKey: current.inspectionKey,
    }),
    /DAP_LOCAL_INSPECTION_UNVERIFIED/,
  );
  const before = f.writes.length;
  allowed = false;
  f.reply({
    scopes: [
      {
        presentationHint: "locals",
        expensive: false,
        variablesReference: 8,
      },
    ],
  });
  await pending;
  assert.equal(f.writes.length, before);
  assert.equal(f.session.status().state, "CLOSED");
});

test("without explicit passive-inspection policy no frame key is issued", async () => {
  const f = fixture();
  const current = await inspectableFrame(f);
  assert.equal(current.inspectionKey, undefined);
  await assert.rejects(
    f.session.request("inspectLocals", { inspectionKey: "not-issued" }),
    /DAP_LOCAL_INSPECTION_DENIED/,
  );
  assert.equal(f.writes.length, 1);
  f.session.close();
});

test("pause requires observed continued event and separate host approval", async () => {
  const denied = fixture();
  denied.stop();
  const first = denied.session.request("next");
  denied.reply(
    {},
    {
      type: "event",
      event: "continued",
      body: { threadId: 7 },
    },
  );
  assert.deepEqual(await first, { state: "RUNNING" });
  await assert.rejects(
    denied.session.request("pause"),
    /DAP_PAUSE_NOT_APPROVED/,
  );
  assert.equal(denied.writes.length, 1);
  denied.session.close();

  const approved = fixture(undefined, () => true);
  approved.stop();
  const step = approved.session.request("next");
  approved.reply(
    {},
    {
      type: "event",
      event: "continued",
      body: { threadId: 7 },
    },
  );
  assert.deepEqual(await step, { state: "RUNNING" });
  const pause = approved.session.request("pause");
  assert.equal(approved.writes.at(-1).command, "pause");
  assert.deepEqual(approved.writes.at(-1).arguments, { threadId: 7 });
  approved.reply(
    {},
    {
      type: "event",
      event: "stopped",
      body: { threadId: 7 },
    },
  );
  assert.deepEqual(await pause, { state: "STOPPED" });
  assert.equal(approved.session.status().stoppedThread, 7);
  approved.session.close();
});

test("pause response does not imply a stopped thread or allow a replay", async () => {
  const f = fixture(undefined, () => true);
  f.stop();
  const step = f.session.request("continue");
  f.reply(
    {},
    {
      type: "event",
      event: "continued",
      body: { threadId: 7 },
    },
  );
  await step;
  await assert.rejects(
    f.session.request("pause", { threadId: 9 }),
    /DAP_PAUSE_ARGUMENTS_DENIED/,
  );
  const pause = f.session.request("pause");
  f.reply({});
  assert.deepEqual(await pause, { state: "AWAITING_STOP" });
  await assert.rejects(f.session.request("threads"), /DAP_STOP_REQUIRED/);
  await assert.rejects(
    f.session.request("pause"),
    /DAP_RUNNING_THREAD_NOT_VERIFIED/,
  );
  assert.equal(f.writes.length, 2);
  f.session.close();
});

test("missing or foreign continued-thread ID cannot authorize a pause", async () => {
  for (const variant of ["missing", "foreign", "reply-only"]) {
    const f = fixture(undefined, () => true);
    f.stop();
    const step = f.session.request("next");
    if (variant === "reply-only") f.reply({});
    else
      f.reply(
        {},
        {
          type: "event",
          event: "continued",
          body: variant === "missing" ? {} : { threadId: 8 },
        },
      );
    await step;
    await assert.rejects(
      f.session.request("pause"),
      /DAP_RUNNING_THREAD_NOT_VERIFIED/,
    );
    assert.equal(f.writes.length, 1);
    f.session.close();
  }
});

test("revoking pause grant denies without contacting the adapter", async () => {
  let allowed = true;
  const f = fixture(undefined, () => allowed);
  f.stop();
  const step = f.session.request("continue");
  f.reply(
    {},
    {
      type: "event",
      event: "continued",
      body: { threadId: 7 },
    },
  );
  await step;
  allowed = false;
  await assert.rejects(f.session.request("pause"), /DAP_PAUSE_NOT_APPROVED/);
  assert.equal(f.writes.length, 1);
  f.session.close();
});
