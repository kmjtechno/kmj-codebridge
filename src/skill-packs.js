const PACKS = Object.freeze([
  Object.freeze({
    id: "security-hardening",
    title: "Security hardening",
    signals: Object.freeze([
      "auth",
      "oauth",
      "oidc",
      "token",
      "secret",
      "credential",
      "permission",
      "tenant",
      "acl",
      "security",
      "crypto",
      "signature",
      "csrf",
      "xss",
    ]),
    workflow: Object.freeze([
      "map trust boundaries and authorization checks",
      "add negative tests before broadening access",
      "preserve secret redaction and fail-closed behavior",
      "run security and required quality gates",
    ]),
    evidence: Object.freeze([
      "negative authorization tests",
      "credential/secret scan",
      "exact-head required CI",
    ]),
  }),
  Object.freeze({
    id: "debugging",
    title: "Systematic debugging",
    signals: Object.freeze([
      "bug",
      "error",
      "failure",
      "failing",
      "crash",
      "regression",
      "timeout",
      "broken",
      "exception",
      "incident",
      "flaky",
    ]),
    workflow: Object.freeze([
      "reproduce or bound the failure",
      "reduce to the smallest useful failing evidence",
      "identify root cause before editing",
      "add a regression test and verify the fix",
    ]),
    evidence: Object.freeze([
      "reproduction or bounded failure evidence",
      "regression test",
      "post-fix verification",
    ]),
  }),
  Object.freeze({
    id: "tdd",
    title: "Test-driven implementation",
    signals: Object.freeze([
      "feature",
      "implement",
      "refactor",
      "fix",
      "behavior",
      "contract",
      "api",
      "parser",
      "adapter",
      "workflow",
    ]),
    workflow: Object.freeze([
      "state the behavioral contract",
      "add or identify a failing/coverage test",
      "implement the smallest coherent change",
      "run targeted tests then required merge gates",
    ]),
    evidence: Object.freeze([
      "behavioral test coverage",
      "targeted verification",
      "exact-head required CI",
    ]),
  }),
  Object.freeze({
    id: "release-readiness",
    title: "Release readiness",
    signals: Object.freeze([
      "release",
      "deploy",
      "publish",
      "package",
      "version",
      "marketplace",
      "distribution",
      "update",
      "installer",
      "artifact",
      "sbom",
      "provenance",
    ]),
    workflow: Object.freeze([
      "verify canonical version and product metadata",
      "build reproducible bounded artifacts",
      "scan credentials and produce supply-chain evidence",
      "separate repository readiness from owner/vendor publication gates",
    ]),
    evidence: Object.freeze([
      "package validation",
      "credential scan",
      "SBOM/provenance when applicable",
      "exact-head required CI",
    ]),
  }),
  Object.freeze({
    id: "context-budget",
    title: "Context-efficient handoff",
    signals: Object.freeze([
      "compact",
      "context",
      "handoff",
      "session",
      "resume",
      "tokens",
      "latency",
    ]),
    workflow: Object.freeze([
      "start with compact_work_brief or fast_context; request only relevant context_pack slices",
      "save sanitized decisions at phase boundaries with compact_session_save",
      "resume with compact_session_resume and recheck current Git and CI evidence",
      "never claim host-controlled compaction or unmeasured token savings",
    ]),
    evidence: Object.freeze([
      "sanitized handoff revision and next action",
      "fresh exact-head Git/CI read after resume",
      "measured payload bytes before claiming savings",
    ]),
  }),
  Object.freeze({
    id: "independent-review",
    title: "Isolated peer review",
    signals: Object.freeze([
      "parallel",
      "peer",
      "reviewer",
      "worktree",
      "worktrees",
      "independent",
    ]),
    workflow: Object.freeze([
      "partition work into nonoverlapping file scopes and check chat_lane_status",
      "reserve overlapping paths or use an approved isolated worktree before edits",
      "perform independent read-only review against the exact candidate commit",
      "run the configured targeted gates and confirm exact-head CI before merging",
    ]),
    evidence: Object.freeze([
      "file-scope and current commit SHA",
      "independent review findings",
      "verified targeted gates and exact-head CI",
    ]),
  }),
  Object.freeze({
    id: "agent-config-audit",
    title: "Agent and MCP configuration audit",
    signals: Object.freeze([
      "mcp",
      "hook",
      "hooks",
      "plugin",
      "injection",
      "agentshield",
      "agentconfig",
    ]),
    workflow: Object.freeze([
      "inventory only authorized agent instructions, hooks, MCP grants and plugin configurations as untrusted data",
      "check tool permissions, deny-by-default execution, path boundaries and secret exposure without running discovered hooks",
      "use existing approved secret scans and negative authorization tests; treat external scanner findings as advisory",
      "review changes with SHA preconditions and existing owner approval gates",
    ]),
    evidence: Object.freeze([
      "redacted configuration findings and exact file hashes",
      "negative authorization and credential-scan results",
      "exact-head CI before any rollout",
    ]),
  }),
]);

