import test from "node:test";
import assert from "node:assert/strict";
import { windowsNativePairUrls } from "../src/windows-native-pair-feed.js";

test("native pair metadata and binaries use the same fixed revision", () => {
  const revision = "a".repeat(40);
  const urls = windowsNativePairUrls({
    state: "NEW_SIGNED_RELEASE_CANDIDATE",
    revision,
  });
  const root =
    "https://kmjtechno.com/codebridge/releases/stable/" +
    revision +
    "/windows-x64/";
  assert.deepEqual(urls, {
    manifest: root + "native-pair.json",
    signature: root + "native-pair.sig",
    supervisorExe: root + "kmj-supervisor-v2.exe",
    ownerControlExe: root + "kmj-supervisorctl.exe",
  });
});

test("native pair cannot select latest, a URL or an arbitrary release path", () => {
  for (const revision of ["latest", "../stable", "https://example.com"]) {
    assert.throws(() =>
      windowsNativePairUrls({
        state: "NEW_SIGNED_RELEASE_CANDIDATE",
        revision,
      }),
    );
  }
  assert.throws(() =>
    windowsNativePairUrls({
      state: "CURRENT_ACCEPTED_REVISION",
      revision: "a".repeat(40),
    }),
  );
});
