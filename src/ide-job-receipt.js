import { createHash } from "node:crypto";

// A concise, secret-minimizing IDE receipt. The runner attests execution state,
// not the truth of arbitrary PASS lines printed by untrusted project code.
const ALLOWED_PREFIXES = [
  "CTEST_",
  "BUILD_",
  "HARDWARE_",
  "WEBCAM_",
  "CAMERA_",
  "FISHEYE_",
  "CALIBRATION_",
  "T07_",
  "UI_QA_",
  "ORIGINAL_",
  "INTEGRATION_",
  "TEST_",
];
const ALLOWED_KEYS = new Set(["EXACT_SOURCE_SHA", "EXACT_UI_SOURCE_SHA"]);
const SENSITIVE =
  /(?:TOKEN|SECRET|PASSWORD|CREDENTIAL|PRIVATE|BEARER|AUTH|API_KEY|KEY_FILE)/i;
const SAFE_STATUS =
  /^(?:PASS|FAIL|YES|NO|NONE|UNKNOWN|PENDING|BLOCKED|UNTOUCHED|NOT_RUN|NOT_VERIFIED|NO_RELEASE|PASS_[0-9]{1,3}_OF_[0-9]{1,3})$/;
const EXACT_SHA = /^[a-f0-9]{40}$/;
const MAX_MARKERS = 16;
const MAX_OUTPUT_BYTES = 32768;

