# Universal Windows signed owner-plan staging contract

**Source-only. Not an installer, an activated plan, or a claim of four live jobs.**

The existing P520-only signed owner activation helper cannot be reused on
another Windows PC without bypassing its exact host/device/project restrictions.
`prepareUniversalWindowsOwnerStage` in
`src/windows-owner-signed-stage.js` adds a **non-mutating**, generic bridge for
an already-approved, separately enrolled Windows 10/11 workstation. The native
owner-local caller is **not implemented in this change**.

The caller must first independently establish, on that Windows workstation:

1. Protected owner/private NTFS state directory, config, trusted public keyset,
   stable release public key, no reparse/hardlink or shared ACL, and exact owner SID.
2. Exact running agent PID, creation time, owner SID, native executable path,
   fixed CLI arguments, and enrolled browser-grant tenant/device/project binding.
3. Genuine signed stable release manifest and byte-for-byte installed runtime,
   with immutable release marker. A GitHub SHA is not a signed installation.
4. Out-of-band SHA-256 pins for exact config bytes and trusted Ed25519 public
   key JSON. The stage's `attested` object is a **host-only input**, not a
   self-asserted remote privilege proof.
5. Explicit owner approval to apply a signed entitlement. Never print, upload,
   cache in project source, or send a private config, gateway token or lease to
   ChatGPT or GitHub.

The companion `scripts/windows/stage-universal-owner-signed-runtime.mjs`
is an owner-local **stage-only** adapter. It verifies the independently pinned
Elite-signed stable release and matching installed source bytes before asking
Main Platform for an authentic owner lease. It writes only into two already
created, empty, same-device owner-private staging files using held file identity
and `fsync`. It does not replace `agent.json`, commit a license, start SCM,
restart a worker or publish credentials. The required native wrapper providing
secure NTFS ACL/owner, process/command identity, signer pins and final approved
commit is still pending. Calling this module directly is NOT an installation.

The pure stage checks all supplied exact scope and hashes, rejects foreign
hostnames and tenant/project/root/state changes, and calls only the fixed
Main Platform device renewal endpoint. It accepts **only** an actual Ed25519
ACTIVE owner-signed token bound to the enrolled device with exact owner-plan
limits and features. It outputs private staged configuration and JWS bytes to
its trusted native caller; it does not write either.

**Remaining work before any production use:** implement and independently
review native NTFS owner-only atomic staging/commit + rollback, immutable
release check, shutdown/idle proof, exact post-commit readback, authenticated
agent restart/reconnect, real per-device `execution_capacity` (four-or-more
jobs on the same agent), and at least two distinct physical Windows PC
acceptance runs. Do not downgrade P520-specific safeguards or use temporary
unsigned entitlements to "complete" this step. The existing fixed P520 helper
remains unchanged, and no installer is enabled by this change.

Node regression fixtures exercise two _simulated_ Windows machine identities,
foreign device/project rejections, and signed bad grants. These do **not**
constitute actual on-device production acceptance or issuer deployment.
