import test from "node:test";
import assert from "node:assert/strict";
import {
  WINDOWS_NATIVE_SESSION_PROTOCOL,
  WINDOWS_NATIVE_SESSION_FRAME_MAX,
  WINDOWS_NATIVE_SESSION_REQUEST_LIMIT,
  prepareWindowsNativeSessionMessage as prepare,
  parseWindowsNativeSessionMessage as parse,
  frameWindowsNativeSessionMessage as frame,
  WindowsNativeSessionFrameDecoder,
  WindowsNativeSessionRequestSequence,
  windowsNativeSessionResponseMatches as responseMatches,
} from "../src/windows-native-session-client.js";

const binding = Object.freeze({
  transactionId: "01234567-89ab-cdef-0123-456789abcdef",
  launchId: "fedcba98-7654-3210-fedc-ba9876543210",
  nonce: "a".repeat(64),
  tenant: "kmjtechno",
  device: "p520-native",
  project: "codebridge",
  projectSetSha256: "9".repeat(64),
  sequence: 63,
  revision: "b".repeat(40),
  releaseManifestSha256: "c".repeat(64),
  nativePairManifestSha256: "d".repeat(64),
});

function request(operation = "observe", overrides = {}) {
  return {
    schema: 2,
    protocol: WINDOWS_NATIVE_SESSION_PROTOCOL,
    kind: "request",
    operation,
    transactionId: binding.transactionId,
    launchId: binding.launchId,
    nonce: binding.nonce,
    requestId: 1,
    tenant: binding.tenant,
    device: binding.device,
    project: binding.project,
    projectSetSha256: binding.projectSetSha256,
    sequence: binding.sequence,
    revision: binding.revision,
    releaseManifestSha256: binding.releaseManifestSha256,
    nativePairManifestSha256: binding.nativePairManifestSha256,
    journalSha256: "e".repeat(64),
    ...(operation === "stop_committed_predecessor"
      ? {}
      : { gatewayChallenge: "f".repeat(64) }),
    ...overrides,
  };
}

function observation(req = request(), overrides = {}) {
  return {
    ...req,
    kind: "observation",
    state:
      req.operation === "observe"
        ? "OBSERVED"
        : req.operation === "close_admission"
          ? "DRAINED"
          : "RESUMED",
    agentPid: 4242,
    admission: req.operation === "reopen_admission" ? "open" : "closed",
    activeRequests: 0,
    pendingResponses: 0,
    activeJobs: 0,
    queuedJobs: 0,
    workersIdle: true,
    gatewayTicket: "1".repeat(64),
    ...overrides,
  };
}

function failure(req = request(), code = "GATEWAY_UNAVAILABLE") {
  const { gatewayChallenge: _, ...common } = req;
  return { ...common, kind: "failure", code };
}

test("canonical v2 request matches the native portable golden contract", () => {
  const raw = prepare(request());
  const expected =
    '{"schema":2,"protocol":"KMJ_NATIVE_OWNER_SESSION_V2","kind":"request",' +
    '"operation":"observe","transactionId":"01234567-89ab-cdef-0123-456789abcdef",' +
    '"launchId":"fedcba98-7654-3210-fedc-ba9876543210",' +
    '"nonce":"' +
    "a".repeat(64) +
    '","requestId":1,' +
    '"tenant":"kmjtechno","device":"p520-native","project":"codebridge",' +
    '"projectSetSha256":"' +
    "9".repeat(64) +
    '","sequence":63,' +
    '"revision":"' +
    "b".repeat(40) +
    '",' +
    '"releaseManifestSha256":"' +
    "c".repeat(64) +
    '",' +
    '"nativePairManifestSha256":"' +
    "d".repeat(64) +
    '",' +
    '"journalSha256":"' +
    "e".repeat(64) +
    '",' +
    '"gatewayChallenge":"' +
    "f".repeat(64) +
    '"}';
  assert.equal(raw.toString(), expected);
  assert.deepEqual(parse(raw), request());
  const reversed = Object.fromEntries(Object.entries(request()).reverse());
  assert.deepEqual(prepare(reversed), raw);
  assert.throws(() => parse(Buffer.from(JSON.stringify(reversed))));
  assert.equal(Object.isFrozen(parse(raw)), true);
  assert.equal(Object.hasOwn(parse(raw), "authenticated"), false);
  assert.equal(Object.hasOwn(parse(raw), "activationVerified"), false);
});

