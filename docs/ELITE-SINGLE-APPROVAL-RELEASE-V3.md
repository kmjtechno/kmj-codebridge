# Elite single-approval release V3

Status: admission, evidence acquisition and private spool candidate. V2 remains the active path. This
change does not authorize publication, sign a new sequence, or alter a live
service, GitHub rule, signing key, or device.

## Target

One independent review of the source PR, exact main push CI, then an
artifact-only release transaction on KMJ-elite. A second source PR containing
only a signed manifest should not be required by the future V3 channel.
The main branch remains protected with independent human review and strict CI.
No fake approval, privileged merge, or broad GitHub bypass token is allowed.

## Implemented admission kernel

The pure verifier consumes evidence acquired by a trusted local adapter. It
requires an enabled, expiring, bounded V3 owner policy, exact protected main,
a merged source PR, independent exact-head owner approval, complete review
evidence and all required CI checks. It verifies the existing pinned Ed25519
owner key, signed predecessor and candidate manifests, exact next sequence,
source ancestry evidence, manifest identity, archive digest and size. It
returns an admission result only. It cannot write a file or start a service.

The test seam accepts a fixture key and clock; only the pinned
`assessEliteArtifactPublication` wrapper is eligible for the host adapter.
Neither function is a remote tool or an authorization token. Caller-provided
GitHub evidence is not trusted. The positive test uses actual Ed25519 signing
with an ephemeral fixture key, never the owner key.

## Additional implemented slices

The fixed GitHub evidence adapter reads exact main, branch protection, merged
PR, reviews, complete exact-commit CI and bounded ancestry; it rechecks main
before returning. Pagination, source drift and incomplete evidence fail closed.
The private Linux spool stages the verified artifact in a dedicated private
account directory, with exclusive lock, no-overwrite writes, fsync and a
sticky failure fence. No public artifact or runtime is modified.

The CI watcher rejects truncated run and job listings. Consolidated #1330
readiness diagnostics are included in the same candidate; they report worker,
command, entitlement and browser gaps without granting privileges.

## Remaining installation and migration gates

1. Install and independently verify the fixed-origin acquisition adapter with
   a scoped GitHub identity; add local Git ancestry and an immediate source
   recheck at publication. Oversized or paginated evidence remains blocked.
2. Integrate the private spool with the reviewed nonroot Elite signer and
   a shared cross-version sequence ledger and single-flight lock. Intersect the V3 policy with the existing signer
   expiry and sequence cap; preserve sticky failure locks. Never export the
   private key or execute source-controlled scripts as root.
3. Build a root-owned publisher with an immutable artifact-only channel,
   atomic no-overwrite publication and independently verified HTTPS readback.
   Recheck signed bytes at the point of use; do not treat the kernel receipt
   or any caller-supplied SHA as permission to publish.
4. Migrate the feed discovery and existing root cutover logic together.
   Current V2 reads signed manifests from protected main and GitHub release
   archives; it must not silently switch to unreviewed branch contents.
   Verify consistent signed history across both channels, reject duplicate or
   skipped sequences, prevent simultaneous V2/V3 signing, and preserve rollback,
   cooldown and kill switches. First rehearse with a nonlive artifact.
5. Install only reviewed, hash-pinned adapters on Elite. Verify signed runtime,
   actual gateway and agent identities, mail RPC and Windows updater canaries.
   Keep the previous healthy runtime and restore path. Do not describe signing,
   publication or a queued job as a live deployment.

V3 policy enrollment is an explicit owner operation. No root or GitHub
permissions are changed by this candidate; no additional service is purchased.
