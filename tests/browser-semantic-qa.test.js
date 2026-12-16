import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {
  SEMANTIC_LAYOUT_EXPRESSION,
  compactLayoutEvidence,
  compactAccessibilityEvidence,
  compactSemanticReceipt,
  compareSemanticReceipts,
} from "../src/browser-semantic-qa.js";

function sample() {
  return {
    scanned: 30,
    controls: 3,
    truncated: false,
    counts: {
      CLIPPED_CONTROL_CONTENT: 1,
      SMALL_CONTROL_TARGET: 1,
      CONTROL_CENTER_OBSCURED: 0,
    },
    findings: [
      {
        code: "CLIPPED_CONTROL_CONTENT",
        index: 5,
        tag: "button",
        amount: 18,
        secret: "never returned",
      },
    ],
  };
}

test("compact layout evidence validates bounds and only returns fixed fields", () => {
  const evidence = compactLayoutEvidence(sample());
  assert.equal(evidence.findings[0].amount, 18);
  assert.equal(evidence.findings[0].secret, undefined);
  assert.throws(
    () => compactLayoutEvidence({ ...sample(), controls: 31 }),
    /BROWSER_SEMANTIC_LAYOUT_INVALID/,
  );
  assert.throws(
    () =>
      compactLayoutEvidence({
        ...sample(),
        findings: [{ code: "injected", index: 1, tag: "a", amount: 0 }],
      }),
    /BROWSER_SEMANTIC_LAYOUT_INVALID/,
  );
});

test("AX compaction exports no names, form values, node IDs or raw properties", () => {
  const data = compactAccessibilityEvidence([
    {
      ignored: false,
      role: { value: "textbox" },
      name: { value: "Email" },
      value: { value: "private@example.invalid" },
      backendDOMNodeId: 42,
    },
    { ignored: false, role: { value: "button" }, name: { value: "" } },
    {
      ignored: false,
      role: { value: "StaticText" },
      name: { value: "secret" },
    },
    { ignored: true, role: { value: "link" } },
  ]);
  assert.deepEqual(data.roleCounts, { textbox: 1, button: 1 });
  assert.equal(data.unnamed, 1);
  assert.equal(data.depthLimited, true);
  assert.doesNotMatch(JSON.stringify(data), /Email|private|secret|backendDOM/);
});

test("fixed browser expression detects clipping, small target and obscured center", () => {
  const rect = { left: 5, top: 5, width: 18, height: 20 };
  const control = {
    localName: "button",
    scrollWidth: 60,
    clientWidth: 18,
    getBoundingClientRect: () => rect,
    contains: () => false,
  };
  const root = { localName: "html" };
  const overlay = { contains: () => false };
  let step = 0;
  const result = vm.runInNewContext(SEMANTIC_LAYOUT_EXPRESSION, {
    document: {
      documentElement: root,
      createTreeWalker: () => ({
        currentNode: root,
        nextNode: () => (++step === 1 ? control : null),
      }),
      elementFromPoint: () => overlay,
    },
    NodeFilter: { SHOW_ELEMENT: 1 },
    getComputedStyle: () => ({
      visibility: "visible",
      display: "block",
      pointerEvents: "auto",
      overflowX: "hidden",
    }),
    innerWidth: 390,
    innerHeight: 844,
  });
  const report = compactLayoutEvidence(result);
  assert.equal(report.scanned, 2);
  assert.equal(report.controls, 1);
  assert.equal(report.findings.length, 3);
  assert.equal(report.counts.CLIPPED_CONTROL_CONTENT, 1);
  assert.equal(report.counts.SMALL_CONTROL_TARGET, 1);
  assert.equal(report.counts.CONTROL_CENTER_OBSCURED, 1);
});

