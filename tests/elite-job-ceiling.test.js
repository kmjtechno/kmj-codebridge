import assert from "node:assert/strict";
import test from "node:test";
import {
  authorizedJobConcurrency,
  refreshLicensedJobCapacity,
} from "../src/licensed-job-concurrency.js";

function grant(device, slots) {
  return {
    device,
    features: ["execute"],
    limits: { concurrent_jobs: slots },
  };
}

for (const device of ["kmj-elite-main-platform", "kmj-codebridge-elite"]) {
  test(`${device} has at most five slots across renewals`, () => {
    const runner = {};
    for (const n of [1, 4, 5, 6, 16, Number.MAX_SAFE_INTEGER, 1]) {
      const lease = grant(device, n);
      refreshLicensedJobCapacity(runner, () => lease);
      assert.equal(runner.maxConcurrent, Math.min(n, 5));
      assert.equal(lease.limits.concurrent_jobs, n);
    }
    refreshLicensedJobCapacity(runner, () => {
      throw new Error("revoked");
    });
    assert.equal(runner.maxConcurrent, 0);
    assert.equal(authorizedJobConcurrency(grant(device, "5")), 0);
    assert.equal(authorizedJobConcurrency(grant(device, 0)), 0);
    const readOnly = grant(device, 16);
    readOnly.features = ["read"];
    assert.equal(authorizedJobConcurrency(readOnly), 0);
  });
}

test("other devices retain their own signed concurrency", () => {
  for (const n of [1, 8, Number.MAX_SAFE_INTEGER]) {
    assert.equal(authorizedJobConcurrency(grant("other", n)), n);
  }
});
