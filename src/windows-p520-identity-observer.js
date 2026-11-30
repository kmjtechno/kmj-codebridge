import fs from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(
  new URL(
    "../scripts/windows/P520-AGENT-PROCESS-IDENTITY-READBACK.ps1",
    import.meta.url,
  ),
);
const POWERSHELL =
  "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const EXPECTED = [
  "P520_AGENT_TASK=NOT_REQUIRED_OWNER_SCOPE",
  "P520_AGENT_LOCK=CORRELATED_READ_ONLY",
  "P520_AGENT_PROCESS_IDENTITY=CORRELATED_READ_ONLY",
  "P520_SIGNED_RUNTIME=NOT_ATTESTED",
  "P520_RESTART_AUTHORIZATION=NOT_GRANTED",
  "P520_AUTOMATIC_UPDATE=NOT_ACTIVATED",
].join("\n");

const SCRIPT_SHA256 =
  "9888df61c3cc80626c807aa19ccda487cfa339d3aeb1f2f19fb2336fa6171040";

// Pin the exact reviewed ASCII source, allowing only checkout line endings.
// Execute the verified bytes themselves, not a second read of a mutable
// script path. No ExecutionPolicy override or caller-supplied script.
export function encodeP520IdentityProbe(bytes) {
  if (
    !Buffer.isBuffer(bytes) ||
    bytes.length > 12288 ||
    bytes.some((byte) => byte > 127)
  )
    throw new Error("P520_IDENTITY_PROBE_UNVERIFIED");
  const source = bytes.toString("ascii").replaceAll("\r\n", "\n");
  if (createHash("sha256").update(source).digest("hex") !== SCRIPT_SHA256)
    throw new Error("P520_IDENTITY_PROBE_UNVERIFIED");
  const encoded = Buffer.from(source, "utf16le").toString("base64");
  if (encoded.length > 31000) throw new Error("P520_IDENTITY_PROBE_UNVERIFIED");
  return encoded;
}

function readPinnedProbe() {
  const fd = fs.openSync(SCRIPT, "r");
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > 12288)
      throw new Error("P520_IDENTITY_PROBE_UNVERIFIED");
    const bytes = Buffer.alloc(stat.size);
    if (fs.readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length)
      throw new Error("P520_IDENTITY_PROBE_UNVERIFIED");
    return encodeP520IdentityProbe(bytes);
  } finally {
    fs.closeSync(fd);
  }
}

export function createP520IdentityObserver({
  config,
  runner,
  platform = process.platform,
  now = Date.now,
}) {
  if (
    platform !== "win32" ||
    config.pipeName !== "kmj-codebridge-supervisor-p520-studio" ||
    config.agent.restartTask ||
    config.projects.length !== 0 ||
    config.rustProjects.length !== 0 ||
    config.readOnlyProjects.length !== 1 ||
    config.readOnlyProjects[0].id !== "kmj-calibration-studio" ||
    typeof runner !== "function"
  )
    return null;

  let pending = false;
  let latest = null;
  const status = (state, ageMs = null) => ({
    state,
    observationAgeMs: ageMs,
    processIdentityCorrelated: state === "CORRELATED_READ_ONLY",
    signedRuntimeVerified: false,
    restartAuthorized: false,
    updateActivated: false,
  });

  // Single-flight, fixed read-only probe. Do not block the existing short
  // authenticated status RPC or grant a task restart from this observation.
  return () => {
    const age = latest ? now() - latest.at : null;
    if (latest && age >= 0 && age <= 5000) return status(latest.state, age);
    if (!pending) {
      pending = true;
      Promise.resolve()
        .then(() =>
          runner(
            POWERSHELL,
            [
              "-NoLogo",
              "-NoProfile",
              "-NonInteractive",
              "-EncodedCommand",
              readPinnedProbe(),
            ],
            { timeoutMs: 12000, maxBytes: 4096 },
          ),
        )
        .then((result) => {
          const correlated =
            result.exitCode === 0 &&
            !result.spawnFailed &&
            !result.timedOut &&
            !result.truncated &&
            !result.terminationUnverified &&
            typeof result.output === "string" &&
            result.output.replaceAll("\r\n", "\n").trimEnd() === EXPECTED;
          latest = {
            state: correlated ? "CORRELATED_READ_ONLY" : "UNVERIFIED",
            at: now(),
          };
        })
        .catch(() => {
          latest = { state: "UNVERIFIED", at: now() };
        })
        .finally(() => {
          pending = false;
        });
    }
    return status("OBSERVATION_PENDING");
  };
}