test("semantic receipt cannot represent partial coverage as a health pass", () => {
  const report = {
    schema: "kmj-browser-semantic-v1",
    target: "kmj_public",
    origin: "https://kmjtechno.com",
    mode: "anonymous_read_only_semantic",
    verdict: "PASS",
    checkedAt: "2026-12-06T12:00:00.000Z",
    samples: [],
  };
  assert.throws(
    () => compactSemanticReceipt(report),
    /BROWSER_SEMANTIC_RECEIPT_INVALID/,
  );
  for (const viewport of ["desktop", "tablet", "mobile"]) {
    for (const path of ["/", "/products", "/login"]) {
      report.samples.push({
        viewport,
        path,
        httpStatus: 200,
        overflowPx: 0,
        brokenImages: 0,
        exceptions: 0,
        failures: [],
        layout: sample(),
        accessibility: compactAccessibilityEvidence([]),
      });
    }
  }
  const proof = compactSemanticReceipt(report);
  assert.equal(proof.verdict, "SEMANTIC_HEALTH_PASS");
  assert.equal(proof.screenshotCount, 0);
  assert.equal(proof.visualFidelityVerified, false);
  assert.equal(proof.designBaselineVerified, false);
  assert.equal(proof.completeCoverageVerified, false);
  assert.equal(proof.samples[0].reviewSuggested, true);
  for (const [field, value] of [
    ["overflowPx", 3],
    ["brokenImages", 1],
    ["exceptions", 1],
  ]) {
    const invalid = structuredClone(report);
    invalid.samples[0][field] = value;
    assert.throws(
      () => compactSemanticReceipt(invalid),
      /BROWSER_SEMANTIC_RECEIPT_INVALID/,
    );
  }
  report.samples[0].path = "/private";
  assert.throws(
    () => compactSemanticReceipt(report),
    /BROWSER_SEMANTIC_RECEIPT_INVALID/,
  );
});

test("delta reports only affected routes and refuses invalid baseline order", () => {
  const before = {
    schema: "kmj-browser-semantic-v1",
    target: "kmj_public",
    origin: "https://kmjtechno.com",
    mode: "anonymous_read_only_semantic",
    verdict: "PASS",
    checkedAt: "2026-12-06T12:00:00.000Z",
    samples: [],
  };
  for (const viewport of ["desktop", "tablet", "mobile"]) {
    for (const path of ["/", "/products", "/login"]) {
      before.samples.push({
        viewport,
        path,
        httpStatus: 200,
        overflowPx: 0,
        brokenImages: 0,
        exceptions: 0,
        failures: [],
        layout: sample(),
        accessibility: compactAccessibilityEvidence([]),
      });
    }
  }
  const after = structuredClone(before);
  after.checkedAt = "2026-12-06T12:01:00.000Z";
  const unchanged = compareSemanticReceipts(before, after);
  assert.deepEqual(unchanged.changes, []);
  assert.ok(unchanged.deltaEvidenceBytes < unchanged.fullEvidenceBytes);
  assert.equal(
    unchanged.fullEvidenceBytes,
    Buffer.byteLength(JSON.stringify(compactSemanticReceipt(after)), "utf8"),
  );
  after.samples[0].layout.counts.SMALL_CONTROL_TARGET++;
  const delta = compareSemanticReceipts(before, after);
  assert.equal(delta.comparedRoutes, 9);
  assert.deepEqual(delta.changes, [
    {
      viewport: "desktop",
      path: "/",
      delta: { SMALL_CONTROL_TARGET: 1 },
      failures: [],
      httpStatus: 200,
      limited: false,
    },
  ]);
  assert.equal(delta.designBaselineVerified, false);
  const roleBaseline = structuredClone(before);
  roleBaseline.samples[0].accessibility = {
    scanned: 2,
    depthLimited: true,
    truncated: false,
    roleCounts: { button: 1, link: 1 },
    unnamed: 0,
  };
  const roleChanged = structuredClone(roleBaseline);
  roleChanged.checkedAt = after.checkedAt;
  roleChanged.samples[0].accessibility.roleCounts = { button: 2 };
  const roleDelta = compareSemanticReceipts(roleBaseline, roleChanged);
  assert.equal(roleDelta.changes.length, 1);
  assert.deepEqual(roleDelta.changes[0].delta, {
    "role:button": 1,
    "role:link": -1,
  });
  roleChanged.samples[0].accessibility.scanned++;
  const coverageDelta = compareSemanticReceipts(roleBaseline, roleChanged);
  assert.equal(coverageDelta.changes[0].delta.accessibilityScanned, 1);
  after.verdict = "FAIL";
  after.samples.pop();
  after.samples[1].layout.truncated = true;
  const partial = compareSemanticReceipts(before, after);
  assert.deepEqual(partial.missingRoutes, ["mobile:/login"]);
  assert.equal(partial.limitedRoutes, 1);
  assert.equal(partial.health, "FAIL");
  assert.throws(
    () => compareSemanticReceipts(before, before),
    /BROWSER_SEMANTIC_BASELINE_INVALID/,
  );
});
