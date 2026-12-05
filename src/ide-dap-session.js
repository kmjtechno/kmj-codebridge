// Internal controller for a trusted host's exclusively owned DAP connection.
// The host must verify the adapter, debuggee, project and root-contained source
// paths, and retain process cleanup authority. This does not launch or attach
// to processes, grant access, or publish a new MCP endpoint.
import path from "node:path";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { approvedLocalNames, readApprovedDapLocals } from "./ide-dap-locals.js";

const MAX_ID = 2147483647;
const MAX_SOURCES = 128;
const MAX_FRAMES = 32;
const MAX_THREADS = 64;
const MAX_BREAKPOINTS = 32;
const STEPS = new Set(["next", "stepIn", "stepOut", "continue"]);
const METHODS = new Set([
  "threads",
  "stackTrace",
  "setBreakpoints",
  "inspectLocals",
  "pause",
  ...STEPS,
]);

function positive(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= MAX_ID;
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeKey(key) {
  return (
    typeof key === "string" &&
    key.length > 0 &&
    key.length <= 512 &&
    !key.startsWith("/") &&
    !/[\\:\x00-\x1f\x7f]/u.test(key) &&
    key.split("/").every((part) => part && part !== "." && part !== "..")
  );
}

// Source keys are opaque project-relative identifiers. Only the trusted host
// may map them to approved local paths and independently witnessed revisions.
function checkedSources(value) {
  if (!Array.isArray(value) || value.length > MAX_SOURCES)
    throw Error("DAP_SOURCE_SCOPE_INVALID");
  const keys = new Set();
  const paths = new Set();
  return value.map((entry) => {
    if (
      !record(entry) ||
      !safeKey(entry.key) ||
      typeof entry.path !== "string" ||
      entry.path.length > 4096 ||
      /[\x00-\x1f\x7f]/u.test(entry.path) ||
      !path.isAbsolute(entry.path) ||
      path.normalize(entry.path) !== entry.path ||
      typeof entry.revision !== "string" ||
      !/^[a-f0-9]{64}$/.test(entry.revision) ||
      keys.has(entry.key) ||
      paths.has(entry.path)
    )
      throw Error("DAP_SOURCE_SCOPE_INVALID");
    keys.add(entry.key);
    paths.add(entry.path);
    return {
      key: entry.key,
      path: entry.path,
      revision: entry.revision,
    };
  });
}

function threads(body, stoppedThread) {
  if (
    !record(body) ||
    !Array.isArray(body.threads) ||
    body.threads.length > MAX_THREADS
  )
    throw Error("DAP_THREADS_INVALID");
  const seen = new Set();
  const result = body.threads.map((thread) => {
    if (!record(thread) || !positive(thread.id) || seen.has(thread.id))
      throw Error("DAP_THREADS_INVALID");
    seen.add(thread.id);
    return { id: thread.id, stopped: thread.id === stoppedThread };
  });
  if (!seen.has(stoppedThread)) throw Error("DAP_STOP_THREAD_UNVERIFIED");
  return { threads: result };
}

function stack(body, sources) {
  if (
    !record(body) ||
    !Array.isArray(body.stackFrames) ||
    body.stackFrames.length > MAX_FRAMES
  )
    throw Error("DAP_STACK_INVALID");
  const seen = new Set();
  const frames = [];
  for (const frame of body.stackFrames) {
    if (!record(frame) || !positive(frame.id) || seen.has(frame.id))
      throw Error("DAP_STACK_INVALID");
    seen.add(frame.id);
    const source = sources.find((entry) => entry.path === frame.source?.path);
    if (!source || (frame.source.sourceReference ?? 0) !== 0) continue;
    if (!positive(frame.line) || !positive(frame.column))
      throw Error("DAP_STACK_INVALID");
    // No raw names, module paths, instruction addresses or foreign source.
    frames.push({
      id: frame.id,
      sourceKey: source.key,
      revision: source.revision,
      line: frame.line,
      column: frame.column,
    });
  }
  return { frames, omittedFrames: body.stackFrames.length - frames.length };
}

function breakpoints(body, source, lines) {
  if (
    !record(body) ||
    !Array.isArray(body.breakpoints) ||
    body.breakpoints.length !== lines.length
  )
    throw Error("DAP_BREAKPOINT_REPLY_INVALID");
  return {
    sourceKey: source.key,
    revision: source.revision,
    breakpoints: body.breakpoints.map((item, index) => {
      if (
        !record(item) ||
        typeof item.verified !== "boolean" ||
        (item.source !== undefined &&
          (!record(item.source) ||
            item.source.path !== source.path ||
            (item.source.sourceReference ?? 0) !== 0)) ||
        (item.line !== undefined && !positive(item.line))
      )
        throw Error("DAP_BREAKPOINT_REPLY_INVALID");
      return {
        requestedLine: lines[index],
        verified: item.verified,
        ...(item.line === undefined ? {} : { line: item.line }),
      };
    }),
  };
}

export function createScopedDapSession({
  connection,
  authorizeSession,
  authorizeSources,
  authorizeLocals,
  authorizePause,
} = {}) {
  if (
    !connection ||
    !["request", "receive", "drainEvents", "status", "close"].every(
      (method) => typeof connection[method] === "function",
    ) ||
    typeof authorizeSession !== "function" ||
    typeof authorizeSources !== "function" ||
    (authorizeLocals !== undefined && typeof authorizeLocals !== "function") ||
    (authorizePause !== undefined && typeof authorizePause !== "function")
  )
    throw Error("DAP_SESSION_INVALID");

  let state = "AWAITING_STOP";
  let stoppedThread = null;
  let runningThread = null;
  let continuationThread = null;
  let pauseAvailable = false;
  let epoch = 0;
  let busy = false;
  const inspectionFrames = new Map();

  function advanceEpoch() {
    epoch++;
    inspectionFrames.clear();
  }

  function close() {
    if (state === "CLOSED") return;
    state = "CLOSED";
    stoppedThread = null;
    runningThread = null;
    continuationThread = null;
    pauseAvailable = false;
    advanceEpoch();
    connection.close();
  }

  function checkAuthorization() {
    let approved = false;
    try {
      approved = authorizeSession() === true;
    } catch {
      // Deny without exposing private host errors.
    }
    if (!approved) {
      close();
      throw Error("DAP_SESSION_AUTHORIZATION_LOST");
    }
    if (state === "CLOSED") throw Error("DAP_SESSION_CLOSED");
  }

  function syncEvents() {
    if (connection.status().closed) close();
    if (state === "CLOSED") return;
    const report = connection.drainEvents();
    if (report.eventOverflow) {
      close();
      return;
    }
    for (const event of report.events) {
      if (event.event === "terminated" || event.event === "exited") {
        close();
        return;
      }
      if (event.event === "stopped") {
        advanceEpoch();
        stoppedThread = positive(event.threadId) ? event.threadId : null;
        runningThread = null;
        continuationThread = null;
        pauseAvailable = stoppedThread !== null;
        state = stoppedThread === null ? "AWAITING_STOP" : "STOPPED";
      } else if (event.event === "continued") {
        advanceEpoch();
        stoppedThread = null;
        runningThread =
          positive(event.threadId) && event.threadId === continuationThread
            ? event.threadId
            : null;
        state = "RUNNING";
      } else if (event.event === "thread" || event.event === "invalidated") {
        // Conservative: a thread-list change or invalidation invalidates the
        // stop ticket. Require a new observed stopped event before inspection.
        advanceEpoch();
        stoppedThread = null;
        runningThread = null;
        continuationThread = null;
        pauseAvailable = false;
        state = "AWAITING_STOP";
      }
    }
  }

  function receive(chunk) {
    if (state === "CLOSED") return;
    checkAuthorization();
    try {
      connection.receive(chunk);
      syncEvents();
    } catch {
      close();
      throw Error("DAP_SESSION_PROTOCOL_FAILURE");
    }
  }

  // The opaque key is issued only for a source-approved stack frame in this
  // exact stop. A key is not permission: the host must separately authorize
  // passive local inspection and exact variable names on every round trip.
  async function inspectLocals(options) {
    const key = options.inspectionKey;
    const frame =
      typeof key === "string" && key.length === 36
        ? inspectionFrames.get(key)
        : null;
    if (
      !authorizeLocals ||
      !frame ||
      Object.keys(options).length !== 1 ||
      frame.epoch !== epoch
    )
      throw Error("DAP_LOCAL_INSPECTION_DENIED");

    const ticket = epoch;
    let names;
    busy = true;
    function guard() {
      checkAuthorization();
      syncEvents();
      if (state !== "STOPPED" || epoch !== ticket)
        throw Error("DAP_STOP_TICKET_STALE");
      const sources = checkedSources(authorizeSources());
      const current = sources.find((entry) => entry.key === frame.source.key);
      if (!isDeepStrictEqual(current, frame.source))
        throw Error("DAP_SOURCE_SCOPE_CHANGED");
      const allowed = approvedLocalNames(
        authorizeLocals({
          sourceKey: frame.source.key,
          revision: frame.source.revision,
          line: frame.line,
          column: frame.column,
        }),
      );
      if (names && !isDeepStrictEqual(names, allowed))
        throw Error("DAP_LOCAL_POLICY_CHANGED");
      names = allowed;
      checkAuthorization();
      syncEvents();
      if (state !== "STOPPED" || epoch !== ticket)
        throw Error("DAP_STOP_TICKET_STALE");
    }

    try {
      guard();
      return await readApprovedDapLocals({
        frameId: frame.id,
        names,
        async request(command, args) {
          guard();
          const body = await connection.request(command, args);
          guard();
          return body;
        },
      });
    } catch {
      close();
      throw Error("DAP_LOCAL_INSPECTION_UNVERIFIED");
    } finally {
      busy = false;
    }
  }

  async function pauseRunning(options) {
    if (Object.keys(options).length)
      throw Error("DAP_PAUSE_ARGUMENTS_DENIED");
    if (
      state !== "RUNNING" ||
      !positive(runningThread) ||
      !pauseAvailable
    )
      throw Error("DAP_RUNNING_THREAD_NOT_VERIFIED");

    let permitted = false;
    try {
      permitted = authorizePause?.() === true;
    } catch {
      // A failed host authorization is not a debugger permission.
    }
    if (!permitted) throw Error("DAP_PAUSE_NOT_APPROVED");
    const thread = runningThread;
    const ticket = epoch;
    checkAuthorization();
    syncEvents();
    if (state !== "RUNNING" || runningThread !== thread || epoch !== ticket)
      throw Error("DAP_RUNNING_THREAD_STALE");
    try {
      permitted = authorizePause?.() === true;
    } catch {
      permitted = false;
    }
    if (!permitted) throw Error("DAP_PAUSE_NOT_APPROVED");

    busy = true;
    pauseAvailable = false;
    runningThread = null;
    continuationThread = null;
    state = "TRANSITION";
    advanceEpoch();
    try {
      await connection.request("pause", { threadId: thread });
      checkAuthorization();
      syncEvents();
      // A response is not a stopped event. A new observed stopped event
      // alone can re-enable stack/variable inspection or another pause.
      if (state === "TRANSITION") state = "AWAITING_STOP";
      return { state };
    } catch {
      close();
      throw Error("DAP_SESSION_REQUEST_UNVERIFIED");
    } finally {
      busy = false;
    }
  }

  async function request(method, options = {}) {
    if (busy) throw Error("DAP_SESSION_BUSY");
    if (!METHODS.has(method) || !record(options))
      throw Error("DAP_SESSION_METHOD_DENIED");
    checkAuthorization();
    syncEvents();
    if (method === "pause") return pauseRunning(options);
    if (state !== "STOPPED") throw Error("DAP_STOP_REQUIRED");
    if (method === "inspectLocals") return inspectLocals(options);

    // All command parameters are reconstructed, never passed through from
    // the caller. No attach, evaluate, conditions, logpoints or mutation of
    // debuggee variables is admitted.
    const thread = stoppedThread;
    const ticket = epoch;
    const stepping = STEPS.has(method);
    const hasSources = method === "stackTrace" || method === "setBreakpoints";
    let sources, source, lines;
    let args = {};
    if (method === "setBreakpoints") {
      if (
        Object.keys(options).some(
          (key) => key !== "sourceKey" && key !== "lines",
        ) ||
        !safeKey(options.sourceKey) ||
        !Array.isArray(options.lines) ||
        options.lines.length > MAX_BREAKPOINTS ||
        !options.lines.every(positive) ||
        new Set(options.lines).size !== options.lines.length
      )
        throw Error("DAP_BREAKPOINT_REQUEST_DENIED");
      lines = [...options.lines];
    } else if (Object.keys(options).length)
      throw Error("DAP_SESSION_ARGUMENTS_DENIED");

    if (hasSources) {
      sources = checkedSources(authorizeSources());
      if (method === "setBreakpoints") {
        source = sources.find((entry) => entry.key === options.sourceKey);
        if (!source) throw Error("DAP_SOURCE_DENIED");
        args = {
          source: { path: source.path },
          breakpoints: lines.map((line) => ({ line })),
          sourceModified: false,
        };
      } else {
        args = { threadId: thread, startFrame: 0, levels: MAX_FRAMES };
      }
    } else if (stepping) args = { threadId: thread };

    checkAuthorization();
    syncEvents();
    if (state !== "STOPPED" || epoch !== ticket)
      throw Error("DAP_STOP_TICKET_STALE");
    busy = true;
    if (stepping) {
      state = "TRANSITION";
      stoppedThread = null;
      runningThread = null;
      continuationThread = thread;
      advanceEpoch();
    }
    try {
      const body = await connection.request(method, args);
      checkAuthorization();
      syncEvents();
      if (state === "CLOSED") throw Error("DAP_SESSION_CLOSED");
      if (stepping) {
        // The response is not proof of a new stop. A stopped event that
        // arrived with the response is retained; otherwise wait for one.
        if (state === "TRANSITION") state = "RUNNING";
        return { state };
      }
      if (state !== "STOPPED" || epoch !== ticket)
        throw Error("DAP_STOP_TICKET_STALE");
      if (
        hasSources &&
        !isDeepStrictEqual(sources, checkedSources(authorizeSources()))
      )
        throw Error("DAP_SOURCE_SCOPE_CHANGED");
      checkAuthorization();
      syncEvents();
      if (state !== "STOPPED" || epoch !== ticket)
        throw Error("DAP_STOP_TICKET_STALE");
      if (method === "threads") return threads(body, thread);
      if (method === "stackTrace") {
        const result = stack(body, sources);
        inspectionFrames.clear();
        if (authorizeLocals) {
          for (const frame of result.frames) {
            const key = randomUUID();
            inspectionFrames.set(key, {
              id: frame.id,
              epoch: ticket,
              source: sources.find((entry) => entry.key === frame.sourceKey),
              line: frame.line,
              column: frame.column,
            });
            frame.inspectionKey = key;
          }
        }
        return result;
      }
      return breakpoints(body, source, lines);
    } catch {
      // An adapter failure or state-changing command with ambiguous outcome
      // must not be replayed. The host owns verified process cleanup.
      close();
      throw Error("DAP_SESSION_REQUEST_UNVERIFIED");
    } finally {
      busy = false;
    }
  }

  return Object.freeze({
    receive,
    request,
    close,
    status() {
      try {
        checkAuthorization();
        syncEvents();
      } catch {
        close();
      }
      return {
        state,
        stoppedThread,
        busy,
        transportCloseFailed: connection.status().transportCloseFailed === true,
      };
    },
  });
}
