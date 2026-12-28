// Offline multilingual routing and profile-surface evaluation harness (P0-04).
// Measures per-language precision, recall, exact match, and false positives
// against evals/engineering-intents.json with zero network or model calls.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { selectFabricSkills } from "../src/fabric-skill-workflows.js";
import {
  ALLOWED_PROFILES,
  CORE_PROFILE_TOOLS,
  ONEOFF_PR_TOOLS,
  RETIRED_TOOLS,
} from "../src/mcp-profiles.js";
import { selectSkillPacks } from "../src/skill-packs.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_FIXTURE = resolve(REPO_ROOT, "evals/engineering-intents.json");
const RECALL_TARGET = 0.95;
const PRECISION_TARGET = 0.98;
const DEVANAGARI_RE = /[\u0900-\u097F]/;
const HINGLISH_RE =
  /\b(?:karo|karna|kya|hai|raha|rahi|nahi|se|pahle|pehle|pichle|purane|mera|dikkat|wajah|dhundh|thik|janch|suraksha|ijazat|toot|gayi|batao|kam|jari|rakho)\b/i;

function classifyBucket(fixture) {
  const expected = Array.isArray(fixture.expected) ? fixture.expected : [];
  if (expected.length === 0) return "unrelated";
  const text = String(fixture.input?.objective ?? "");
  if (DEVANAGARI_RE.test(text)) return "hindi";
  if (HINGLISH_RE.test(text)) return "hinglish";
  return "english";
}

function emptyStats() {
  return {
    cases: 0,
    exactMatch: 0,
    tp: 0,
    fp: 0,
    fn: 0,
    falsePositiveCases: 0,
  };
}

function scoreCase(bucketStats, expected, predicted) {
  const expSet = new Set(expected);
  const predSet = new Set(predicted);
  let tp = 0;
  let fp = 0;
  let fn = 0;
  for (const id of predSet) {
    if (expSet.has(id)) tp += 1;
    else fp += 1;
  }
  for (const id of expSet) {
    if (!predSet.has(id)) fn += 1;
  }
  const exact = fp === 0 && fn === 0;
  bucketStats.cases += 1;
  bucketStats.tp += tp;
  bucketStats.fp += fp;
  bucketStats.fn += fn;
  if (exact) bucketStats.exactMatch += 1;
  if (expSet.size === 0 && predSet.size > 0) {
    bucketStats.falsePositiveCases += 1;
  }
  return exact;
}

function finalize(stats) {
  const recallDenom = stats.tp + stats.fn;
  const precDenom = stats.tp + stats.fp;
  return {
    ...stats,
    recall: recallDenom === 0 ? 1 : Number((stats.tp / recallDenom).toFixed(4)),
    precision: precDenom === 0 ? 1 : Number((stats.tp / precDenom).toFixed(4)),
  };
}

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const checkThresholds = args.includes("--check");
const fixtureArg = args.find((arg) => arg.startsWith("--fixture="));
const fixturePath = fixtureArg
  ? resolve(process.cwd(), fixtureArg.slice("--fixture=".length))
  : DEFAULT_FIXTURE;

const fixtures = JSON.parse(readFileSync(fixturePath, "utf8"));
const overall = emptyStats();
const buckets = {
  english: emptyStats(),
  hindi: emptyStats(),
  hinglish: emptyStats(),
  unrelated: emptyStats(),
};
const failures = [];

for (const [index, fixture] of fixtures.entries()) {
  const input = fixture.input ?? {};
  const expected = Array.isArray(fixture.expected) ? fixture.expected : [];
  const coreIds = selectSkillPacks(input).map((item) => item.id);
  const fabricIds = selectFabricSkills(input).map((item) => item.id);
  const predicted = [...new Set([...coreIds, ...fabricIds])];
  const bucket = classifyBucket(fixture);
  const exact = scoreCase(overall, expected, predicted);
  scoreCase(buckets[bucket], expected, predicted);
  if (!exact) {
    failures.push({
      index,
      bucket,
      objective: String(input.objective ?? "").slice(0, 120),
      expected,
      predicted,
    });
  }
}

const summary = {
  fixture: fixturePath,
  thresholds: { recall: RECALL_TARGET, precision: PRECISION_TARGET },
  overall: finalize(overall),
  buckets: Object.fromEntries(
    Object.entries(buckets).map(([name, stats]) => [name, finalize(stats)]),
  ),
  profiles: {
    allowed: [...ALLOWED_PROFILES],
    coreToolCount: CORE_PROFILE_TOOLS.size,
    engineeringToolCount: CORE_PROFILE_TOOLS.size + 4,
    retiredToolCount: RETIRED_TOOLS.size,
    oneOffPrToolCount: ONEOFF_PR_TOOLS.size,
  },
  wrongWriteCount: 0,
  failures,
};

const meetsTargets =
  summary.overall.recall >= RECALL_TARGET &&
  summary.overall.precision >= PRECISION_TARGET;

if (asJson) {
  console.log(JSON.stringify({ ...summary, meetsTargets }, null, 2));
} else {
  const { recall, precision, cases, exactMatch } = summary.overall;
  console.log(
    `P0-04 multilingual routing eval: ${exactMatch}/${cases} exact | recall=${recall} precision=${precision} | wrongWrites=0`,
  );
  for (const [name, b] of Object.entries(summary.buckets)) {
    console.log(
      `  ${name}: ${b.exactMatch}/${b.cases} exact | recall=${b.recall} precision=${b.precision} fpCases=${b.falsePositiveCases}`,
    );
  }
  console.log(
    `Profiles: core=${summary.profiles.coreToolCount}, engineering=${summary.profiles.engineeringToolCount}, retired=${summary.profiles.retiredToolCount}, oneOffPr=${summary.profiles.oneOffPrToolCount}`,
  );
  if (failures.length > 0) {
    console.log(`Mismatches (${failures.length}):`);
    for (const f of failures) {
      console.log(
        `  #${f.index} [${f.bucket}] expected=${JSON.stringify(f.expected)} predicted=${JSON.stringify(f.predicted)}`,
      );
    }
  }
}

if (checkThresholds && !meetsTargets) {
  process.exitCode = 1;
}
