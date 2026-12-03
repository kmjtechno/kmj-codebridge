import fs from "node:fs";
import path from "node:path";
import { createHash, createPublicKey } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  stageOfflineNativeFirstInstall,
  verifyOfflineNativeFirstStageEvidence,
} from "./windows-native-first-install-offline-stage.js";
import { inspectWindowsNativeCandidate } from "./windows-native-journal-flush.js";
import { readWindowsUpdateJournalFile } from "./windows-update-journal-storage.js";

const PIN =
  "2c49c1cea01c662416fd6b6bb4f1eb1d666165c5fcb58bebc436c7e6416c51f8";
const RECEIPT = [
  "SUPERVISOR_V2_FIRST_DORMANT_REGISTRATION=VERIFIED",
  "ACTIVATION_VERIFIED=NO",
  "AGENT_HEALTH_VERIFIED=NO",
].join("\n");

function reject() {
  throw new Error("WINDOWS_NATIVE_FIRST_PROVISION_UNVERIFIED");
}

function sha(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

// The exact local native command, never a shell or remotely supplied argv.
// The native control independently validates the held stages and TokenUser.
export function buildNativeFirstProvisionInvocation(
  identity,
  ownerEvidence,
  pem,
) {
  try {
    const key = createPublicKey(pem);
    const der = key.export({ type: "spki", format: "der" });
    if (
      key.asymmetricKeyType !== "ed25519" ||
      sha(der) !== PIN ||
      der.length !== 44
    )
      reject();
    const {
      sequence,
      revision,
      archiveSha256,
      manifestSha256,
      nativePairManifestSha256,
      nativePairCandidateName,
      nativeRuntimeCandidateName,
      archiveBytes,
    } = identity;
    const slot = (value) =>
      typeof value === "string" &&
      /^candidate-[a-f0-9]{40}-[A-Za-z0-9]{6}$/.test(value) &&
      value.startsWith("candidate-" + revision + "-");
    const digest = (value) =>
      typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
    const raw = ownerEvidence.rawGrant;
    const sig = ownerEvidence.detachedSignature;
    if (
      !Number.isSafeInteger(sequence) ||
      sequence < 1 ||
      typeof revision !== "string" ||
      !/^[a-f0-9]{40}$/.test(revision) ||
      !digest(archiveSha256) ||
      !digest(manifestSha256) ||
      !digest(nativePairManifestSha256) ||
      !slot(nativePairCandidateName) ||
      !slot(nativeRuntimeCandidateName) ||
      nativePairCandidateName.toLowerCase() ===
        nativeRuntimeCandidateName.toLowerCase() ||
      !Number.isSafeInteger(archiveBytes) ||
      archiveBytes < 1 ||
      archiveBytes > 64 * 1024 * 1024 ||
      !Buffer.isBuffer(raw) ||
      raw.length < 1 ||
      raw.length > 2048 ||
      raw.some((byte) => byte < 32 || byte > 126) ||
      typeof sig !== "string" ||
      !/^[A-Za-z0-9_-]{86}$/.test(sig)
    )
      reject();
    return {
      args: [
        "provision-first-with-grant",
        String(sequence),
        revision,
        archiveSha256,
        manifestSha256,
        nativePairManifestSha256,
        nativePairCandidateName,
        nativeRuntimeCandidateName,
        String(archiveBytes),
        der.subarray(12).toString("hex"),
      ],
      input: Buffer.concat([raw, Buffer.from("\n" + sig + "\n", "ascii")]),
    };
  } catch {
    reject();
  }
}

// A successful native exit and exact output are necessary but not enough.
// Require the same canonical journal bytes that were planned before SCM.
export function verifyNativeFirstProvisionReceipt(result, expected, observed) {
  if (
    result?.status !== 0 ||
    result.error ||
    result.signal ||
    result.stderr !== "" ||
    typeof result.stdout !== "string" ||
    result.stdout.length > 1024 ||
    result.stdout.replaceAll("\r\n", "\n").replace(/\n$/, "") !== RECEIPT ||
    observed?.sha256 !== expected?.sha256 ||
    observed?.records !== 1 ||
    observed?.row?.state !== "READY" ||
    observed.row.nativeBootstrap?.nativePairManifestSha256 !==
      expected.nativePairIdentity.nativePairManifestSha256
  )
    reject();
  return {
    sequence: expected.nativePairIdentity.sequence,
    revision: expected.nativePairIdentity.revision,
    journalSha256: observed.sha256,
    dormantRegistrationVerified: true,
    activationVerified: false,
    agentHealthVerified: false,
  };
}

// Elevated owner-local composition only, not an RPC or CLI-selected path.
// Caller independently admits trusted Node/npm and the local owner session.
// Never start SCM, stop the existing agent, or retry an ambiguous mutation.
export async function provisionOfflineNativeFirstInstall(privateRoot, input) {
  if (process.platform !== "win32" || process.arch !== "x64") reject();
  const proposal = await stageOfflineNativeFirstInstall(privateRoot, input);
  const evidence = verifyOfflineNativeFirstStageEvidence(
    input,
    Math.floor(Date.now() / 1000),
  );
  const identity = proposal.nativePairIdentity;
  if (
    identity.nativePairManifestSha256 !== evidence.pairDigest ||
    identity.revision !== evidence.plan.revision ||
    identity.sequence !== evidence.plan.sequence
  )
    reject();
  const invocation = buildNativeFirstProvisionInvocation(
    identity,
    input.ownerEvidence,
    input.trustedPublicKeyPem,
  );
  inspectWindowsNativeCandidate(privateRoot, identity.nativePairCandidateName);
  const slot = path.join(
    privateRoot,
    "stages",
    identity.nativePairCandidateName,
  );
  const exe = path.join(slot, "kmj-supervisorctl.exe");
  const expected = input.pairEvidence.artifacts.ownerControlExe;
  const stat = fs.lstatSync(exe);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.nlink !== 1 ||
    stat.size !== expected.length ||
    stat.size > 1024 * 1024 ||
    !fs.readFileSync(exe).equals(expected)
  )
    reject();
  // The signed control runs from the independently ACL-inspected stage.
  // It takes its own kernel lock and re-admits all exact signed objects.
  const result = spawnSync(exe, invocation.args, {
    cwd: slot,
    input: invocation.input,
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    timeout: 120000,
    maxBuffer: 4096,
    env: {
      SystemRoot: "C:\\Windows",
      windir: "C:\\Windows",
      PATH: "C:\\Windows\\System32",
    },
  });
  if (result.status !== 0 || result.error || result.signal) reject();
  return verifyNativeFirstProvisionReceipt(
    result,
    proposal,
    readWindowsUpdateJournalFile(privateRoot),
  );
}
