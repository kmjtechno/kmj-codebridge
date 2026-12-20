import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { compareVisualReceipts } from "../src/browser-visual-baseline.js";

const routes = ["/", "/products", "/login"];
const viewports = ["desktop", "tablet", "mobile"];
const hash = (value) => createHash("sha256").update(value).digest("hex");
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const value of bytes) {
    crc ^= value;
    for (let i = 0; i < 8; i++)
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, bytes) {
  const name = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, bytes])));
  return Buffer.concat([length, name, bytes, checksum]);
}
function png(width, height, color, { interlace = 0 } = {}) {
  const signature = Buffer.from("89504e470d0a1a0a", "hex");
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[12] = interlace;
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      Buffer.from(color).copy(raw, y * (1 + width * 4) + 1 + x * 4);
  return Buffer.concat([
    signature,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
function fixture(base, timestamp, picture = png(2, 2, [1, 2, 3, 255])) {
  fs.mkdirSync(base);
  const samples = [];
  for (const viewport of viewports)
    for (const route of routes) {
      const name =
        viewport + "-" + (route === "/" ? "home" : route.slice(1)) + ".png";
      fs.writeFileSync(path.join(base, name), picture);
      samples.push({
        viewport,
        path: route,
        screenshot: name,
        httpStatus: 200,
        brokenImages: 0,
        pendingImages: 0,
        failedImages: 0,
        overflowPx: 0,
        exceptions: 0,
        failures: [],
        sha256: hash(picture),
        bytes: picture.length,
      });
    }
  return {
    schema: "kmj-browser-v1",
    target: "kmj_public",
    origin: "https://kmjtechno.com",
    mode: "anonymous_read_only",
    verdict: "PASS",
    checkedAt: timestamp,
    samples,
  };
}

test("same-route private baseline verifies identical screenshot bytes", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-visual-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const oldDir = path.join(root, "old");
  const newDir = path.join(root, "new");
  const before = fixture(oldDir, "2026-12-13T10:00:00.000Z");
  const after = fixture(newDir, "2026-12-13T10:01:00.000Z");
  const proof = compareVisualReceipts(before, after, oldDir, newDir);
  assert.equal(proof.comparedRoutes, 9);
  assert.equal(proof.unchangedByteRoutes, 9);
  assert.equal(proof.changedByteRoutes, 0);
  assert.equal(proof.reviewSuggested, false);
  assert.equal(proof.designBaselineVerified, false);
  assert.equal(proof.visualApprovalGranted, false);
  assert.equal(proof.pixelComparisonVerified, true);
  assert.equal(proof.observedStyleUnverifiedRoutes, 9);
  assert.equal(JSON.stringify(proof).includes("sha256"), false);
});

test("pixel differences are measured, not inferred from a PNG hash", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-pixel-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const oldDir = path.join(root, "old");
  const newDir = path.join(root, "new");
  const before = fixture(oldDir, "2026-12-13T10:00:00.000Z");
  const after = fixture(newDir, "2026-12-13T10:01:00.000Z");
  const target = after.samples[3];
  const edited = png(2, 2, [9, 8, 7, 255]);
  fs.writeFileSync(path.join(newDir, target.screenshot), edited);
  target.sha256 = hash(edited);
  target.bytes = edited.length;
  const diff = compareVisualReceipts(before, after, oldDir, newDir);
  assert.equal(diff.changedByteRoutes, 1);
  assert.equal(diff.changedPixels, 4);
  assert.equal(diff.pixelsCompared, 4);
  assert.equal(diff.changes[0].path, target.path);
  assert.equal(diff.changes[0].state, "PIXEL_CHANGED");
  assert.equal(diff.reviewSuggested, true);
  assert.equal(diff.designBaselineVerified, false);
});

test("baseline rejects mutated screenshots, swapped route, and invalid time order", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-visual-guard-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const oldDir = path.join(root, "old");
  const newDir = path.join(root, "new");
  const before = fixture(oldDir, "2026-12-13T10:00:00.000Z");
  const after = fixture(newDir, "2026-12-13T10:01:00.000Z");
  const reject = () =>
    assert.throws(
      () => compareVisualReceipts(before, after, oldDir, newDir),
      /BROWSER_VISUAL_BASELINE_INVALID/,
    );
  after.samples[0].path = "/login";
  reject();
  after.samples[0].path = "/";
  after.checkedAt = before.checkedAt;
  reject();
  after.checkedAt = "2026-12-13T10:01:00.000Z";
  fs.writeFileSync(path.join(oldDir, "desktop-home.png"), Buffer.alloc(92));
  reject();
});

