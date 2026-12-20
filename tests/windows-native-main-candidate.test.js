import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ci = fs.readFileSync(".github/workflows/ci.yml", "utf8");

test("native main handoff is separate and after Windows verification", () => {
  const start = ci.indexOf(
    "Prepare exact-main unsigned native release candidate",
  );
  const end = ci.indexOf("# CLIENTS:", start);
  assert.ok(start > ci.indexOf("run: npm test"));
  assert.ok(start > ci.indexOf("run: npm run package:runtime"));
  assert.ok(end > start);
  const section = ci.slice(start, end);
  assert.equal(section.split("github.ref == 'refs/heads/main'").length - 1, 2);
  assert.equal(section.split("github.event_name == 'push'").length - 1, 2);
  assert.match(section, /NATIVE-MAIN-CANDIDATE\.json/);
  assert.match(section, /eligibleForSigning = \$false/);
  assert.match(section, /ownerApproved = \$false/);
  assert.match(section, /activationVerified = \$false/);
  assert.match(section, /NATIVE_MAIN_CANDIDATE_HASH_MISMATCH/);
  assert.match(section, /NATIVE_MAIN_CANDIDATE_COPY_MISMATCH/);
  assert.match(section, /NATIVE_MAIN_CANDIDATE_ROLE_COLLISION/);
  assert.match(ci, /kmj-native-v2-UNSIGNED-review-only/);
});

test("parallel Windows admission fails closed before exact main handoff", () => {
  const native = ci.slice(
    ci.indexOf("  windows_native:"),
    ci.indexOf("  verify_windows:"),
  );
  const aggregate = ci.slice(
    ci.indexOf("  verify_windows:"),
    ci.indexOf("# CLIENTS:"),
  );
  assert.match(native, /Compile and CTest native Windows Supervisor V2/);
  assert.match(native, /Reject privileged owner launch imports/);
  assert.match(native, /runAttempt = \$env:CI_RUN_ATTEMPT/);
  assert.match(
    aggregate,
    /needs:\n      - windows_native\n      - windows_node_qa\n      - windows_node_qa_2\n      - windows_node_qa_3\n      - windows_node_qa_4/,
  );
  assert.match(aggregate, /if: always\(\)/);
  assert.match(aggregate, /\$env:NATIVE_RESULT -cne 'success'/);
  assert.match(aggregate, /\$env:NODE_RESULT -cne 'success'/);
  assert.match(aggregate, /\$env:NODE_SECOND_RESULT -cne 'success'/);
  assert.match(aggregate, /\$env:NODE_ATTEMPT -cne \$env:CI_RUN_ATTEMPT/);
  assert.match(
    aggregate,
    /\$env:NODE_SECOND_ATTEMPT -cne \$env:CI_RUN_ATTEMPT/,
  );
  assert.match(aggregate, /\$env:NODE_SECOND_SHA -cne \$env:EXPECTED_SHA/);
  assert.match(aggregate, /\$env:NODE_SECOND_RUN -cne \$env:CI_RUN_ID/);
  for (const shard of ["THIRD", "FOURTH"]) {
    for (const [field, expected] of [
      ["RESULT", "'success'"],
      ["SHA", "$env:EXPECTED_SHA"],
      ["RUN", "$env:CI_RUN_ID"],
      ["ATTEMPT", "$env:CI_RUN_ATTEMPT"],
    ]) {
      assert.ok(
        aggregate.includes(
          "$env:NODE_" + shard + "_" + field + " -cne " + expected,
        ),
      );
    }
  }
  assert.ok(
    aggregate.indexOf("WINDOWS_PARALLEL_VERIFICATION=PASS") <
      aggregate.indexOf("run: npm run package:runtime"),
  );
  assert.match(
    aggregate,
    /artifact-ids: \$\{\{ needs\.windows_native\.outputs\.review_artifact_id \}\}/,
  );
  assert.match(aggregate, /digest-mismatch: error/);
  assert.match(aggregate, /\$review\.runAttempt -cne \$env:CI_RUN_ATTEMPT/);
  assert.match(aggregate, /WINDOWS_PARALLEL_REVIEW_HASH_MISMATCH/);
  assert.ok(
    aggregate.indexOf("WINDOWS_PARALLEL_VERIFICATION=PASS") <
      aggregate.indexOf("Prepare exact-main unsigned native release candidate"),
  );
});
