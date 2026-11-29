# KMJ Calibration Studio — protected private GitHub authorization

Status: **operator-only source helper; not installed or live activated**.
The CodeBridge development mailbox requested exact private repository
`kmjtechno/KMJ-Calibration-Studio` access. The gateway currently reports
`repository_not_allowed`. Source PR #1312 added exact-allowlist planning and
private metadata/main-ref verification; it did not mutate the gateway.

Only an authorized gateway host operator may run the following helper in a
reviewed, tracked-clean CodeBridge checkout at an independently approved
commit. No ChatGPT tool, agent-provided shell, wildcard, alternate connector,
or production application account is authorized to modify the protected
gateway configuration.

1. Identify the effective gateway config path **locally** (do not paste the
   protected path, config, private token or environment here). Confirm the
   existing token environment is available to the trusted operator process and
   that the token itself has repository permission.
2. Run `node scripts/repair-private-calibration-studio-repo.mjs --check
/ABSOLUTE/PROTECTED/gateway.json` on the gateway Linux host. Check prints
   only fixed status and an input SHA-256; it makes **no writes**. If private
   repository metadata/main ref cannot be authenticated, stop.
3. After exact owner/operator authorization and config backup checks, run
   `node scripts/repair-private-calibration-studio-repo.mjs --apply
/ABSOLUTE/PROTECTED/gateway.json <EXACT_CONFIG_SHA256>` with that check
   receipt. Apply requires root, refuses changed config, preserves existing
   allowlist/OAuth and protected mode/ownership, writes an exclusive backup,
   and installs only the exact repo entry. No service restart is performed.
   The fixed stage gateway path `/etc/kmj-codebridge-stage/gateway.json` may
   retain mode `0640` only with a root-owned protected parent and matching
   group ID. Verify active service identity and runtime group membership
   separately. All other group-readable paths remain denied.
4. Separately apply the existing protected, signed gateway cutover and
   rollback policy. Check current active runtime and zero in-flight jobs before
   changing service state.
5. Independently verify through **the CodeBridge gateway**:
   `github_connection_doctor` must return an authorized read; the exact
   Studio repository read must work and test authorizations must remain scoped;
   an unrelated private repo must still be denied. GitHub connector access
   from a different authorization domain is not evidence for this gate.

There is no automatic broad root shell or universal PowerShell permission.
Project commands must have explicit exact-path, timeout, process identity,
network and rollback guards. P520 development and optical calibration require
separate signed runtime, authenticated Supervisor, and permitted hardware QA
under idle-rig/operator consent. No untrusted files, credentials, signed
release policies or dirty P520 worktrees may be overwritten.

**Live acceptance:** owner/operator check receipt + backup + gateway
activation + post-activation exact private repo read/write test + deny-other
test; until then `STUDIO_GITHUB_ACCESS=BLOCKED`.
