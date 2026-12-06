import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {
  SEMANTIC_LAYOUT_EXPRESSION,
  compactLayoutEvidence,
  compactAccessibilityEvidence,
  layoutCountDelta,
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
    { ignored: false, role: { value: "StaticText" }, name: { value: "secret" } },
    { ignored: true, role: { value: "link" } },
  ]);
  assert.deepEqual(data.roleCounts, { textbox: 1, button: 1 });
  assert.equal(data.unnamed, 1);
  assert.equal(data.depthLimited, true);
  assert.doesNotMatch(JSON.stringify(data), /Email|private|secret|backendDOM/);
});

test("count delta never claims full comparison for truncated samples", () => {
  const current = sample();
  current.counts.SMALL_CONTROL_TARGET = 2;
  current.truncated = true;
  assert.deepEqual(layoutCountDelta(sample(), current), {
    comparable: false,
    changes: [{ code: "SMALL_CONTROL_TARGET", delta: 1 }],
  });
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
