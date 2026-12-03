import test from "node:test";
import assert from "node:assert/strict";
import {
  assertWindowsX64Executable,
  stageWindowsNativePairUnderLock,
  observeRetainedWindowsNativePair,
} from "../src/windows-native-pair-stage.js";

function fixture() {
  const bytes = Buffer.alloc(256);
  bytes.writeUInt16LE(0x5a4d, 0);
  bytes.writeUInt32LE(64, 0x3c);
  bytes.writeUInt32LE(0x4550, 64);
  bytes.writeUInt16LE(0x8664, 68);
  bytes.writeUInt16LE(1, 70);
  bytes.writeUInt16LE(112, 84);
  bytes.writeUInt16LE(2, 86);
  bytes.writeUInt16LE(0x20b, 88);
  return bytes;
}

test("native pair preflight requires AMD64 PE32+ executable headers", () => {
  assert.doesNotThrow(() => assertWindowsX64Executable(fixture()));
  for (const [offset, value] of [
    [0, 0],
    [68, 0x14c],
    [68, 0xaa64],
    [70, 0],
    [84, 0],
    [86, 0x2002],
    [88, 0x10b],
  ]) {
    const bytes = fixture();
    bytes.writeUInt16LE(value, offset);
    assert.throws(() => assertWindowsX64Executable(bytes));
  }
  assert.throws(() => assertWindowsX64Executable(Buffer.alloc(64)));
  const bad = fixture();
  bad.writeUInt32LE(0xffffffff, 0x3c);
  assert.throws(() => assertWindowsX64Executable(bad));
});

test("native staging cannot be invoked with a fabricated lock", () => {
  assert.throws(
    () => stageWindowsNativePairUnderLock("ignored", {}, {}, {}, ""),
    /WINDOWS_NATIVE_PAIR_PLATFORM_REQUIRED|WINDOWS_UPDATE_LOCK_OWNERSHIP_REQUIRED/,
  );
});

test("offline pair readback requires the live transaction lock", () => {
  assert.throws(
    () => observeRetainedWindowsNativePair("ignored", {}, {}, ""),
    /WINDOWS_NATIVE_PAIR_PLATFORM_REQUIRED|WINDOWS_UPDATE_LOCK_OWNERSHIP_REQUIRED/,
  );
});
