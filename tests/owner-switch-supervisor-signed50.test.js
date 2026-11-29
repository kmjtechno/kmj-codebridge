import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const source = fs.readFileSync(
  "scripts/production/owner_switch_supervisor_signed50_20261129.py",
  "utf8",
);

test("signed50 Supervisor binding uses the exact owner-signed release", () => {
  assert.match(source, /31539261b67f06d3f6d3782e33428601c9e78cfd/);
  assert.match(
    source,
    /d70f73c2fa23979d39814d68bfecf60ede75e6b857b4c90c5aedafe680e3e606/,
  );
  assert.match(source, /c\.verify\(null,/);
  assert.match(source, /SIGNED50_INSTALLED_SOURCE_DRIFT/);
  assert.match(source, /SIGNED50_EXTRA_SOURCE/);
  assert.match(source, /"main_platform_mail_health"/);
});

test("owner confirmation, old override and fixed rollback are retained", () => {
  assert.match(source, /zzzzzz-kmj-signed27-supervisor\.conf/);
  assert.match(source, /zzzzzzz-kmj-signed50-supervisor\.conf/);
  assert.match(source, /--confirm-owner-signed50-supervisor/);
  assert.match(source, /SIGNED50_SUPERVISOR=DRY_RUN_UNCHANGED/);
  assert.match(source, /SUPERVISOR_AUTO_ROLLBACK=/);
  assert.doesNotMatch(source, /cmd\("systemctl", "(?:restart|stop|start)"/);
});
