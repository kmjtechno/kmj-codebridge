import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("GitHub README highlights the canonical Universal Release route above setup", () => {
  const readme = read("README.md");
  const link = readme.indexOf("docs/RELEASE-START-HERE.md");
  const setup = readme.indexOf("## Connect CodeBridge to your AI");
  assert.ok(link > 0 && setup > link, "release entry must be visible first");
  assert.match(readme, /merged PR, green CI, staged source/i);
});

test("cross-client engineering and PR template point to the same release truth", () => {
  for (const file of ["AGENTS.md", ".github/PULL_REQUEST_TEMPLATE.md"]) {
    assert.match(read(file), /docs\/RELEASE-START-HERE\.md/);
  }
  for (const file of [
    "docs/UNIVERSAL-RELEASE-OS.md",
    "docs/ELITE-UNIVERSAL-FAST-RELEASE.md",
    "docs/ONECLICK-RELEASE-CENTER.md",
    "docs/ELITE-UNIVERSAL-ONE-CLICK-INGRESS.md",
    "docs/ELITE-SINGLE-APPROVAL-RELEASE-V3.md",
  ]) {
    assert.match(read(file), /\(RELEASE-START-HERE\.md\)/);
  }
});

test("release entry never conflates source, requests, signing or live proof", () => {
  const doc = read("docs/RELEASE-START-HERE.md");
  for (const required of [
    "authorization: NONE",
    "execution: NOT_PERFORMED",
    "release_request",
    "release_status",
    "release_one_click",
    "STAGED_SOURCE_ONLY_OWNER_SIGNATURE_REQUIRED",
    "LIVE_VERIFIED",
    "ADAPTER_NOT_ENROLLED",
    "No CI wait",
  ]) {
    assert.ok(doc.includes(required), `missing release boundary: ${required}`);
  }
  assert.match(doc, /owner-controlled Artifact Release V3/i);
  assert.match(doc, /independent\s+review/i);
});

test("release guide local Markdown links all resolve inside repository", () => {
  const file = "docs/RELEASE-START-HERE.md";
  const body = read(file);
  const links = [...body.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)];
  assert.ok(links.length >= 7);
  for (const [, link] of links) {
    if (/^https?:\/\//.test(link)) continue;
    const full = path.resolve(root, "docs", link);
    assert.ok(full.startsWith(root + path.sep), `outside repository: ${link}`);
    assert.ok(fs.existsSync(full), `missing target: ${link}`);
  }
});
