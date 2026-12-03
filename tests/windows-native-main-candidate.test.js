import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ci = fs.readFileSync(".github/workflows/ci.yml", "utf8");

test("native main handoff is separate and after Windows verification", () => {
  const start = ci.indexOf("Prepare exact-main unsigned native release candidate");
  const end = ci.indexOf("# CLIENTS:", start);
  assert.ok(start > ci.indexOf("run: npm test"));
  assert.ok(start > ci.indexOf("run: npm run package:runtime"));
  assert.ok(end > start);
  const section = ci.slice(start, end);
  assert.equal(
    section.split("github.ref == 'refs/heads/main'").length - 1,
    2,
  );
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
