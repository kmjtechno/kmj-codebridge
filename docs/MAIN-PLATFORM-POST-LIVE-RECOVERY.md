# Main Platform post-live isolated recovery — source-only draft

The existing preactivation refresh and its unit remain unchanged. They require
a distinct live predecessor and a staged candidate; an already-live candidate
cannot satisfy that contract. This diagnostic is not an alternative admission
or release route.

## Owner-controlled boundary

The separate profile is **not installed or enrolled**. It has no installer,
timer, Supervisor request, approval writer or activation entry point. Before
any future execution the owner must independently review the source, exact
closure and private-network sandbox, attest the historical backup binding and
enroll a separate fixed invocation on Elite. Do not use the stale production
approval or a 12-character release label as historical proof.

The reviewed owner binding is a new protected, root-only JSON file with
schema `kmj.elite.post-live-recovery-binding.v1` and precisely four keys:
`schema`, `liveSha`, `predecessorSha`, and `backupSha256`. Both release
identities must be full, different 40-hex SHAs and the backup digest a 64-hex
SHA-256. There is no generated or example binding that could be confused with
actual evidence. The script independently verifies both exact release trees
using the already pinned recovery closure, binds the historical backup
witness to the supplied identities/digest, and verifies full archive bytes.

The source reuses the existing pinned upload verifier and reviewed isolated
PG18 launcher. It invokes only the latter's private, dynamically unprivileged,
network-isolated sandbox against copied code trees and a disposable database,
never its preapproval root launcher. No live/staging pointer, database,
admission, approval, signing material, receipt directory or service is
modified. Private temporary restore files are cleaned up. Any failed guard or
restore produces only a bounded diagnostic BLOCKED output. PASS is diagnostic
only: it must not be interpreted as a new backup, physical rollback, signed
receipt, authenticated QA, release admission, or deployment.

## Current evidence

The source baseline was `8e6f1385ac600c7b8090f5d031b40803d9efc243`, observed
matching the clean Elite CodeBridge checkout. The historical release binding,
independent owner review, isolated unit enrollment, exact-head CI and runtime
rehearsal are not established by this draft. Production recovery receipts
remain untrusted until the existing separate evidence contract is satisfied.