test("every operation has a closed request/response form", () => {
  for (const op of ["observe", "close_admission", "reopen_admission"]) {
    const req = request(op);
    const response = observation(req);
    assert.deepEqual(parse(prepare(response)), response);
    assert.equal(responseMatches(req, response), true);
    assert.equal(responseMatches(req, failure(req)), true);
  }
  const req = request("stop_committed_predecessor");
  const ack = { ...req, kind: "ack", status: "STOPPING" };
  assert.deepEqual(parse(prepare(ack)), ack);
  assert.equal(responseMatches(req, ack), true);
  assert.throws(() => prepare({ ...req, gatewayChallenge: "f".repeat(64) }));
  assert.throws(() => prepare({ ...ack, gatewayTicket: "1".repeat(64) }));
  assert.throws(() => prepare(observation(req)));
});

test("wire parser rejects duplicate, reordered, escaped and noncanonical encodings", () => {
  const raw = prepare(request()).toString();
  const invalid = [
    raw + "\n",
    " " + raw,
    raw.replace('"schema":2', '"schema":2,"schema":2'),
    raw.replace('"requestId":1', '"requestId":1.0'),
    raw.replace('"requestId":1', '"requestId":1e0'),
    raw.replace('"device":"p520-native"', '"device":"p520-\\u006eative"'),
    raw.replace('"schema":2', '"schema":1'),
    raw.replace('"schema":2', '"schema":02'),
    raw.replace('"schema":2', '"schema":2,"authenticated":true'),
    raw.replace('"nonce":"', '"nonce":"\ufffd'),
  ];
  for (const value of invalid) assert.throws(() => parse(Buffer.from(value)));
  assert.throws(() =>
    parse(Buffer.concat([Buffer.from([0xff]), Buffer.from(raw)])),
  );
  assert.throws(() =>
    parse(Buffer.alloc(WINDOWS_NATIVE_SESSION_FRAME_MAX + 1)),
  );
  assert.throws(() => parse(Buffer.alloc(0)));
  assert.throws(() => parse(raw));
});

test("closed field types reject unknown authority, invalid scopes and unsafe numbers", () => {
  for (const patch of [
    { authenticated: true },
    { command: "start-service" },
    { operation: "execute" },
    { device: "../p520" },
    { tenant: "../tenant" },
    { project: "a".repeat(65) },
    { projectSetSha256: "9".repeat(63) },
    { sequence: Number.MAX_SAFE_INTEGER + 1 },
    { requestId: 1.5 },
    { requestId: 0 },
    { requestId: -0 },
    { sequence: "63" },
    { nonce: "A".repeat(64) },
    { launchId: "not-a-uuid" },
    { revision: "b".repeat(39) },
    { journalSha256: "e".repeat(63) },
    { gatewayChallenge: "f".repeat(65) },
  ])
    assert.throws(() => prepare(request("observe", patch)));
  assert.doesNotThrow(() =>
    prepare(
      request("observe", {
        sequence: Number.MAX_SAFE_INTEGER,
        requestId: Number.MAX_SAFE_INTEGER,
      }),
    ),
  );
  assert.throws(() => prepare(failure(request(), "raw path or credential")));
});

test("all identifier bindings reject a trailing newline rather than matching before it", () => {
  const value = request();
  for (const field of [
    "transactionId",
    "launchId",
    "nonce",
    "tenant",
    "device",
    "project",
    "projectSetSha256",
    "revision",
    "releaseManifestSha256",
    "nativePairManifestSha256",
    "journalSha256",
    "gatewayChallenge",
  ]) {
    const altered = { ...value, [field]: value[field] + "\n" };
    assert.throws(() => prepare(altered));
    assert.throws(() => parse(Buffer.from(JSON.stringify(altered))));
  }
});

