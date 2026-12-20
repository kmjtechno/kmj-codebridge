import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fail } from "./errors.js";
import { verifyEntitlement } from "./license.js";

const FREE_ENTITLEMENT = Object.freeze({
  features: Object.freeze(["read", "write", "execute"]),
  limits: Object.freeze({ concurrent_jobs: 1 }),
});

// Builds the per-call entitlement check used by every tool and worker.
// `fallbackToFree` (signed mode, opt-in, single project) turns an authentic
// lapsed or revoked lease into Free limits instead of a lock-out. Tampering,
// replay, clock rollback, missing or unreadable tokens never fall back.
export function createLicenseProvider(
  c,
  stateDir,
  { now = () => Math.floor(Date.now() / 1000), onTransition } = {},
) {
  const licenseState = path.join(stateDir, "license-state.json");
  const hadPersistedFence = fs.existsSync(licenseState);
  let trusted = hadPersistedFence
    ? JSON.parse(fs.readFileSync(licenseState, "utf8"))
    : { sequence: -1, lastTime: 0 };
  // Persisted high-water values come only from verified signed admissions.
  // A malformed or nonnumeric disk row cannot relax clock/replay checks.
  if (
    c.license.mode === "signed" &&
    hadPersistedFence &&
    (!trusted ||
      typeof trusted !== "object" ||
      Array.isArray(trusted) ||
      !Number.isSafeInteger(trusted.sequence) ||
      trusted.sequence < 0 ||
      !Number.isSafeInteger(trusted.lastTime) ||
      trusted.lastTime <= 0)
  )
    fail("LICENSE_STATE_INVALID");
  // Report only CHANGES of licence state (never per tool call), so the audit
  // trail records ACTIVE -> REVOKED/FREE_FALLBACK/denied without flooding.
  let lastState;
  const observe = (kind, code) => {
    if (kind === lastState) return;
    const previous = lastState;
    lastState = kind;
    if (previous === undefined && kind === "ACTIVE") return;
    try {
      onTransition?.({ from: previous ?? null, to: kind, code: code ?? null });
    } catch {
      // Auditing must never change an entitlement decision.
    }
  };
  const provider = () => {
    if (c.license.mode === "free")
      return {
        features: [...FREE_ENTITLEMENT.features],
        limits: { ...FREE_ENTITLEMENT.limits },
      };
    const at = now();
    try {
      if (at + 60 < trusted.lastTime) fail("LICENSE_CLOCK_ROLLBACK");
      const token = fs.readFileSync(c.license.tokenFile, "utf8").trim();
      const p = verifyEntitlement(
        token,
        c.license.keys,
        { tenant: c.tenant, device: c.id },
        at,
      );
      if (p.sequence < trusted.sequence) fail("LICENSE_REPLAY");
      const advanced = {
        sequence: p.sequence,
        lastTime: Math.max(at, trusted.lastTime),
      };
      // The durable replay fence must match even when the signed clock or
      // sequence advances. Checking only the unchanged-state fast path would
      // allow a missing or downgraded file to be silently replaced on the
      // next second. First admission may create a genuinely absent fence.
      if (hadPersistedFence || trusted.sequence >= 0) {
        let observed;
        try {
          const st = fs.lstatSync(licenseState);
          if (
            !st.isFile() ||
            st.isSymbolicLink() ||
            st.nlink !== 1 ||
            st.size > 256
          )
            fail("LICENSE_STATE_UNAVAILABLE");
          observed = JSON.parse(fs.readFileSync(licenseState, "utf8"));
        } catch {
          fail("LICENSE_STATE_UNAVAILABLE");
        }
        if (
          observed?.sequence !== trusted.sequence ||
          observed?.lastTime !== trusted.lastTime
        )
          fail("LICENSE_STATE_DRIFT");
      } else if (fs.existsSync(licenseState)) {
        fail("LICENSE_STATE_DRIFT");
      }
      // Signed tokens are reverified at every admission, but repeated
      // checks within one second must not rewrite the same protected
      // high-water state. A newer sequence or clock second is persisted
      // immediately, before accepting the entitlement.
      if (
        advanced.sequence !== trusted.sequence ||
        advanced.lastTime !== trusted.lastTime
      ) {
        // A fixed .tmp name can be replaced by a stale file or a symlink.
        // Use CREATE_NEW on a random sibling so every high-water write owns
        // a fresh file. Flush its content before publishing the sequence.
        const tmp =
          licenseState + "." + randomBytes(16).toString("hex") + ".tmp";
        let fd = null;
        try {
          fd = fs.openSync(tmp, "wx", 0o600);
          fs.writeFileSync(fd, JSON.stringify(advanced));
          fs.fsyncSync(fd);
          fs.closeSync(fd);
          fd = null;
          fs.renameSync(tmp, licenseState);
          // A synced file is not a durable renamed directory entry on POSIX.
          // Do not authorize the signed lease until the containing directory
          // is also flushed. If that flush fails after rename, trust remains
          // unchanged and the next call detects disk drift (fail closed).
          // Node cannot fsync Windows directory handles through this API;
          // Windows requires a separately reviewed native durable journal.
          if (process.platform !== "win32") {
            const parentFd = fs.openSync(stateDir, "r");
            try {
              fs.fsyncSync(parentFd);
            } finally {
              fs.closeSync(parentFd);
            }
          }
        } finally {
          if (fd !== null) {
            try {
              fs.closeSync(fd);
            } catch {
              // Do not obscure the original write/flush failure.
            }
          }
          try {
            fs.unlinkSync(tmp);
          } catch (e) {
            if (e?.code !== "ENOENT") {
              // A cleanup failure must not authorize a failed rename.
              // The error from the attempted transaction still propagates.
            }
          }
        }
      }
      // A failed durable write must never advance in-process trust.
      trusted = advanced;
      // Persist the sequence BEFORE refusing: a revocation must raise the replay
      // high-water mark so an older ACTIVE token cannot be swapped back in.
      if (p.state === "REVOKED") fail("LICENSE_REVOKED");
      observe(p.state);
      // Internal scheduling sentinel, never accepted as a wire-format limit.
      // It is reachable only after verifying the signed owner claim.
      return p.owner_unlimited === true
        ? {
            ...p,
            limits: { ...p.limits, concurrent_jobs: Number.MAX_SAFE_INTEGER },
          }
        : p;
    } catch (e) {
      if (
        c.license.fallbackToFree === true &&
        (e?.code === "LICENSE_EXPIRED" || e?.code === "LICENSE_REVOKED")
      ) {
        observe("FREE_FALLBACK", e.code);
        return {
          features: [...FREE_ENTITLEMENT.features],
          limits: { ...FREE_ENTITLEMENT.limits },
          state: "FREE_FALLBACK",
          reason: e.code,
        };
      }
      observe("DENIED", typeof e?.code === "string" ? e.code : "UNKNOWN");
      throw e;
    }
  };
  provider.trusted = () => trusted;
  return provider;
}
