import test from "node:test";
import assert from "node:assert/strict";
import {
  approvedLocalNames,
  readApprovedDapLocals,
} from "../src/ide-dap-locals.js";

const localsScope = {
  scopes: [
    {
      presentationHint: "locals",
      expensive: false,
      variablesReference: 4,
    },
  ],
};

test("local names require a separate passive policy and no secret names", () => {
  assert.deepEqual(
    approvedLocalNames({
      passiveInspectionVerified: true,
      names: ["z", "a"],
    }),
    ["a", "z"],
  );
  for (const policy of [
    { names: ["count"] },
    { passiveInspectionVerified: true, names: ["a", "a"] },
    { passiveInspectionVerified: true, names: ["apiKey"] },
    { passiveInspectionVerified: true, names: ["obj.value"] },
    { passiveInspectionVerified: true, names: [] },
  ])
    assert.throws(() => approvedLocalNames(policy), /DAP_LOCAL_POLICY_DENIED/);
});

test("unsupported scopes do not send variable requests", async () => {
  for (const scopes of [
    [{ presentationHint: "globals", expensive: false, variablesReference: 4 }],
    [{ presentationHint: "locals", expensive: true, variablesReference: 4 }],
    [...localsScope.scopes, ...localsScope.scopes],
  ]) {
    let calls = 0;
    await assert.rejects(
      readApprovedDapLocals({
        frameId: 1,
        names: ["count"],
        request: async (command) => {
          calls++;
          assert.equal(command, "scopes");
          return { scopes };
        },
      }),
      /DAP_LOCAL_SCOPE_DENIED/,
    );
    assert.equal(calls, 1);
  }
});

test("local display removes expandable handles, raw strings and unknown names", async () => {
  const result = await readApprovedDapLocals({
    frameId: 1,
    names: ["count", "message", "missing", "object"],
    request: async (command) =>
      command === "scopes"
        ? localsScope
        : {
            variables: [
              {
                name: "count",
                value: "-2.5",
                variablesReference: 0,
                evaluateName: "private",
                memoryReference: "private",
              },
              { name: "message", value: "private", variablesReference: 0 },
              { name: "object", value: "7", variablesReference: 5 },
              { name: "unknown", value: "9", variablesReference: 0 },
            ],
          },
  });
  assert.deepEqual(result.locals, [
    { name: "count", preview: "-2.5", status: "SCALAR_PREVIEW" },
    { name: "message", preview: null, status: "WITHHELD" },
    { name: "missing", preview: null, status: "NOT_REPORTED" },
    { name: "object", preview: null, status: "WITHHELD" },
  ]);
  assert.doesNotMatch(
    JSON.stringify(result),
    /private|unknown|memoryReference/,
  );
});

test("duplicate admitted variables and oversized replies fail closed", async () => {
  for (const variables of [
    Array.from({ length: 65 }, () => ({ name: "other" })),
    [
      { name: "count", value: "1", variablesReference: 0 },
      { name: "count", value: "2", variablesReference: 0 },
    ],
  ])
    await assert.rejects(
      readApprovedDapLocals({
        frameId: 1,
        names: ["count"],
        request: async (command) =>
          command === "scopes" ? localsScope : { variables },
      }),
      /DAP_LOCAL/,
    );
});
