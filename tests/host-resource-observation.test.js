import test from "node:test";
import assert from "node:assert/strict";
import {
  parsePsiAvg10,
  createLinuxHostProbe,
} from "../src/host-resource-observation.js";

test("PSI parser accepts only one valid bounded avg10 sample", () => {
  assert.equal(
    parsePsiAvg10("some avg10=0.17 avg60=0.20 avg300=0.3 total=123\n", "some"),
    0.17,
  );
  for (const value of [
    "",
    "some avg10=101",
    "some avg10=NaN",
    "full avg10=0.1",
    "some avg10=1\nsome avg10=2",
  ]) {
    assert.equal(parsePsiAvg10(value, "some"), null);
  }
});

test("no production or enrollment receipt cannot prove host readiness", () => {
  const probe = createLinuxHostProbe({
    stateDirectory: process.cwd(),
    enrollmentReceipt: () => false,
    productionReceipt: () => null,
  });
  const result = probe();
  assert.equal(result.aggregateVerified, false);
  assert.equal(result.pressureHealthy, false);
});
