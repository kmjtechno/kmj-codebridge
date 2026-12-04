import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";

const installer = fs.readFileSync(
  new URL(
    "../scripts/production/owner_install_elite_native_grant_issuer.py",
    import.meta.url,
  ),
  "utf8",
);
const reviewed = [
  [
    "scripts/production/elite-native-owner-grant-issue.mjs",
    "8da95bf3cb66d68e9772b67c57df6d5a369721bd03cd28716923418378a83da6",
  ],
  [
    "src/windows-native-owner-grant.js",
    "f55858bbf289b6d5eb0abada7974900d81bcb9864651603147e7c185ff78673b",
  ],
  [
    "src/windows-native-signed-pair.js",
    "3c87a8f9b132b2d82555f5fb2d0808362c28545771c378c0c076ea362cd97c1d",
  ],
  [
    "scripts/verify-signed-owner-release.mjs",
    "8951693d45ed8fcd5402a42870226103ea8c0c9f21fbeafcff915413db2d5f80",
  ],
];

test("native owner issuer installer is pinned to reviewed production sources", () => {
  for (const [file, expected] of reviewed) {
    const bytes = fs.readFileSync(new URL("../" + file, import.meta.url));
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      expected,
      file,
    );
    assert.ok(installer.includes('"' + expected + '"'), file);
  }
  assert.match(installer, /O_NOFOLLOW/);
  assert.match(installer, /O_EXCL/);
  assert.match(installer, /os\.fsync/);
  assert.match(installer, /gethostname/);
  assert.match(installer, /getpwnam/);
  assert.match(installer, /checked_bytes\(target, pin, installed=True\)/);
  assert.match(installer, /DRY_RUN_NO_CHANGES/);
  assert.match(installer, /SIGNING=NOT_ATTEMPTED/);
  assert.match(installer, /P520_ACTIVATION=NOT_ATTEMPTED/);
  assert.doesNotMatch(
    installer,
    /subprocess|os\.system\(|os\.remove\(|unlink\(/,
  );
});

test("installer accepts only the existing pinned non-root signer homes", () => {
  const legacy = fs.readFileSync(
    new URL(
      "../scripts/production/owner_install_elite_onehost_signer_20261120.py",
      import.meta.url,
    ),
    "utf8",
  );
  const sharedFence = fs.readFileSync(
    new URL(
      "../scripts/production/elite-v2-v3-shared-signer-fence.mjs",
      import.meta.url,
    ),
    "utf8",
  );
  assert.ok(legacy.includes('HOME = Path("/var/lib/kmj-codebridge-signer")'));
  assert.ok(
    sharedFence.includes(
      'V2_V3_SIGNER_HOME = "/var/lib/kmj-codebridge-signer"',
    ),
  );
  assert.match(installer, /SIGNER_HOMES = frozenset/);
  assert.ok(installer.includes('"/var/lib/kmj-codebridge-signer"'));
  assert.ok(installer.includes('"/home/kmjsigner"'));
  assert.match(installer, /owner\.pw_dir in SIGNER_HOMES/);
  assert.match(installer, /owner\.pw_uid != 0/);
  assert.match(installer, /owner\.pw_shell == "\/usr\/sbin\/nologin"/);
  assert.doesNotMatch(installer, /sys\.argv\[[23]\]|getenv\(|environ\[/);
});
