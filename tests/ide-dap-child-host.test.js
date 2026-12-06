import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { bindOwnedDapChild } from "../src/ide-dap-child-host.js";

const script = fileURLToPath(
  new URL("./fixtures/ide-dap-stdio-fixture.mjs", import.meta.url),
);

async function waitFor(predicate) {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    if (predicate()) return;
    await delay(10);
  }
  assert.fail("expected fixture state was not observed");
}

function fixture(t, mode = "normal", overrides = {}) {
  const child = spawn(process.execPath, [script, mode], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let host;
  let stops = 0;
  let approved = true;
  let exited = false;
  const closed = new Promise((resolve) => {
    child.once("close", () => {
      exited = true;
      resolve();
    });
  });
  t.after(async () => {
    host?.close();
    if (!exited) child.kill();
    await closed;
  });

  host = bindOwnedDapChild({
    child,
    authorizeSession: () => approved,
    authorizeSources: () => [],
    stopOwnedTree() {
      stops++;
      // This fixture is a direct child with no descendants. Real adapters
      // require independently approved containment and tree cleanup.
      if (!exited) child.kill();
    },
    ...overrides,
  });
  return {
    host,
    closed,
    revoke() {
      approved = false;
    },
    stops: () => stops,
  };
}

test("owned stdio child returns framed scoped thread results", async (t) => {
  const f = fixture(t);
  await waitFor(() => f.host.status().state === "STOPPED");
  assert.deepEqual(await f.host.request("threads"), {
    threads: [{ id: 7, stopped: true }],
  });
  f.host.close();
  f.host.close();
  await f.closed;
  const status = f.host.status();
  assert.equal(status.state, "CLOSED");
  assert.equal(status.childCloseObserved, true);
  assert.equal(status.processTreeExitVerified, false);
  assert.equal(status.cleanup, "CALLBACK_RETURNED");
  assert.equal(f.stops(), 1);
  assert.doesNotMatch(JSON.stringify(status), /fixture-private/);
});

test("child reverse requests fail closed without a shell launch", async (t) => {
  const f = fixture(t, "reverse");
  await f.closed;
  assert.equal(f.host.status().state, "CLOSED");
  assert.equal(f.host.status().childCloseObserved, true);
  assert.equal(f.stops(), 1);
});

test("unanswered child requests close without replay", async (t) => {
  const f = fixture(t, "silent", { timeoutMs: 100 });
  await waitFor(() => f.host.status().state === "STOPPED");
  await assert.rejects(
    f.host.request("threads"),
    /DAP_SESSION_REQUEST_UNVERIFIED/,
  );
  await f.closed;
  assert.equal(f.host.status().state, "CLOSED");
  assert.equal(f.stops(), 1);
});

test("revoked authorization closes the owned child transport", async (t) => {
  const f = fixture(t);
  await waitFor(() => f.host.status().state === "STOPPED");
  f.revoke();
  await assert.rejects(
    f.host.request("threads"),
    /DAP_SESSION_AUTHORIZATION_LOST/,
  );
  await f.closed;
  assert.equal(f.host.status().childCloseObserved, true);
  assert.equal(f.stops(), 1);
});

test("bounded lifetime requests cleanup even without user commands", async (t) => {
  const f = fixture(t, "normal", { lifetimeMs: 1000 });
  await f.closed;
  assert.equal(f.host.status().state, "CLOSED");
  assert.equal(f.stops(), 1);
});

test("cleanup callback failure is not reported as process-tree exit", async (t) => {
  const f = fixture(t, "normal", {
    stopOwnedTree() {
      throw Error("private cleanup error");
    },
  });
  await waitFor(() => f.host.status().state === "STOPPED");
  f.host.close();
  const status = f.host.status();
  assert.equal(status.state, "CLOSED");
  assert.equal(status.cleanup, "CALLBACK_FAILED");
  assert.equal(status.processTreeExitVerified, false);
  assert.doesNotMatch(JSON.stringify(status), /private cleanup/);
});
