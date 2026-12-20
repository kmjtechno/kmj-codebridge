# KMJ CineCore — exact native GitHub Gateway authorization

Scope: `kmjtechno/kmj-cinecore` (private). This adds a **default-OFF**, repository-specific option to the existing Render-hosted CodeBridge gateway.

## Operator activation (only after CI-green, review and live release of this code)

1. Confirm the current Render service is the existing `kmj-codebridge-gateway`, and its deployed source includes the exact opt-in parser.
2. Inspect the _existing gateway-held_ GitHub App/proxy credential's grant for the exact private CineCore repository. Do not expose secrets to ChatGPT or replace the protected repository list. The independent ChatGPT GitHub connector's permissions **are not** proof of gateway access.
3. Verify exact-head checks and independently reviewed PR before merge. The existing Render gateway auto-deploys on `main`; do not queue an extra deploy.
4. After the new gateway revision is healthy, merge **one** environment variable with `replace=false` and `deploy=true`: `CODEBRIDGE_ENABLE_CINECORE_REPOSITORY=true`. This opt-in refuses public/anonymous bridges, invalid values or missing gateway authentication. No other project is granted.
5. Recheck `github_connection_doctor({repository:"kmjtechno/kmj-cinecore"})`, then read-only `github_repository` and an exact-head PR CI check. Require `read_ready`. Prove a permitted mutation separately before claiming native write access. Verify existing repositories still function and non-allowlisted repositories remain denied.

## Rollback and security

If access fails, the deployment is unhealthy or authorization widens unexpectedly, merge `CODEBRIDGE_ENABLE_CINECORE_REPOSITORY=false` on the service and restore the previous known-good deploy through approved rollback. Do **not** use wildcard repositories, anonymous fallback, a broader agent identity, arbitrary repo write, token sharing, branch-protection bypass, or CI skipping.

Required minimum gateway identity: repository metadata read; Contents/PR/Issues read-write as necessary; Checks/Actions read. Workflows write only if specifically approved for editing workflow files. Admin permission is unnecessary. Device/project permission remains an independent gate.

This configuration flag authorizes a repository at the **gateway allowlist only**, subject to the already-protected server credential, GitHub upstream policy, and project workflow checks. It does not assert commercial release readiness.
