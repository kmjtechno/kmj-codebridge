// Internal binding for an already started, dedicated DAP child. The trusted
// host owns verified launch, isolation and the containment handle for cleanup.
// This module accepts neither executable paths, PIDs nor launch arguments.
import { ChildProcess } from "node:child_process";
import { createDapConnection } from "./ide-dap-transport.js";
import { createScopedDapSession } from "./ide-dap-session.js";

export function bindOwnedDapChild({
  child,
  authorizeSession,
  authorizeSources,
  authorizeLocals,
  authorizePause,
  stopOwnedTree,
  timeoutMs = 5000,
  lifetimeMs = 120000,
} = {}) {
  if (
    !(child instanceof ChildProcess) ||
    !child.stdin?.writable ||
    !child.stdout?.readable ||
    !child.stderr?.readable ||
    child.exitCode !== null ||
    child.signalCode !== null ||
    typeof authorizeSession !== "function" ||
    typeof authorizeSources !== "function" ||
    (authorizeLocals !== undefined && typeof authorizeLocals !== "function") ||
    (authorizePause !== undefined && typeof authorizePause !== "function") ||
    typeof stopOwnedTree !== "function" ||
    !Number.isSafeInteger(lifetimeMs) ||
    lifetimeMs < 1000 ||
    lifetimeMs > 600000
  )
    throw Error("DAP_CHILD_HOST_INVALID");

  let admitted = false;
  try {
    admitted = authorizeSession() === true;
  } catch {
    // Never expose private host failures.
  }
  if (!admitted) throw Error("DAP_CHILD_HOST_DENIED");

  // A successful bind transfers exclusive pipe ownership. Refuse a child
  // already consumed by another protocol handler.
  if (
    child.stdout.listenerCount("data") ||
    child.stdout.listenerCount("readable") ||
    child.stderr.listenerCount("data") ||
    child.stderr.listenerCount("readable")
  )
    throw Error("DAP_CHILD_PIPES_IN_USE");

  let cleanup = "NOT_REQUESTED";
  let childCloseObserved = false;
  let deadline;
  let session;

  function closeTransport() {
    if (cleanup !== "NOT_REQUESTED") return;
    cleanup = "REQUESTED";
    clearTimeout(deadline);
    // No replay even if a write reached the adapter before the pipe failed.
    child.stdin.destroy();
    try {
      // The callback is bound by the trusted host to its owned containment
      // handle. A numeric PID from the adapter is never consulted.
      Promise.resolve(stopOwnedTree()).then(
        () => {
          cleanup = "CALLBACK_RETURNED";
        },
        () => {
          cleanup = "CALLBACK_FAILED";
        },
      );
    } catch {
      cleanup = "CALLBACK_FAILED";
    }
  }

  const connection = createDapConnection({
    timeoutMs,
    closeTransport,
    write(frame) {
      if (!child.stdin.writable || child.stdin.destroyed)
        throw Error("DAP_CHILD_PIPE_CLOSED");
      const accepted = child.stdin.write(frame, (error) => {
        if (error) session.close();
      });
      // Bound buffered writes. Even a rejected write may already have been
      // delivered: close rather than retry a state-changing request.
      if (!accepted) throw Error("DAP_CHILD_BACKPRESSURE");
    },
  });
  session = createScopedDapSession({
    connection,
    authorizeSession,
    authorizeSources,
    authorizeLocals,
    authorizePause,
  });

  function onStdout(chunk) {
    try {
      session.receive(chunk);
    } catch {
      session.close();
    }
  }
  function onFault() {
    session.close();
  }
  function discardStderr() {
    // Drain, but never retain or forward adapter stderr.
  }
  child.stdin.on("error", onFault);
  child.stdout.on("error", onFault);
  child.stderr.on("error", onFault);
  child.on("error", onFault);
  child.once("exit", onFault);
  child.stdout.on("data", onStdout);
  child.stderr.on("data", discardStderr);
  child.once("close", () => {
    childCloseObserved = true;
    session.close();
    child.stdout.off("data", onStdout);
    child.stderr.off("data", discardStderr);
  });
  deadline = setTimeout(onFault, lifetimeMs);
  deadline.unref();

  return Object.freeze({
    request: session.request,
    close: session.close,
    status() {
      return {
        ...session.status(),
        cleanup,
        childCloseObserved,
        // Callback settlement or direct-child close is not proof that all
        // descendants exited. Only the trusted host can establish that.
        processTreeExitVerified: false,
      };
    },
  });
}
