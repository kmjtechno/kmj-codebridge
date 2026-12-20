// Deterministic, zero-cost automated PR reviewer for KMJ CodeBridge.
// Evaluates changed files and added diff lines for secret patterns,
// security guardrails, and test coverage without external API calls.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SECRET_SIGNATURES = [
  {
    code: "SECRET_MODELFABRIC_TOKEN",
    label: "ModelFabric token prefix detected in added line",
    pattern: new RegExp(`${"kmj"}${"mf_"}[A-Za-z0-9]{12,}`),
  },
  {
    code: "SECRET_GITHUB_TOKEN",
    label: "GitHub token prefix detected in added line",
    pattern: new RegExp(`(${"gh"}${"p_"}|${"github_"}${"pat_"})[A-Za-z0-9_]+`),
  },
  {
    code: "SECRET_PRIVATE_KEY",
    label: "Private key block marker detected in added line",
    pattern: new RegExp(`-----${"BEGIN "}(RSA |EC |OPENSSH )?PRIVATE KEY-----`),
  },
];

const GUARDRAIL_PATTERNS = [
  {
    code: "GUARDRAIL_SHELL_EXEC",
    label: "Shell execution option (shell: true) added",
    pattern: /\bshell\s*:\s*true\b/,
  },
  {
    code: "GUARDRAIL_CHILD_EXEC",
    label: "Unbounded child_process exec() usage added",
    pattern: /\bchild_process\b.*\bexec\s*\(/,
  },
];

const SENSITIVE_PATHS = [
  "scripts/windows/native-supervisor-v2/owner_service_security.hpp",
  ".github/workflows/publish-signed-stable",
];

export function extractAddedLines(diffText) {
  if (typeof diffText !== "string" || diffText.length === 0) return [];
  const added = [];
  let currentFile = "";
  for (const line of diffText.replace(/\r\n/g, "\n").split("\n")) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6).trim();
      continue;
    }
    if (line.startsWith("+++ ") || line.startsWith("--- ")) continue;
    if (line.startsWith("+")) {
      added.push({ file: currentFile, text: line.slice(1) });
    }
  }
  return added;
}

export function reviewPullRequestDiff({
  files = [],
  diffText = "",
  headSha = "unknown",
} = {}) {
  const normalizedFiles = files
    .filter((f) => typeof f === "string" && f.length > 0)
    .map((f) => f.replace(/\\/g, "/"));
  const blockers = [];
  const warnings = [];
  const addedLines = extractAddedLines(diffText);

  for (const entry of addedLines) {
    if (entry.file === "scripts/auto-pr-review.js") continue;
    for (const sig of SECRET_SIGNATURES) {
      if (sig.pattern.test(entry.text)) {
        blockers.push(`${sig.code}: ${sig.label} (${entry.file || "diff"})`);
      }
    }
    if (!entry.file.startsWith("tests/")) {
      for (const guard of GUARDRAIL_PATTERNS) {
        if (guard.pattern.test(entry.text)) {
          warnings.push(
            `${guard.code}: ${guard.label} (${entry.file || "diff"})`,
          );
        }
      }
    }
  }

  for (const file of normalizedFiles) {
    if (SENSITIVE_PATHS.some((prefix) => file.startsWith(prefix))) {
      warnings.push(
        `SENSITIVE_SECURITY_PATH: ${file} requires explicit owner audit`,
      );
    }
  }

  const touchedSrc = normalizedFiles.some(
    (f) => f.startsWith("src/") && f.endsWith(".js"),
  );
  const touchedTests = normalizedFiles.some(
    (f) => f.startsWith("tests/") || f.endsWith("_test.cpp"),
  );
  if (touchedSrc && !touchedTests) {
    warnings.push(
      "TEST_COVERAGE_CHECK: src/*.js modified without matching test changes",
    );
  }

  const verdict =
    blockers.length > 0
      ? "BLOCKED"
      : warnings.length > 0
        ? "ATTENTION_REQUIRED"
        : "PASS";

  return {
    verdict,
    headSha,
    filesChanged: normalizedFiles.length,
    addedLineCount: addedLines.length,
    blockers: [...new Set(blockers)],
    warnings: [...new Set(warnings)],
    files: normalizedFiles,
  };
}

export function formatReviewMarkdown(report) {
  const lines = [
    "<!-- kmj-auto-pr-review -->",
    `### Automated KMJ CodeBridge PR Review (\`${report.headSha.slice(0, 12)}\`)`,
    "",
    `- **Verdict:** \`${report.verdict}\``,
    `- **Files Changed:** ${report.filesChanged} | **Added Lines:** ${report.addedLineCount}`,
    "",
  ];

  if (report.blockers.length > 0) {
    lines.push("#### Blockers");
    for (const b of report.blockers) lines.push(`- ${b}`);
    lines.push("");
  }

  if (report.warnings.length > 0) {
    lines.push("#### Attention Items");
    for (const w of report.warnings) lines.push(`- ${w}`);
    lines.push("");
  }

  if (report.blockers.length === 0 && report.warnings.length === 0) {
    lines.push(
      "No secret patterns, unsafe shell patterns, or missing test pairing detected.",
      "",
    );
  }

  lines.push(
    "_Automated review posts informational findings only; final approval and merge remain owner-controlled._",
  );
  return lines.join("\n");
}

function runCli() {
  const baseRef = process.env.PR_BASE_SHA || "HEAD~1";
  const headRef = process.env.PR_HEAD_SHA || "HEAD";
  const outPath = process.env.PR_REVIEW_OUT || "";

  const filesRaw = execFileSync(
    "git",
    ["diff", "--name-only", `${baseRef}...${headRef}`],
    { encoding: "utf8", maxBuffer: 2 * 1024 * 1024 },
  );
  const diffText = execFileSync(
    "git",
    ["diff", "--unified=0", `${baseRef}...${headRef}`],
    { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
  );
  const files = filesRaw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const report = reviewPullRequestDiff({ files, diffText, headSha: headRef });
  const markdown = formatReviewMarkdown(report);
  if (outPath) {
    fs.writeFileSync(path.resolve(outPath), markdown + "\n", "utf8");
  }
  process.stdout.write(markdown + "\n");
  if (report.verdict === "BLOCKED") {
    process.exitCode = 1;
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runCli();
}