test("DRAINED cannot conceal work, response delivery or a running worker", () => {
  const drained = observation(request("close_admission"));
  for (const field of [
    "activeRequests",
    "pendingResponses",
    "activeJobs",
    "queuedJobs",
  ])
    assert.throws(() => prepare({ ...drained, [field]: 1 }));
  assert.throws(() => prepare({ ...drained, workersIdle: false }));
  assert.throws(() => prepare({ ...drained, admission: "open" }));
  assert.doesNotThrow(() =>
    prepare({
      ...drained,
      state: "DRAINING",
      pendingResponses: 1,
    }),
  );
  assert.doesNotThrow(() =>
    prepare({
      ...drained,
      state: "BUSY_UNCHANGED",
      admission: "open",
      queuedJobs: 1,
    }),
  );
  assert.throws(() => prepare({ ...drained, state: "DRAINING" }));
  assert.throws(() =>
    prepare({
      ...drained,
      state: "BUSY_UNCHANGED",
      admission: "open",
    }),
  );
});

test("observations preserve uint32 bounds and distinguish resumed from closed", () => {
  const observed = observation();
  for (const field of [
    "agentPid",
    "activeRequests",
    "pendingResponses",
    "activeJobs",
    "queuedJobs",
  ]) {
    assert.doesNotThrow(() => prepare({ ...observed, [field]: 0xffffffff }));
    for (const value of [-1, -0, 0x100000000, 0.5, "0"])
      assert.throws(() => prepare({ ...observed, [field]: value }));
  }
  assert.throws(() => prepare({ ...observed, agentPid: 0 }));
  assert.throws(() => prepare({ ...observed, workersIdle: 1 }));
  assert.throws(() =>
    prepare({
      ...observation(request("reopen_admission")),
      admission: "closed",
    }),
  );
  // New work can arrive after a verified reopen; an open observation must not
  // falsely require zero jobs or claim that reopening itself is a drain.
  assert.doesNotThrow(() =>
    prepare({
      ...observation(request("reopen_admission")),
      activeJobs: 1,
      workersIdle: false,
    }),
  );
});

test("framing handles every split boundary and several coalesced frames", () => {
  const value = request();
  const bytes = frame(value);
  assert.equal(bytes.readUInt32LE(0), bytes.length - 4);
  for (let split = 0; split <= bytes.length; split++) {
    const messages = [];
    const decoder = new WindowsNativeSessionFrameDecoder((m) =>
      messages.push(m),
    );
    decoder.write(bytes.subarray(0, split));
    decoder.write(bytes.subarray(split));
    decoder.end();
    assert.deepEqual(messages, [value]);
  }
  const messages = [];
  const decoder = new WindowsNativeSessionFrameDecoder((m) => messages.push(m));
  decoder.write(
    Buffer.concat([bytes, frame(request("observe", { requestId: 2 }))]),
  );
  decoder.end();
  assert.deepEqual(
    messages.map((m) => m.requestId),
    [1, 2],
  );
});

test("partial or invalid frames poison the decoder without dispatch", () => {
  for (const length of [0, WINDOWS_NATIVE_SESSION_FRAME_MAX + 1, 0xffffffff]) {
    let called = false;
    const decoder = new WindowsNativeSessionFrameDecoder(() => {
      called = true;
    });
    const header = Buffer.alloc(4);
    header.writeUInt32LE(length);
    assert.throws(() => decoder.write(header), /FRAME_INVALID/);
    assert.equal(called, false);
    assert.throws(() => decoder.write(frame(request())), /SESSION_CLOSED/);
  }
  const bytes = frame(request());
  for (const split of [1, 3, 4, 5, bytes.length - 1]) {
    let called = false;
    const decoder = new WindowsNativeSessionFrameDecoder(() => {
      called = true;
    });
    decoder.write(bytes.subarray(0, split));
    assert.throws(() => decoder.end(), /FRAME_INCOMPLETE/);
    assert.equal(called, false);
    assert.throws(() => decoder.write(bytes.subarray(split)), /SESSION_CLOSED/);
  }
});

