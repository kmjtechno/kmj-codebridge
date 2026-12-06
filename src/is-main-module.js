import fs from "node:fs";
import { fileURLToPath } from "node:url";

// Direct-invocation detection only, never release provenance or authorization.
// Node resolves ESM URLs through directory aliases, but argv[1] can retain the
// owner's original junction/symlink path. Lexical comparison silently skips
// CLI argument validation in that case. Imported modules still stay inert.
export function isMainModule(moduleUrl, entryPath = process.argv[1]) {
  if (typeof entryPath !== "string" || entryPath.length === 0) return false;
  try {
    const url = new URL(moduleUrl);
    if (url.protocol !== "file:" || url.search || url.hash) return false;
    return (
      fs.realpathSync.native(entryPath) ===
      fs.realpathSync.native(fileURLToPath(url))
    );
  } catch {
    return false;
  }
}