// Keep combining marks in Indic scripts. These are advisory hints only.
const normalize = (value) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();

const multilingualSignals = [
  [
    "security",
    [
      "सुरक्षा",
      "अनुमति",
      "अनुमतियाँ",
      "सुरक्षित",
      "suraksha",
      "ijazat",
      "permissions",
    ],
  ],
  [
    "error",
    [
      "debug",
      "debugging",
      "टाइमआउट",
      "टाइम आउट",
      "बग",
      "दिक्कत",
      "त्रुटि",
      "खराबी",
      "एरर",
      "विफल",
      "क्रैश",
      "दोष",
      "dikkat",
      "kharabi",
      "toot",
      "toota",
    ],
  ],
  ["implement", ["टेस्ट", "परीक्षण", "सुधारो", "लागू करो", "लिखो कोड"]],
  [
    "release",
    [
      "रिलीज",
      "रिलीज़",
      "डिप्लॉय",
      "तैनाती",
      "संस्करण",
      "तैनात",
      "प्रकाशन",
      "रिलीज़िंग",
      "इंस्टॉलर",
      "इन्स्टॉलर",
    ],
  ],
  [
    "resume",
    [
      "checkpoint",
      "चेकपॉइंट",
      "चेकपाइंट",
      "पड़ाव",
      "पिछली चैट",
      "काम जारी",
      "काम चालू",
      "वहीं से जारी",
      "काम रुका",
      "kam jari",
      "kaam jari",
      "kam jaari",
      "kaam jaari",
      "pichli chat",
      "pichhli chat",
      "pichle session",
      "pichhle session",
    ],
  ],
  ["parallel", ["समानांतर", "समानान्तर", "पैरेलल"]],
];
function intentTokens(objective, failureSummary, changedFiles) {
  const message = normalize(objective);
  const tokens = new Set(
    normalize(
      [message, failureSummary, ...changedFiles].filter(Boolean).join(" "),
    )
      .split(" ")
      .filter(Boolean),
  );
  const phrase =
    " " + normalize([message, failureSummary].filter(Boolean).join(" ")) + " ";
  const contains = (value) => phrase.includes(" " + normalize(value) + " ");
  // Preserve engineering evidence when the product itself is a weather,
  // hiring or entertainment app. Filter ambiguous chat-only requests.
  const engineering = [
    "repo",
    "build",
    "deploy",
    "code",
    "github",
    "api",
    "ci",
    "app",
    "website",
    "parser",
    "server",
    "software",
    "compiler",
    "test",
    "tests",
    "कोड",
    "बिल्ड",
    "ऐप",
    "एपीआई",
    "सर्वर",
    "सीआई",
    "टेस्ट",
  ].some(contains);
  const hasEvidence = Boolean(
    failureSummary || changedFiles.length || engineering,
  );
  if (hasEvidence && ["fail", "failed", "फेल", "असफल"].some(contains))
    tokens.add("error");
  if (!hasEvidence) {
    if (
      ["film", "movie", "cinema", "फिल्म", "फ़िल्म", "गाना", "song"].some(
        contains,
      ) &&
      ["date", "release", "रिलीज़", "रिलीज", "तारीख"].some(contains)
    )
      return new Set();
    if (
      contains("resume") &&
      [
        "job",
        "cv",
        "mera resume",
        "my resume",
        "résumé",
        "नौकरी",
        "naukri",
        "naukari",
      ].some(contains)
    )
      return new Set();
    if (contains("update") && ["weather", "mausam", "मौसम"].some(contains))
      tokens.delete("update");
    if (
      contains("fix") &&
      ["leaking tap", "leaky tap", "faucet", "plumbing", "nal", "नल"].some(
        contains,
      )
    )
      tokens.delete("fix");
  }
  for (const [signal, variants] of multilingualSignals)
    if (variants.some(contains)) tokens.add(signal);
  return tokens;
}

export const SKILL_PACKS = PACKS.map(({ signals, ...pack }) =>
  Object.freeze(pack),
);

export function selectSkillPacks({
  objective,
  changedFiles = [],
  failureSummary = "",
}) {
  const tokens = intentTokens(objective || "", failureSummary, changedFiles);
  const selected = [];
  for (const pack of PACKS) {
    const matchedSignals = pack.signals.filter((signal) => tokens.has(signal));
    if (matchedSignals.length === 0) continue;
    selected.push({
      id: pack.id,
      title: pack.title,
      reasons: matchedSignals.slice(0, 6),
      workflow: [...pack.workflow],
      evidence: [...pack.evidence],
    });
  }
  return selected;
}
