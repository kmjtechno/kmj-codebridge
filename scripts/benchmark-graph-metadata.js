// Synthetic, deterministic CPU benchmark. Not live MCP latency or token use.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  extractLexicalSymbols,
  relativeDependencyHints,
  GraphMetadataCache,
} from "../src/repo-intelligence.js";

const files = Array.from({ length: 300 }, (_, i) => {
  const content =
    'import "./shared.js";\n' +
    "// a deliberately long ordinary source comment\n".repeat(300) +
    Array.from(
      { length: 15 },
      (_, n) => "function fn" + i + "_" + n + "() {}",
    ).join("\n");
  return {
    content,
    sha256: createHash("sha256").update(content).digest("hex"),
  };
});
const baseline = () =>
  files.map((file) => ({
    symbols: extractLexicalSymbols(file.content, 12),
    dependencyHints: relativeDependencyHints(file.content, "javascript"),
  }));
const cache = new GraphMetadataCache();
const cached = () =>
  files.map((file) => cache.summarize(file, "javascript", 12));
const expected = baseline();
const start = performance.now();
assert.deepEqual(cached(), expected);
const coldMs = performance.now() - start;
const baselineMs = [];
const warmMs = [];
function sample(run, times) {
  const start = performance.now();
  const result = run();
  times.push(performance.now() - start);
  assert.deepEqual(result, expected);
}
for (let i = 0; i < 8; i++) {
  if (i % 2 === 0) {
    sample(baseline, baselineMs);
    sample(cached, warmMs);
  } else {
    sample(cached, warmMs);
    sample(baseline, baselineMs);
  }
}
const median = (samples) => {
  const ordered = [...samples].sort((a, b) => a - b);
  return (ordered[3] + ordered[4]) / 2;
};
assert.equal(cache.status().hits, files.length * warmMs.length);
console.log(
  JSON.stringify(
    {
      fixtureFiles: files.length,
      samples: baselineMs.length,
      scope: "synthetic_metadata_cpu_only",
      platform: process.platform,
      node: process.version,
      coldMs,
      baselineMs,
      warmMs,
      baselineMedianMs: median(baselineMs),
      warmMedianMs: median(warmMs),
      cache: cache.status(),
      identicalMetadata: true,
    },
    null,
    2,
  ),
);
