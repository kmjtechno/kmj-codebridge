import { createHash } from "node:crypto";

const id = /^[A-Za-z0-9_-]{1,64}$/;
const digest = /^[a-f0-9]{64}$/;
const toolchain = /^[A-Za-z0-9._+-]{1,80}$/;

// Cache partition identity only. An installed trusted cache manager must
// still verify contents and maintain private permissions. Never derive a
// writable build directory from a user-supplied path or share private caches
// across projects/principals even if lockfile bytes happen to match.
export function isolatedBuildCacheKey({
  principal,
  project,
  lockDigest,
  toolchainVersion,
  platform,
  arch,
}) {
  if (
    ![principal, project, platform, arch].every(
      (value) => typeof value === "string" && id.test(value),
    ) ||
    typeof lockDigest !== "string" ||
    !digest.test(lockDigest) ||
    typeof toolchainVersion !== "string" ||
    !toolchain.test(toolchainVersion)
  )
    throw Error("HOST_CACHE_IDENTITY_INVALID");
  return createHash("sha256")
    .update(
      JSON.stringify([
        "kmj-cache-v1",
        principal,
        project,
        lockDigest,
        toolchainVersion,
        platform,
        arch,
      ]),
    )
    .digest("hex");
}
