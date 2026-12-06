import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import assert from "node:assert/strict";
import { GraphMetadataCache } from "../src/repo-intelligence.js";
import { planHyperSpeed } from "../src/hyperspeed-plan.js";

const files = Array.from({ length: 128 }, (_, i) => {
  const content =
    'import "./worker.js";\n' +
    Array.from(
      { length: 32 },
      (_, j) => "function f" + i + "_" + j + "() {}",
    ).join("\n");
  return {
    content,
    sha256: createHash("sha256").update(content).digest("hex"),
  };
});
const fixture = {
  tasks: Array.from({ length: 64 }, (_, i) => ({
    id: "t" + i,
    kind: i % 4 ? "code" : "review",
    priority: i % 8,
    estimateMinutes: (i % 20) + 1,
    dependsOn: i > 7 ? ["t" + (i - 8)] : [],
    paths: ["scope" + (i % 8)],
    dataClass: "public",
  })),
  pools: [
    {
      id: "general",
      kinds: ["code", "review"],
      enabled: true,
      unitCostUsd: 0,
      remainingRequests: 64,
      requestsPerMinute: 4,
      canProcessPrivateCode: false,
      quotaVerified: false,
      mode: "cloud",
    },
    {
      id: "code",
      kinds: ["code"],
      enabled: true,
      unitCostUsd: 0,
      remainingRequests: 64,
      requestsPerMinute: 4,
      canProcessPrivateCode: false,
      quotaVerified: false,
      mode: "cloud",
    },
  ],
  capacity: { effectiveMaxConcurrent: 4, blocked: false },
};
function measure(fn) {
  const times = [];
  const cpu = process.cpuUsage();
  for (let i = 0; i < 20; i += 1) {
    const start = performance.now();
    fn();
    times.push(performance.now() - start);
  }
  const elapsedCpu = process.cpuUsage(cpu);
  times.sort((a, b) => a - b);
  const quantile = (q) =>
    Number(times[Math.ceil(times.length * q) - 1].toFixed(3));
  return {
    samples: times.length,
    p50Ms: quantile(0.5),
    p95Ms: quantile(0.95),
    cpuMs: (elapsedCpu.user + elapsedCpu.system) / 1000,
  };
}
const cold = measure(() => {
  const cache = new GraphMetadataCache();
  for (const file of files) cache.summarize(file, "javascript", 20);
});
const cache = new GraphMetadataCache();
for (const file of files) cache.summarize(file, "javascript", 20);
const warm = measure(() => {
  for (const file of files) {
    assert.equal(cache.summarize(file, "javascript", 8).symbols.length, 8);
  }
});
const result = planHyperSpeed(fixture);
const scheduling = measure(() => {
  assert.deepEqual(planHyperSpeed(fixture), result);
});
console.log(
  JSON.stringify(
    {
      scope: "synthetic in-process benchmark; no provider calls or live jobs",
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cold,
      warm,
      scheduling,
      graphCache: cache.status(),
      modeledWaves: result.waves.length,
      modeledScheduled: result.scheduledCount,
      rssBytesAtEnd: process.memoryUsage().rss,
    },
    null,
    2,
  ),
);