test("identical screenshot hashes cannot falsely verify malformed PNG bytes", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-visual-forged-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const oldDir = path.join(root, "old");
  const newDir = path.join(root, "new");
  const before = fixture(oldDir, "2026-12-13T10:00:00.000Z");
  const after = fixture(newDir, "2026-12-13T10:01:00.000Z");
  const forged = Buffer.alloc(96, 0);
  for (const [directory, receipt] of [
    [oldDir, before],
    [newDir, after],
  ]) {
    const sample = receipt.samples[0];
    fs.writeFileSync(path.join(directory, sample.screenshot), forged);
    sample.sha256 = hash(forged);
    sample.bytes = forged.length;
  }
  assert.throws(
    () => compareVisualReceipts(before, after, oldDir, newDir),
    /BROWSER_VISUAL_BASELINE_INVALID/,
  );
});

test("different dimensions and unsupported PNG are explicitly incomparable", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-visual-format-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const oldDir = path.join(root, "old");
  const newDir = path.join(root, "new");
  const before = fixture(oldDir, "2026-12-13T10:00:00.000Z");
  const after = fixture(newDir, "2026-12-13T10:01:00.000Z");
  const sample = after.samples[0];
  function update(image) {
    fs.writeFileSync(path.join(newDir, sample.screenshot), image);
    sample.bytes = image.length;
    sample.sha256 = hash(image);
  }
  update(png(3, 2, [1, 2, 3, 255]));
  const dimensions = compareVisualReceipts(before, after, oldDir, newDir);
  assert.equal(dimensions.changes[0].state, "DIMENSION_MISMATCH");
  assert.equal(dimensions.pixelComparisonVerified, false);
  update(png(2, 2, [1, 2, 3, 255], { interlace: 1 }));
  const unsupported = compareVisualReceipts(before, after, oldDir, newDir);
  assert.equal(unsupported.changes[0].state, "UNSUPPORTED_PNG");
  assert.equal(unsupported.reviewSuggested, true);
});

test("hashed style observations detect per-route drift without exposing CSS values", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-visual-styles-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const oldDir = path.join(root, "old");
  const newDir = path.join(root, "new");
  const before = fixture(oldDir, "2026-12-13T10:00:00.000Z");
  const after = fixture(newDir, "2026-12-13T10:01:00.000Z");
  const keys = [
    "rootColor",
    "rootBackground",
    "rootFontSize",
    "bodyColor",
    "bodyBackground",
    "bodyFontSize",
  ];
  for (const [index, sample] of before.samples.entries()) {
    sample.observedStyleHashes = Object.fromEntries(
      keys.map((key) => [key, hash(Buffer.from(key + index))]),
    );
    after.samples[index].observedStyleHashes = {
      ...sample.observedStyleHashes,
    };
  }
  const stable = compareVisualReceipts(before, after, oldDir, newDir);
  assert.equal(stable.observedStyleComparedRoutes, 9);
  assert.equal(stable.changedStyleRoutes, 0);
  after.samples[0].observedStyleHashes.rootColor = hash("changed color");
  const change = compareVisualReceipts(before, after, oldDir, newDir);
  assert.equal(change.changedByteRoutes, 0);
  assert.equal(change.changedStyleRoutes, 1);
  assert.deepEqual(change.changes[0].changedStyleKeys, ["rootColor"]);
  assert.equal(change.changes[0].state, "IDENTICAL_SCREENSHOT_BYTES");
  assert.equal(change.reviewSuggested, true);
  assert.equal(change.designBaselineVerified, false);
  assert.doesNotMatch(JSON.stringify(change), /changed color/);
  after.samples[0].observedStyleHashes = { rootColor: hash("incomplete") };
  assert.throws(
    () => compareVisualReceipts(before, after, oldDir, newDir),
    /BROWSER_VISUAL_BASELINE_INVALID/,
  );
});

test("baseline API must bind both jobs to fixed project and verified output", () => {
  const src = fs.readFileSync(
    new URL("../src/tools.js", import.meta.url),
    "utf8",
  );
  assert.match(src, /compareVisualReceipts/);
  assert.match(src, /baseline\?\.gate !== "browser-qa:kmj-public"/);
  assert.match(src, /baseline\.state !== "succeeded"/);
  assert.match(src, /BROWSER_VISUAL_BASELINE_INVALID/);
});
