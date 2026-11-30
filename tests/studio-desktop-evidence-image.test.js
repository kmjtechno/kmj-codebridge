import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  readStudioDesktopEvidence,
  STUDIO_IMAGE_MAX_BYTES,
} from "../src/studio-desktop-evidence.js";
import { toStudioImageToolResult } from "../src/studio-image-result.js";
import { definitions } from "../src/tools.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==",
  "base64",
);
const sha256 = createHash("sha256").update(png).digest("hex");
const evidenceId = "0123456789abcdef0123456789abcdef";
const device = "kmj-kmj-calibration-studio-desktop-5fvjmet";
const project = "kmj-calibration-studio";

function fixture(t) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "kmj-studio-png-"));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const file = path.join(stateDir, `kmj-desktop-${evidenceId}.png`);
  fs.writeFileSync(file, png, { flag: "wx", mode: 0o600 });
  return {
    file,
    args: {
      stateDir,
      device,
      project,
      evidenceId,
      expectedSha256: sha256,
      platform: "win32",
    },
  };
}

test("only the exact authorized P520 Studio evidence is transferable", (t) => {
  const { args } = fixture(t);
  const record = readStudioDesktopEvidence(args);
  assert.equal(record.sha256, sha256);
  assert.equal(record.bytes, png.length);
  assert.equal(record.width, 1);
  assert.equal(record.height, 1);
  assert.equal(record.data, png.toString("base64"));
  const shown = toStudioImageToolResult(record, sha256, evidenceId);
  assert.deepEqual(shown.content[0], {
    type: "image",
    data: record.data,
    mimeType: "image/png",
  });
  assert.equal(shown.structuredContent.sha256, sha256);
  assert.equal(shown.structuredContent.liveVisualAcceptance, false);
  assert.equal(
    JSON.stringify(shown.structuredContent).includes(record.data),
    false,
  );
});

test(
  "no arbitrary file paths, cross-projects or unverifiable captures",
  (t) => {
    const { args, file } = fixture(t);
    for (const modified of [
      { device: "kmj-codebridge-elite" },
      { project: "kmj-codebridge" },
      { platform: "linux" },
      { evidenceId: "../other" },
      { expectedSha256: "0".repeat(64) },
      { stateDir: "." },
    ]) {
      assert.throws(
        () => readStudioDesktopEvidence({ ...args, ...modified }),
        /STUDIO_IMAGE_EVIDENCE_UNVERIFIED/,
      );
    }
    fs.writeFileSync(file, "not a screenshot");
    assert.throws(
      () => readStudioDesktopEvidence(args),
      /STUDIO_IMAGE_EVIDENCE_UNVERIFIED/,
    );
  },
);

test("symlink, hardlink and oversize image attempts fail closed", (t) => {
  const { file, args } = fixture(t);
  fs.linkSync(file, file + ".linked");
  assert.throws(
    () => readStudioDesktopEvidence(args),
    /STUDIO_IMAGE_EVIDENCE_UNVERIFIED/,
  );
  fs.unlinkSync(file + ".linked");
  fs.unlinkSync(file);
  fs.symlinkSync(path.join(args.stateDir, "absent"), file);
  assert.throws(
    () => readStudioDesktopEvidence(args),
    /STUDIO_IMAGE_EVIDENCE_UNVERIFIED/,
  );
  fs.unlinkSync(file);
  fs.writeFileSync(file, Buffer.alloc(STUDIO_IMAGE_MAX_BYTES + 1, 0));
  assert.throws(
    () => readStudioDesktopEvidence(args),
    /STUDIO_IMAGE_EVIDENCE_UNVERIFIED/,
  );
});

test("gateway validates the PNG bytes and never echoes raw data as text", () => {
  const result = {
    evidenceId,
    sha256,
    bytes: png.length,
    width: 1,
    height: 1,
    mimeType: "image/png",
    data: png.toString("base64"),
  };
  for (const patch of [
    { evidenceId: "f".repeat(32) },
    { sha256: "f".repeat(64) },
    { data: "AAAA" },
    { width: 2 },
    { mimeType: "text/plain" },
    { bytes: STUDIO_IMAGE_MAX_BYTES + 1 },
  ]) {
    assert.throws(
      () => toStudioImageToolResult({ ...result, ...patch }, sha256, evidenceId),
      /STUDIO_IMAGE_RESULT_INVALID/,
    );
  }
  assert.deepEqual(
    Object.keys(
      toStudioImageToolResult(result, sha256, evidenceId).structuredContent,
    ).sort(),
    [
      "bytes",
      "evidenceId",
      "height",
      "liveVisualAcceptance",
      "sha256",
      "source",
      "width",
    ].sort(),
  );
});

test("private screenshot is a scoped, read-only tool, not arbitrary desktop control", () => {
  const def = definitions.studio_desktop_evidence_image;
  assert.equal(def.access, "read");
  assert.ok(def.input.evidenceId);
  assert.ok(def.input.expectedSha256);
  assert.equal(Object.hasOwn(def.input, "path"), false);
});
