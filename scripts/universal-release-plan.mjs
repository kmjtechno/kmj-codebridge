#!/usr/bin/env node
// This CLI reads bounded report JSON from stdin. It never dispatches workflows,
// starts services, invokes an adapter, changes policy, or accesses credentials.
import {
  planUniversalRelease,
  RELEASE_REPORT_GATES,
  UNIVERSAL_RELEASE_PROJECTS,
} from "../src/universal-release-plan.js";

import { planUniversalCi } from "../src/universal-release-ci-plan.js";
import { diagnoseMainPlatformAdmission } from "../src/main-platform-release-preflight.js";

const MAX_INPUT = 128 * 1024;

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--list") {
    console.log(
      JSON.stringify({
        schemaVersion: 1,
        state: "INVENTORY_ONLY",
        authorization: "NONE",
        projects: UNIVERSAL_RELEASE_PROJECTS,
        reportGates: RELEASE_REPORT_GATES,
      }),
    );
    return;
  }
  if (
    args.length !== 1 ||
    !["--plan", "--ci-plan", "--main-platform-admission"].includes(args[0])
  )
    throw Error("RELEASE_CLI_ARGUMENTS_INVALID");
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_INPUT) throw Error("RELEASE_CLI_INPUT_LIMIT");
    chunks.push(chunk);
  }
  const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  console.log(
    JSON.stringify(
      args[0] === "--ci-plan"
        ? planUniversalCi(request)
        : args[0] === "--main-platform-admission"
          ? diagnoseMainPlatformAdmission(request)
          : planUniversalRelease(request),
    ),
  );
}

main().catch((error) => {
  const reason = /^RELEASE_[A-Z_]+$/.test(error?.message ?? "")
    ? error.message
    : "RELEASE_CLI_INPUT_INVALID";
  console.log(
    JSON.stringify({
      state: "BLOCKED",
      reason,
      authorization: "NONE",
      execution: "NOT_PERFORMED",
    }),
  );
  process.exitCode = 2;
});
