# Exact sequence 175 controller reconciliation

The manually owner-signed V5 sequence 175 is already running. The legacy V3
controller's journal is at sequence 174 and its signer ledger has a sequence 62
baseline with 112 published entries through 174. The active canonical V5
binding is `zzzzzz-kmj-active-release.conf`; the enrolled legacy helper expects
an exact numbered signed drop-in and otherwise reports `NO_SIGNED_OVERRIDE_FOUND`.

The recovery is limited to the already-published exact seq175 manifest and
archive. It performs no signing, publication, restart, new enrollment or policy
change. Default invocation is read-only and must positively verify all evidence.
The explicit apply mode takes the existing root and signer fences, verifies
both signed policies, exact current and previous signed artifacts, public
manifest/archive and the live gateway's direct and local proxy identities.
It pauses only the V3 release timer before any persistent write, archives all
previous ledger and state bytes by content digest, and creates one additional
exact-template compatibility drop-in without overwriting the V5 active file.
A daemon reload must preserve the running gateway PID and effective binding.
Only a successfully verified legacy live readback permits the ledger and state
CAS operations. The new ledger baseline is already-signed seq175, so 175 cannot
be reserved again. The old full ledger remains in root-private backups.

If a compatibility readback fails, only the exact newly created override may
be rolled back, followed by another daemon reload and a live baseline check.
An uncertain or independent change is preserved for owner review. Later partial
journal updates are resumable when both exact fences and all signed evidence
match. The timer intentionally stays paused after apply (or a post-pause
failure), avoiding an unapproved next signed release. Resume it only after the
remaining local QA failure and exact next source approval have been resolved.
Neither gateway nor Main Platform is restarted by this recovery.

This script must be independently reviewed, CI-passing and hash-pinned from
its exact reviewed commit before the owner runs it on KMJ-elite. Offline tests
cover the planning boundary, observed history length, conflicts, CAS and
compatibility rollback using temporary fixtures. They do not attest real host
mutation, timer state, gateway health, signer availability or next release.