// Node's spec and TAP reporters emit the same ordered numeric footer. Require
// a complete, internally consistent block, never join counts across runs.
function nodeTestSummary(lines, index, header) {
  const start = /^(ℹ|#) tests (\d{1,7})$/u.exec(header);
  if (!start) return null;
  const fields = ["suites", "pass", "fail", "cancelled", "skipped", "todo"];
  const counts = [];
  for (let i = 0; i < fields.length; i++) {
    const match =
      /^(ℹ|#) (suites|pass|fail|cancelled|skipped|todo) (\d{1,7})$/u.exec(
        lines[index + i + 1] ?? "",
      );
    if (!match || match[1] !== start[1] || match[2] !== fields[i]) return null;
    counts.push(Number(match[3]));
  }
  const total = Number(start[2]);
  const [suites, passed, failed, cancelled, skipped, todo] = counts;
  if (total !== passed + failed + cancelled + skipped + todo) return null;
  return {
    framework: "node",
    total,
    suites,
    passed,
    failed,
    cancelled,
    skipped,
    todo,
  };
}

const PHPUNIT_FIELDS = {
  Failures: "failed",
  Errors: "errors",
  Skipped: "skipped",
  Incomplete: "incomplete",
  Risky: "risky",
  Warnings: "warnings",
  Deprecations: "deprecations",
  Notices: "notices",
};

function phpunitTestSummary(line) {
  const ok = /^OK \((\d{1,7}) tests?, (\d{1,7}) assertions?\)$/.exec(line);
  if (ok) {
    const total = Number(ok[1]);
    return {
      framework: "phpunit",
      total,
      assertions: Number(ok[2]),
      passed: total,
      failed: 0,
      errors: 0,
    };
  }
  const match = /^Tests: (\d{1,7}), Assertions: (\d{1,7})(.*)$/.exec(line);
  if (!match) return null;
  const result = {
    framework: "phpunit",
    total: Number(match[1]),
    assertions: Number(match[2]),
  };
  if (!match[3]) return result;
  if (!match[3].startsWith(", ")) return null;
  const parts = match[3].slice(2).split(", ");
  if (parts.length > Object.keys(PHPUNIT_FIELDS).length) return null;
  for (const part of parts) {
    const item = /^([A-Za-z]+): (\d{1,7})$/.exec(part);
    if (!item || !Object.hasOwn(PHPUNIT_FIELDS, item[1])) return null;
    const key = PHPUNIT_FIELDS[item[1]];
    if (Object.hasOwn(result, key)) return null;
    result[key] = Number(item[2]);
    if (
      ["failed", "errors", "skipped", "incomplete", "risky"].includes(key) &&
      result[key] > result.total
    )
      return null;
  }
  // A non-OK footer can include overlapping outcome categories. Never
  // fabricate a passed count by subtracting those reported counts.
  return result;
}

// Numeric-only, framework-specific summaries. The source is untrusted log
// text, not an attestation of which tests actually ran. Keep the last
// summary per framework, never sum repeated banners or copy arbitrary lines.
export function compactTestSummaries(output) {
  const summaries = new Map();
  const fields = {
    passed: "passed",
    failed: "failed",
    skipped: "skipped",
    error: "errors",
    errors: "errors",
    xfailed: "xfailed",
    xpassed: "xpassed",
    deselected: "deselected",
    "subtests passed": "subtestsPassed",
    warning: "warnings",
    warnings: "warnings",
  };
  const lines = output
    .slice(-MAX_OUTPUT_BYTES)
    .split(/\r?\n/)
    .map((line) => line.trim());
  for (const [index, line] of lines.entries()) {
    if (/^(?:ℹ|#) tests(?:\s|$)/u.test(line)) {
      // An incomplete later footer invalidates an earlier reported run.
      summaries.delete("node");
      const summary = nodeTestSummary(lines, index, line);
      if (summary) summaries.set("node", summary);
      continue;
    }
    if (line.startsWith("Tests:") || line.startsWith("OK (")) {
      summaries.delete("phpunit");
      const summary = phpunitTestSummary(line);
      if (summary) summaries.set("phpunit", summary);
      continue;
    }
    let match =
      /^(\d{1,3})% tests passed, (\d{1,7}) tests? failed out of (\d{1,7})$/.exec(
        line,
      );
    if (match) {
      const [percent, failed, total] = match.slice(1).map(Number);
      if (percent <= 100 && failed <= total && total > 0)
        summaries.set("ctest", {
          framework: "ctest",
          total,
          failed,
          passed: total - failed,
        });
      continue;
    }
    match =
      /^test result: (?:ok|FAILED)\. (\d{1,7}) passed; (\d{1,7}) failed; (\d{1,7}) ignored; (\d{1,7}) measured; (\d{1,7}) filtered out(?:; finished in [\d.]+s)?$/.exec(
        line,
      );
    if (match) {
      const [passed, failed, ignored, measured, filteredOut] = match
        .slice(1)
        .map(Number);
      summaries.set("cargo", {
        framework: "cargo",
        passed,
        failed,
        ignored,
        measured,
        filteredOut,
      });
      continue;
    }
    match = /^(?:=+ )?(.+) in \d+(?:\.\d+)?s(?: =+)?$/.exec(line);
    if (!match) continue;
    const summary = { framework: "pytest" };
    const parts = match[1].split(", ");
    if (parts.length > 11) continue;
    let valid = true;
    for (const item of parts) {
      const count = /^(\d{1,7}) (.+)$/.exec(item);
      if (
        !count ||
        !Object.hasOwn(fields, count[2]) ||
        Object.hasOwn(summary, fields[count[2]])
      ) {
        valid = false;
        break;
      }
      summary[fields[count[2]]] = Number(count[1]);
    }
    if (valid) summaries.set("pytest", summary);
  }
  return [...summaries.values()];
}

// The existing native Studio profiles produce a private PNG handle, never
// image bytes. Accept a complete, successful capture receipt only. Printed
// fields are untrusted hints; the separate scoped image tool verifies the file.
function desktopEvidenceHint(job, output) {
  if (
    !/^command:studio_desktop_capture:(?:debug|release):inspect$/.test(
      job.gate ?? "",
    ) ||
    job.state !== "succeeded" ||
    job.exitCode !== 0 ||
    job.truncated === true
  )
    return null;
  const fields = new Map();
  for (const line of output.split(/\r?\n/)) {
    const m =
      /^(DESKTOP_EVIDENCE_ID|DESKTOP_EVIDENCE_SHA256|DESKTOP_EVIDENCE_BYTES|DESKTOP_CAPTURE|DESKTOP_SCREENSHOT_TRANSFER)=(.*)$/.exec(
        line,
      );
    if (!m) continue;
    if (fields.has(m[1])) return null;
    fields.set(m[1], m[2]);
  }
  const evidenceId = fields.get("DESKTOP_EVIDENCE_ID");
  const expectedSha256 = fields.get("DESKTOP_EVIDENCE_SHA256");
  const bytes = fields.get("DESKTOP_EVIDENCE_BYTES");
  if (
    !/^[a-f0-9]{32}$/.test(evidenceId ?? "") ||
    !/^[a-f0-9]{64}$/.test(expectedSha256 ?? "") ||
    !/^[1-9][0-9]{0,6}$/.test(bytes ?? "") ||
    Number(bytes) < 33 ||
    Number(bytes) > 1200000 ||
    fields.get("DESKTOP_CAPTURE") !== "LOCAL_PNG_ONLY" ||
    fields.get("DESKTOP_SCREENSHOT_TRANSFER") !== "NOT_ATTEMPTED"
  )
    return null;
  return {
    evidenceId,
    expectedSha256,
    bytes: Number(bytes),
    reportedOnly: true,
    imageVerified: false,
    imageTransferred: false,
    verificationTool: "studio_desktop_evidence_image",
  };
}

const DESKTOP_BLOCKERS = new Set([
  "DESKTOP_INTERACTIVE_SESSION_REQUIRED",
  "DESKTOP_INPUT_UNAVAILABLE",
  "DESKTOP_NOT_DEFAULT",
  "DESKTOP_FOREGROUND_REQUIRED",
  "DESKTOP_FOREGROUND_NOT_APPROVED_TARGET",
  "DESKTOP_APPROVED_WINDOW_NOT_UNIQUE",
  "DESKTOP_WINDOW_NOT_VISIBLE",
  "DESKTOP_UIA_ROOT_UNVERIFIED",
  "DESKTOP_FOCUS_DENIED",
  "DESKTOP_CAPTURE_FAILED",
  "DESKTOP_CAPTURE_TRANSPORT_BUDGET",
  "DESKTOP_EVIDENCE_ACL",
  "DESKTOP_EVIDENCE_RETENTION_LIMIT",
  "DESKTOP_TARGET_CHANGED",
  "DESKTOP_UIA_UNVERIFIED",
]);

function desktopBlockerHint(job, output) {
  if (
    !/^command:studio_desktop_(?:ui|capture):(?:debug|release):inspect$/.test(
      job.gate ?? "",
    ) ||
    job.state !== "failed" ||
    job.exitCode !== 1 ||
    job.truncated === true
  )
    return null;
  const lines = output
    .split(/\r?\n/)
    .filter((line) => line.startsWith("DESKTOP_BLOCKED="));
  if (lines.length !== 1) return null;
  const code = lines[0].slice("DESKTOP_BLOCKED=".length);
  return DESKTOP_BLOCKERS.has(code) ? { code, reportedOnly: true } : null;
}

export function compactIdeJobReceipt(job) {
  if (
    !job ||
    typeof job.id !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(job.id)
  )
    throw new Error("IDE_JOB_INVALID");
  const validStates = new Set([
    "queued",
    "running",
    "succeeded",
    "failed",
    "cancelled",
    "timed_out",
    "interrupted",
  ]);
  const state = validStates.has(job.state) ? job.state : "unknown";
  const output =
    typeof job.output === "string" ? job.output.slice(-MAX_OUTPUT_BYTES) : "";
  const markers = new Map();
  let repeatedMarkers = 0;
  for (const raw of output.split(/\r?\n/)) {
    const match = /^([A-Z][A-Za-z0-9_]{2,63})=([A-Za-z0-9_.:-]{1,80})$/.exec(
      raw.trim(),
    );
    if (!match) continue;
    const [, key, value] = match;
    if (
      SENSITIVE.test(key) ||
      !(
        ALLOWED_KEYS.has(key) ||
        ALLOWED_PREFIXES.some((prefix) => key.startsWith(prefix))
      )
    )
      continue;
    // A broad key allowlist is not permission to echo arbitrary secret values.
    // Only bounded predefined statuses or pinned SHAs survive into chat.
    if (
      ALLOWED_KEYS.has(key) ? !EXACT_SHA.test(value) : !SAFE_STATUS.test(value)
    )
      continue;
    const identity = JSON.stringify([key, value]);
    if (markers.has(identity)) {
      repeatedMarkers++;
      markers.delete(identity);
    }
    markers.set(identity, { key, value });
  }
  const selected = [...markers.values()].slice(-MAX_MARKERS);
  const testSummaries = compactTestSummaries(output);
  const desktopEvidence = desktopEvidenceHint(job, output);
  const desktopBlocker = desktopBlockerHint(job, output);
  const finished = [
    "succeeded",
    "failed",
    "cancelled",
    "timed_out",
    "interrupted",
  ].includes(state);
  const gate =
    typeof job.gate === "string" &&
    /^[A-Za-z0-9_:@#./ -]{1,200}$/.test(job.gate)
      ? job.gate
      : null;
  const iso = (v) =>
    typeof v === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v) ? v : null;
  const logSha256 = createHash("sha256").update(output).digest("hex");
  const exitCode = Number.isInteger(job.exitCode) ? job.exitCode : null;
  // Tamper-evident digest over the fixed-field execution record. It binds the
  // gate label (command:variant:category@lane#head), terminal state, exit code,
  // timestamps, truncation flag and log hash. It is NOT a signature and proves
  // nothing about the truth of project output.
  const record = {
    v: 1,
    job: job.id,
    gate,
    state,
    exitCode,
    startedAt: iso(job.startedAt),
    endedAt: iso(job.endedAt),
    truncated: job.truncated === true,
    logSha256,
  };
  const receiptSha256 = createHash("sha256")
    .update(JSON.stringify(record))
    .digest("hex");
  return {
    job: job.id,
    gate,
    startedAt: record.startedAt,
    endedAt: record.endedAt,
    truncated: record.truncated,
    receiptSha256,
    state,
    exitCode: Number.isInteger(job.exitCode) ? job.exitCode : null,
    terminal: finished,
    executionSucceeded: state === "succeeded" && job.exitCode === 0,
    approvalOrDeploymentProven: false,
    evidenceScope: "LOCAL_RUNNER_AND_UNTRUSTED_PROJECT_OUTPUT",
    markers: selected,
    markersTruncated: markers.size > MAX_MARKERS,
    ...(repeatedMarkers ? { repeatedMarkers } : {}),
    ...(testSummaries.length
      ? { testSummaries, testSummariesVerified: false }
      : {}),
    ...(desktopEvidence ? { desktopEvidence } : {}),
    ...(desktopBlocker ? { desktopBlocker } : {}),
    logSha256,
    logTailAvailableVia: "get_job_status",
    // No caller-selected argv, cwd, environment, shell, file path, token,
    // transcript or raw command output is ever returned in a compact receipt.
  };
}
