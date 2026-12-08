// Explicit opt-in, read-only, zero-inference MCP performance evidence.
// Usage: KMJ_BENCH_MCP_URL=https://.../mcp KMJ_BENCH_TOKEN=... \\
//   KMJ_BENCH_DEVICE=... KMJ_BENCH_PROJECT=... node scripts/benchmark-read-batch.mjs
// Do not pass credentials as CLI arguments. Prints aggregate measurements only.
import { performance } from "node:perf_hooks";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { summarizeReadProbe } from "../src/read-benchmark-stats.js";

const identifier = /^[A-Za-z0-9_-]{1,64}$/;
const {
  KMJ_BENCH_MCP_URL,
  KMJ_BENCH_TOKEN,
  KMJ_BENCH_DEVICE,
  KMJ_BENCH_PROJECT,
} = process.env;

function settings() {
  if (
    !KMJ_BENCH_MCP_URL ||
    !KMJ_BENCH_TOKEN ||
    !identifier.test(KMJ_BENCH_DEVICE ?? "") ||
    !identifier.test(KMJ_BENCH_PROJECT ?? "")
  )
    throw new Error("BENCHMARK_CONFIGURATION_REQUIRED");
  const target = new URL(KMJ_BENCH_MCP_URL);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(
    target.hostname,
  );
  if (
    (target.protocol !== "https:" &&
      !(loopback && target.protocol === "http:")) ||
    target.username ||
    target.password ||
    target.search ||
    target.hash ||
    target.pathname !== "/mcp"
  )
    throw new Error("BENCHMARK_MCP_URL_NOT_ALLOWED");
  return target;
}

const observations = [
  ["autopilot_status", { limit: 1 }],
  ["project_progress", {}],
  ["policy_catalog", {}],
  ["execution_capacity", {}],
  ["chat_lane_status", {}],
  ["autopilot_status", { limit: 1 }],
  ["project_progress", {}],
  ["execution_capacity", {}],
];

async function main() {
  const url = settings();
  const client = new Client({
    name: "kmj-read-benchmark",
    version: "1.0.0",
  });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: {
          headers: { Authorization: `Bearer ${KMJ_BENCH_TOKEN}` },
        },
      }),
    );
    const samples = [];
    for (let batch = 0; batch < 13; batch++) {
      const length = batch === 12 ? 4 : 8;
      const mode = batch % 2 === 0 ? "compact" : "full";
      const calls = observations.slice(0, length).map(([tool, args], i) => ({
        key: `read-${i}`,
        tool,
        args,
      }));
      const started = performance.now();
      let passed = 0;
      let responseBytes = 0;
      try {
        const response = await client.callTool({
          name: "fast_read_batch",
          arguments: {
            device: KMJ_BENCH_DEVICE,
            project: KMJ_BENCH_PROJECT,
            responseMode: mode,
            calls,
          },
        });
        const raw = response.content?.[0]?.text;
        if (!response.isError && typeof raw === "string") {
          responseBytes = Buffer.byteLength(raw);
          const parsed = JSON.parse(raw);
          if (
            Array.isArray(parsed.results) &&
            parsed.results.length === length
          ) {
            const keys = new Set();
            for (const row of parsed.results) {
              if (
                row.key === `read-${keys.size}` &&
                row.ok === true &&
                !keys.has(row.key)
              ) {
                passed++;
                keys.add(row.key);
              } else break;
            }
          }
        }
      } catch {
        // A failure cannot include its raw error body in the benchmark.
      }
      samples.push({
        mode,
        reads: length,
        passed,
        elapsedMs: Math.round((performance.now() - started) * 100) / 100,
        responseBytes,
      });
    }
    const summary = summarizeReadProbe(samples);
    const formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    process.stdout.write(
      JSON.stringify({
        observedIST: formatter.format(new Date()),
        ...summary,
        // Run identity without token, host URL or private payload fields.
        scope: "authorized_project_read_only",
        runType: "opt_in_operator_benchmark",
        installedVersionNotAttested: true,
      }) + "\n",
    );
    if (summary.reads !== 100 || summary.failed !== 0) process.exitCode = 1;
  } finally {
    await client.close();
  }
}

main().catch(() => {
  // Deliberately do not print URL, token, parser stack or device details.
  process.stderr.write("READ_BENCHMARK_BLOCKED\n");
  process.exitCode = 1;
});
