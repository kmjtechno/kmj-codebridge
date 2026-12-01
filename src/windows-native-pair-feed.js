import { downloadPinnedHttpsBytes } from "./update.js";
import {
  verifyWindowsNativePairBytes,
  verifyWindowsNativeSignedPair,
} from "./windows-native-signed-pair.js";

const FEED = "https://kmjtechno.com/codebridge/releases/stable";
const LIMIT = 1024 * 1024;

export function windowsNativePairUrls(plan) {
  if (
    plan?.state !== "NEW_SIGNED_RELEASE_CANDIDATE" ||
    typeof plan.revision !== "string" ||
    !/^[a-f0-9]{40}$/.test(plan.revision)
  )
    throw new Error("WINDOWS_NATIVE_PAIR_CANDIDATE_REQUIRED");
  const root = FEED + "/" + plan.revision + "/windows-x64/";
  return {
    manifest: root + "native-pair.json",
    signature: root + "native-pair.sig",
    supervisorExe: root + "kmj-supervisor-v2.exe",
    ownerControlExe: root + "kmj-supervisorctl.exe",
  };
}

// Owner-local use only. The runtime archive comes from the already verified
// signed runtime feed. Never follow latest independently for native files.
// No arbitrary URLs, paths, network callbacks, keys or commands from RPC.
// This returns authenticated bytes, not a protected installation or health.
export async function fetchWindowsNativeSignedPair(
  plan,
  runtimeArchive,
  trustedPublicKeyPem,
) {
  if (process.platform !== "win32" || process.arch !== "x64")
    throw new Error("WINDOWS_NATIVE_PAIR_PLATFORM_REQUIRED");
  const urls = windowsNativePairUrls(plan);
  const [raw, signature] = await Promise.all([
    downloadPinnedHttpsBytes(urls.manifest, { maxBytes: 16384 }),
    downloadPinnedHttpsBytes(urls.signature, { maxBytes: 1024 }),
  ]);
  const verified = verifyWindowsNativeSignedPair(
    raw,
    signature.toString("ascii").trim(),
    trustedPublicKeyPem,
    plan,
  );
  const components = verified.manifest.components;
  if (
    components.supervisorExe.bytes > LIMIT ||
    components.ownerControlExe.bytes > LIMIT
  )
    throw new Error("WINDOWS_NATIVE_PAIR_BINARY_TOO_LARGE");
  const [supervisorExe, ownerControlExe] = await Promise.all([
    downloadPinnedHttpsBytes(urls.supervisorExe, {
      maxBytes: components.supervisorExe.bytes,
    }),
    downloadPinnedHttpsBytes(urls.ownerControlExe, {
      maxBytes: components.ownerControlExe.bytes,
    }),
  ]);
  const artifacts = { runtimeArchive, supervisorExe, ownerControlExe };
  const receipt = verifyWindowsNativePairBytes(verified.manifest, artifacts);
  return {
    ...verified,
    ...receipt,
    rawManifest: raw,
    detachedSignature: signature.toString("ascii").trim(),
    artifacts,
  };
}