test("handler failure prevents interpreting the following bytes as another request", () => {
  let called = 0;
  const decoder = new WindowsNativeSessionFrameDecoder(() => {
    called++;
    throw new Error("untrusted error text");
  });
  assert.throws(
    () => decoder.write(Buffer.concat([frame(request()), frame(request())])),
    {
      message: "WINDOWS_NATIVE_SESSION_FRAME_INVALID",
    },
  );
  assert.equal(called, 1);
  assert.throws(() => decoder.write(frame(request())), /SESSION_CLOSED/);
});

test("response correlation rejects another launch, transaction, journal or challenge", () => {
  const req = request();
  const good = observation(req);
  for (const patch of [
    { launchId: binding.transactionId },
    { transactionId: binding.launchId },
    { requestId: 2 },
    { nonce: "0".repeat(64) },
    { tenant: "other" },
    { device: "other" },
    { project: "other" },
    { projectSetSha256: "0".repeat(64) },
    { sequence: 64 },
    { revision: "0".repeat(40) },
    { releaseManifestSha256: "0".repeat(64) },
    { nativePairManifestSha256: "0".repeat(64) },
    { journalSha256: "0".repeat(64) },
    { gatewayChallenge: "0".repeat(64) },
  ])
    assert.equal(responseMatches(req, { ...good, ...patch }), false);
  assert.equal(responseMatches(req, req), false);
  assert.equal(responseMatches(null, good), false);
});

test("request sequence allows one outstanding request and consumes exact responses", () => {
  const sequence = new WindowsNativeSessionRequestSequence(binding);
  const first = request();
  sequence.admit(first);
  sequence.finish(observation(first));
  const second = request("close_admission", {
    requestId: 2,
    gatewayChallenge: "2".repeat(64),
    journalSha256: "3".repeat(64),
  });
  sequence.admit(second);
  sequence.finish(observation(second));
  const stop = request("stop_committed_predecessor", { requestId: 3 });
  sequence.admit(stop);
  sequence.finish({ ...stop, kind: "ack", status: "STOPPING" });
});

test("overlap, replay, skipped counter and reused challenge close the session", () => {
  for (const makeSecond of [
    () => request(),
    () =>
      request("observe", { requestId: 3, gatewayChallenge: "2".repeat(64) }),
    () => request("observe", { requestId: 2 }),
    () =>
      request("observe", {
        requestId: 2,
        gatewayChallenge: "2".repeat(64),
        nonce: "0".repeat(64),
      }),
  ]) {
    const sequence = new WindowsNativeSessionRequestSequence(binding);
    sequence.admit(request());
    sequence.finish(observation());
    assert.throws(() => sequence.admit(makeSecond()), /REQUEST_UNVERIFIED/);
    assert.throws(() => sequence.admit(request()), /SESSION_CLOSED/);
  }
  const overlapping = new WindowsNativeSessionRequestSequence(binding);
  overlapping.admit(request());
  assert.throws(
    () =>
      overlapping.admit(
        request("observe", {
          requestId: 2,
          gatewayChallenge: "2".repeat(64),
        }),
      ),
    /REQUEST_UNVERIFIED/,
  );
});

test("unexpected response poisons state and request history has a bounded lifetime", () => {
  const wrong = new WindowsNativeSessionRequestSequence(binding);
  wrong.admit(request());
  assert.throws(
    () => wrong.finish(observation(request(), { requestId: 2 })),
    /RESPONSE_UNVERIFIED/,
  );
  assert.throws(() => wrong.finish(observation()), /SESSION_CLOSED/);
  const sequence = new WindowsNativeSessionRequestSequence(binding);
  for (let id = 1; id <= WINDOWS_NATIVE_SESSION_REQUEST_LIMIT; id++) {
    const req = request("observe", {
      requestId: id,
      gatewayChallenge: id.toString(16).padStart(64, "0"),
    });
    sequence.admit(req);
    sequence.finish(failure(req));
  }
  assert.throws(
    () =>
      sequence.admit(
        request("observe", {
          requestId: WINDOWS_NATIVE_SESSION_REQUEST_LIMIT + 1,
          gatewayChallenge: "f".repeat(64),
        }),
      ),
    /REQUEST_UNVERIFIED/,
  );
});
