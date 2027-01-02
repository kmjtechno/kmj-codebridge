import fs from "node:fs";
import { VERSION } from "./version.js";

// Availability hint only. No URL, path, command or trust material on the wire.
// The existing signed updater independently admits and verifies the release.
export const HINT_HEADER = "x-kmj-stable-sequence";

export function gatewaySequence(
  read = () =>
    fs.readFileSync(new URL("../.codebridge-release.json", import.meta.url)),
) {
  try {
    const marker = JSON.parse(read());
    if (
      marker?.schema === 1 &&
      marker.version === VERSION &&
      Number.isSafeInteger(marker.sequence) &&
      marker.sequence > 0 &&
      typeof marker.revision === "string" &&
      /^[a-f0-9]{40}$/.test(marker.revision) &&
      typeof marker.sha256 === "string" &&
      /^[a-f0-9]{64}$/.test(marker.sha256)
    )
      return String(marker.sequence);
  } catch {
    // Checkouts without an installed marker keep the original poll protocol.
  }
  return null;
}

export function createSignedUpdateHint({
  sequence,
  request,
  idle,
  now = Date.now,
}) {
  if (!Number.isSafeInteger(sequence) || sequence < 0 || !request) return null;
  let accepted = sequence;
  let running = false;
  let nextAttempt = 0;
  let delay = 30000;
  return async (raw) => {
    if (typeof raw !== "string" || !/^[1-9][0-9]{0,15}$/.test(raw)) return;
    const target = Number(raw);
    if (
      !Number.isSafeInteger(target) ||
      target <= accepted ||
      running ||
      now() < nextAttempt
    )
      return;
    running = true;
    try {
      if (!idle()) return;
      nextAttempt = now() + delay;
      delay = Math.min(delay * 2, 900000);
      // update_check only starts the enrolled signed oneshot. update_now can
      // fall back to development installs and must never be used here.
      const ack = await request({ op: "update_check" });
      if (ack?.accepted === true) {
        accepted = target;
        delay = 30000;
      }
    } catch {
      // Transport failure cannot invalidate a poll or lose a job. The timer
      // is still authoritative, including if the ACK preceded a failed run.
    } finally {
      running = false;
    }
  };
}
