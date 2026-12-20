import test from "node:test";
import assert from "node:assert/strict";
import { readEliteAutoOps, summarizeAutoOps } from "../src/autoops-readback.js";

const timer = [
  "LoadState=loaded",
  "FragmentPath=/etc/systemd/system/kmj-autoops.timer",
  "ActiveState=active",
  "UnitFileState=enabled",
].join("\n");
const service = [
  "LoadState=loaded",
  "FragmentPath=/etc/systemd/system/kmj-autoops.service",
  "ActiveState=inactive",
  "Result=success",
  "ExecMainCode=1",
  "ExecMainStatus=0",
  "ExecMainStartTimestampMonotonic=100",
  "ExecMainExitTimestampMonotonic=200",
].join("\n");

test("AutoOps fixed local readback proves last exit, not privileged admission", () => {
  const value = summarizeAutoOps(timer, service);
  assert.equal(value.status, "FIXED_MAINTENANCE_ACTIVE");
  assert.equal(value.lastRunSucceeded, true);
  assert.equal(value.scheduledTriggerVerified, false);
  assert.equal(value.privilegedExecutionAuthorized, false);
});

test("AutoOps refuses success for missing execution, failure or wrong unit", () => {
  for (const bad of [
    service.replace("Monotonic=200", "Monotonic=0"),
    service.replace("ExecMainStatus=0", "ExecMainStatus=1"),
    service.replace("ActiveState=inactive", "ActiveState=activating"),
    service.replace("/etc/systemd/system/", "/tmp/"),
    service.replace("Monotonic=200", "Monotonic=99"),
  ]) {
    assert.notEqual(
      summarizeAutoOps(timer, bad).status,
      "FIXED_MAINTENANCE_ACTIVE",
    );
  }
  assert.equal(
    summarizeAutoOps(
      timer.replace("UnitFileState=enabled", "UnitFileState=disabled"),
      service,
    ).timerActive,
    false,
  );
  assert.throws(() => summarizeAutoOps(timer + "\nLoadState=loaded", service));
});

test("AutoOps readback is unavailable to unrelated enrolled scopes", async () => {
  assert.equal(await readEliteAutoOps("other", "kmj-codebridge"), null);
  assert.equal(await readEliteAutoOps("kmj-codebridge-elite", "other"), null);
});
