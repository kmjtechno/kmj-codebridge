# Automatic signed artifact releases V3

> [!IMPORTANT]
> **Release routing and current evidence rules:** start at the
> [official KMJ Universal Release guide](RELEASE-START-HERE.md).
> This page describes one component/phase; its source, legacy examples or
> historical host observations do not by themselves establish a new LIVE
> signed release or override the installed owner-controlled V3 authority.

Status: implementation candidate. The source and its tests do not establish
host installation, policy enrollment, a signed release, or a live deployment.

## Routine release flow

V3 removes the second PR that previously carried only a signed release
manifest. After a source change reaches protected main and its exact commit
passes the required checks, a fixed nonroot signer and a root publication
service perform one bounded transaction:

1. Acquire current main, source PR, independent review, protection, required
   checks and local ancestry evidence from their fixed sources.
2. Intersect the existing signing policy with the enabled, expiring V3 owner
   policy. Check both policies again immediately before key use.
3. Reserve the next sequence in a durable shared ledger, package immutable
   Git objects without running source hooks or build scripts, and sign the
   exact manifest with the existing pinned owner key.
4. Stage the complete signed bundle privately. The root publisher independently
   verifies signature, identity, archive digest and size, current policy,
   key-free source preflight and current main before its first public write.
5. Publish the complete immutable directory atomically, verify the exact bytes
   through the fixed HTTPS origin, acknowledge publication and advance the
   existing signed feed atomically.
6. Wait for the signed updater to install the runtime. Drain gateway tool
   requests, complete in-flight responses, perform the existing guarded
   cutover, and verify the actual process and both local gateway origins.

Normal artifact releases require no second manifest PR, manual SHA entry,
per-release root command, or second manual release approval. Source PR rules
remain enforced by GitHub and by the signing admission checks. This system
does not submit approvals, change branch rules or grant a merge bypass.

The timer does not wait inside a tick for CI or updater readiness. It defers
and obtains fresh evidence on a later tick. A pending gateway cutover must
finish before another release is signed. The existing cutover cooldown is
preserved. Feed work reads the exact successor rather than scanning the whole
published history, and superseded gateway overrides are archived when needed
while retaining the active and preceding configuration.

The deployment smoke resolves the public signed `stable/latest` pair, using
the pinned owner key and the committed signed catalog as its minimum sequence.
It requires the exact same manifest and signature in the immutable revision
directory, then checks that the feed did not move during the observation.
A same-sequence metadata conflict, unsigned feed, sequence below the committed
floor, redirect or partial publication fails the smoke. This stateless smoke
does not persist the highest previously observed V3 sequence; the installed
updater maintains its own durable anti-replay state. The actual gateway must
report that verified public source revision. A source push and a publication receipt remain distinct
from that live gateway proof; V3 does not need another manifest commit for the
smoke to recognize a newer signed release.

## Ownership and recovery

V1, V2 and V3 share the installed nonroot signer's lock. Enrolling V3 causes
the updated legacy signing and release entrypoints to defer. Unknown installed
source bytes are not overwritten by migration. The installer preserves the
known previous bytes for recovery and does not copy keys or credentials.

The ledger reserves a sequence before the private key is read. An existing
reservation cannot be skipped or reused. Complete signed bundles can recover
from interrupted staging after proving the old process is gone, verifying the
pinned signature and reacquiring current policy, source, review and CI
evidence. Recovery replays existing signed bytes; it never signs the same
reservation again. A publication acknowledgment is exact root-owned metadata
bound to sequence, revision, manifest digest and archive digest. It proves
publication only.

Root publication resumes only an exact signed prefix in its private staging
directory. Conflicting private bytes and all conflicting public files remain
blocked. State, publication, acknowledgment and lock transitions include
directory durability checks. A policy digest is bound to each pending root
transaction, so changing the standing policy cannot silently reauthorize it.

Gateway drain uses a live root process identity and a fresh nonce. The gateway
blocks new authenticated tool calls while allowing health, discovery, agent
polls and existing results. It acknowledges only after both outstanding work
and response delivery have finished. A stale nonce, reused PID, malformed
intent or unsafe filesystem entry cannot authorize a restart.

An interrupted cutover can be reconciled only from the exact recorded lock
identity, a proven dead previous owner and actual healthy target runtime.
Unknown locks and failed or ambiguous rollback outcomes remain fenced. A
release file, printed success message, queued command or publication ACK never
counts as a live receipt.

## One-time enrollment

`owner_install_elite_artifact_release_v3.py` installs pinned adapters and a
separate service/timer. Its bounded arguments select allowed source reviewers,
a sequence ceiling and a validity period. The V3 policy cannot exceed the
existing signing policy's expiry or ceiling. Dry-run source/policy preflight
does not prove that the running gateway supports drain.

Enrollment requires the existing owner-controlled account, signing policy,
public trust, signed updater and healthy gateway. The installer verifies the
running gateway's drain capability before the channel handoff. The first
deployment of drain-capable gateway code is therefore a bootstrap prerequisite;
copying the new source or starting a timer does not satisfy it. No remote MCP
request can install these root adapters or supply arbitrary keys, URLs, paths,
commands or approval evidence.

After enrollment, disabling either applicable kill switch or disabling or
expiring the policy stops the transaction at its next authority check. Pending
source CI is routinely retryable. Main moving after signing but before first
publication, an incomplete uncertain signing result, an unknown installed
file, an interrupted override-retention transaction or a failed rollback
requires deliberate reconciliation. The automatic
path preserves exact-source and no-sequence-reuse guarantees in those cases.

## Validation

The regression suites exercise actual disposable Ed25519 signatures, real Git
archives, filesystem durability and subprocess crash boundaries. Gateway
integration tests hold real MCP results and delayed HTTP responses across a
drain request. Root host tests exercise immutable publication, partial-write
replay, policy changes, state recovery and cutover-lock reconciliation. These
are local verification results; final CI, installation and live health must be
reported separately.
