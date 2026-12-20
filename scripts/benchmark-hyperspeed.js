import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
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
const BASELINE = "b9719052c8e27201623540672c118111a1a03f87";
function revision(root) {
  return execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  }).trim();
}
function profile(Cache, plan, sha) {
  const cold = measure(() => {
    const cache = new Cache();
    for (const file of files) cache.summarize(file, "javascript", 20);
  });
  const cache = new Cache();
  for (const file of files) cache.summarize(file, "javascript", 20);
  const warm = measure(() => {
    for (const file of files) {
      assert.equal(cache.summarize(file, "javascript", 8).symbols.length, 8);
    }
  });
  const result = plan(fixture);
  const scheduling = measure(() => {
    assert.deepEqual(plan(fixture), result);
  });
  const scarce = {
    tasks: [
      { ...fixture.tasks[1], id: "flexible", priority: 100, paths: ["a"] },
      { ...fixture.tasks[0], id: "reviewer", priority: 0, paths: ["b"] },
    ],
    pools: [
      {
        ...fixture.pools[0],
        id: "a-shared",
        remainingRequests: 1,
        requestsPerMinute: 1,
      },
      {
        ...fixture.pools[1],
        id: "b-code",
        remainingRequests: 1,
        requestsPerMinute: 1,
      },
    ],
    capacity: { effectiveMaxConcurrent: 2, blocked: false },
  };
  const scarceResult = plan(scarce);
  return {
    revision: sha,
    cold,
    warm,
    scheduling,
    graphCache: cache.status(),
    modeledWaves: result.waves.length,
    modeledScheduled: result.scheduledCount,
    scarcePoolScheduled: scarceResult.scheduledCount,
    scarcePoolWaves: scarceResult.waves.length,
  };
}

const args = process.argv.slice(2);
let baseline = null;
if (args.length) {
  assert.equal(args.length, 2, "expected --baseline-root PATH");
  assert.equal(args[0], "--baseline-root");
  const root = path.resolve(args[1]);
  assert.equal(revision(root), BASELINE, "baseline revision mismatch");
  assert.equal(
    execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], {
      cwd: root,
      encoding: "utf8",
    }).trim(),
    "",
    "baseline checkout must be clean",
  );
  const { GraphMetadataCache: Cache } = await import(
    pathToFileURL(path.join(root, "src", "repo-intelligence.js")).href
  );
  const { planHyperSpeed: plan } = await import(
    pathToFileURL(path.join(root, "src", "hyperspeed-plan.js")).href
  );
  baseline = profile(Cache, plan, BASELINE);
}
const candidate = profile(
  GraphMetadataCache,
  planHyperSpeed,
  revision(process.cwd()),
);
console.log(
  "KMJ_HYPERSPEED_BENCHMARK=" +
    JSON.stringify({
      scope: "synthetic in-process benchmark; no provider calls or live jobs",
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      baseline,
      candidate,
      rssBytesAtEnd: process.memoryUsage().rss,
    }),
);
