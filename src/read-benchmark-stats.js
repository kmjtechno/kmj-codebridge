// Deterministic observational statistics for an opt-in read-only MCP probe.
// No token, path, response contents, tool arguments or error message is kept.
export function nearestRank(values, percentile) {
  if (!Array.isArray(values) || values.length === 0) return null;
  if (
    !(percentile > 0 && percentile <= 1) ||
    values.some((v) => !Number.isFinite(v) || v < 0)
  )
    throw new Error("INVALID_BENCHMARK_SAMPLE");
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.ceil(percentile * ordered.length) - 1];
}

// A failed read must not erase successes later in the SAME batch. If the
// envelope shape/key/tool ordering is wrong, treat all entries as unverified.
export function countSuccessfulReadResults(results, calls) {
  if (
    !Array.isArray(results) ||
    !Array.isArray(calls) ||
    calls.length < 1 ||
    calls.length > 8 ||
    results.length !== calls.length ||
    results.some(
      (row, i) =>
        !row ||
        row.key !== calls[i].key ||
        row.tool !== calls[i].tool ||
        typeof row.ok !== "boolean",
    )
  )
    return 0;
  return results.filter((row) => row.ok === true).length;
}

export function summarizeReadProbe(samples) {
  if (
    !Array.isArray(samples) ||
    samples.some(
      (s) =>
        !s ||
        !["compact", "full"].includes(s.mode) ||
        !Number.isSafeInteger(s.reads) ||
        s.reads < 1 ||
        s.reads > 8 ||
        !Number.isSafeInteger(s.passed) ||
        s.passed < 0 ||
        s.passed > s.reads ||
        !Number.isFinite(s.elapsedMs) ||
        s.elapsedMs < 0 ||
        !Number.isSafeInteger(s.responseBytes) ||
        s.responseBytes < 0,
    )
  )
    throw new Error("INVALID_BENCHMARK_SAMPLE");
  const report = {};
  for (const mode of ["compact", "full"]) {
    const rows = samples.filter((s) => s.mode === mode);
    report[mode] = {
      batches: rows.length,
      reads: rows.reduce((sum, row) => sum + row.reads, 0),
      passed: rows.reduce((sum, row) => sum + row.passed, 0),
      failed: rows.reduce((sum, row) => sum + row.reads - row.passed, 0),
      batchP50Ms: nearestRank(
        rows.map((row) => row.elapsedMs),
        0.5,
      ),
      batchP95Ms: nearestRank(
        rows.map((row) => row.elapsedMs),
        0.95,
      ),
      responseP50Bytes: nearestRank(
        rows.map((row) => row.responseBytes),
        0.5,
      ),
      responseP95Bytes: nearestRank(
        rows.map((row) => row.responseBytes),
        0.95,
      ),
      totalResponseBytes: rows.reduce((sum, row) => sum + row.responseBytes, 0),
    };
  }
  return {
    probe: "kmj.read_only_batch_observation",
    version: 1,
    reads: samples.reduce((sum, row) => sum + row.reads, 0),
    passed: samples.reduce((sum, row) => sum + row.passed, 0),
    failed: samples.reduce((sum, row) => sum + row.reads - row.passed, 0),
    byMode: report,
    limitations: [
      "MCP connector wall time per batch, not per-read LAN latency",
      "Live server state and different sample sizes prevent causal speed claims",
      "No inference, signing, release or autonomous task execution",
    ],
  };
}
