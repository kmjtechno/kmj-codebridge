import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const text = fs.readFileSync(
  path.resolve(import.meta.dirname, "..", ".github", "CODEOWNERS"),
  "utf8",
);
const rules = text
  .split(/\r?\n/)
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith("#"))
  .map((l) => l.split(/\s+/));

test("CODEOWNERS does not force manual review on every path via wildcard", () => {
  assert.equal(
    rules.some((r) => r[0] === "*"),
    false,
  );
});

test("critical security, signing, release, and dependency paths are owner-reviewed", () => {
  for (const p of [
    "/.github/CODEOWNERS",
    "/.github/workflows/publish-*",
    "/.github/workflows/rotate-*",
    "/SECURITY.md",
    "/releases/",
    "/config/",
    "/package.json",
    "/package-lock.json",
    "/scripts/windows/native-supervisor-v2/owner_service_security.hpp",
  ]) {
    assert.ok(
      rules.some((r) => r[0] === p && r[1] === "@nskmedia"),
      p,
    );
  }
});

test("every CODEOWNERS rule assigns @nskmedia explicitly", () => {
  assert.ok(rules.length >= 9);
  for (const r of rules) {
    assert.equal(r.length, 2);
    assert.equal(r[1], "@nskmedia");
  }
});
