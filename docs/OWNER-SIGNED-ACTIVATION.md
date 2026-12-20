# CodeBridge owner signed-plan activation

The Main Platform operator grants the CodeBridge owner plan to an **existing
Professional license**. This alone does not change a free-mode agent. The
agent must receive a real device-bound Ed25519-signed entitlement from Main
Platform's authenticated renewal endpoint.

The supported Linux owner-assisted activation helper is:

```bash
node scripts/activate-owner-admin.js \
  /etc/kmj-codebridge/agents/<existing-agent>.json \
  /etc/kmj-codebridge/owner-public-keys.json \
  /etc/kmj-codebridge/owner-device-credential
```

Do **not** paste a credential, signing key, signed lease, agent configuration
or API token into ChatGPT or GitHub. The public keys file is a JSON object
mapping signing key IDs to the **trusted public** SPKI PEMs; obtain it from
Main Platform's authenticated signing-key distribution. The credential file
must contain the already enrolled, active **device** renewal credential. Both
the credential and agent configuration must be regular files with private
permissions (0600), never symlinks. Use a trusted operator with appropriate
filesystem permissions.

The helper:

- Requires existing `license.mode=free` and valid agent configuration.
- Calls the fixed `https://kmjtechno.com/api/v1/codebridge/renew` endpoint
  using the existing device credential, starting at sequence -1.
- Verifies the returned signature, trusted key, tenant/device binding, active
  expiry, strict owner-plan limits (16 signed slots; 2,147,483,647 devices),
  and read/write/execute features **before** changing any file.
- Saves a private original-config backup, private signed lease and atomically
  replaces only the license configuration; all project grants are preserved.
  The renewable lease is placed in the agent's writable private state directory,
  not the read-only system configuration directory.
- Does not restart services or print credentials. The operator must
  explicitly restart the existing agent and check `execution_capacity`
  after confirming the backup and lease.

Never use this to mint an entitlement or modify the license without owner
approval. If the endpoint, credential, signer or grant is unavailable,
activation fails closed and the free-mode agent remains in place.

Windows activation is intentionally disabled until native ACL verification
is implemented. The job scheduler still respects CPU/RAM/disk pressure and
its durable queue limits; signed concurrency is a ceiling, not a guarantee.

**Current deployment status:** the helper is an opt-in release capability,
not evidence that the user's live agent is in signed mode. Only a successful
operator run, agent restart and verified capacity prove activation.

## Optional signed owner capability manifest (December 2026)

The authenticated Main Platform owner-bound renewal may now carry
`owner_capabilities` containing twelve exact P0/P1 capability IDs, matching
the frozen list in `src/owner-capability-claims.js`. The agent verifies the
Ed25519 signature, tenant/device binding, owner_unlimited=true, the legacy
16-job/2,147,483,647-device owner claim and the **complete ordered manifest**
before exposing the signed metadata. Partial, reordered, invented or
non-owner manifests fail closed. Existing legitimate Owner leases without this
optional field remain valid for backward compatibility.

The metadata describes the Owner Plan's engineering entitlement scope, **not**
an automatic permission to process private source, allocate four worker slots,
run a privileged shell, focus the Windows desktop or operate camera/projector
hardware. Every capability still needs separately admitted real runtime,
resource, model-cost, consent and signed installation evidence. A CodeBridge
source merge and Main Platform plan display alone do not prove live activation.
The paired Main Platform issuer implementation is PR #1458.

## P520 Windows Calibration Studio (source only, not activated)

The new `scripts/windows/ENABLE-P520-OWNER-SIGNED-ENTITLEMENT.ps1`
prepares the **existing enrolled** Studio device; it does not create a new
enrollment, issue an entitlement, bypass approval, restart the app or update a
supervisor. No commercial unlimited status is claimed until the live signed
lease and active device capacity are verified.

The owner-private directory
`%LOCALAPPDATA%\\KMJ-CodeBridge\\private\\devices\\kmj-kmj-calibration-studio-desktop-5fvjmet`
must already contain a real enrolled `agent.json`, `studio-supervisor.json`,
the operator-reviewed `owner-public-keys.json` (CodeBridge license SPKI
PEMs), and `trusted-stable-release-key.pem` (the **independently authenticated
public release signing key**, not a secret). All files and ancestors require
private protected NTFS ACLs; no symlinks, broad shares, project-root secrets
or inherited ACLs. The operator pins the SHA-256 of the license public-key
JSON separately. Do **not** derive trust from an unsigned downloaded key.

Activation verifies the approved exact runtime marker **and** fetches its
version-specific stable Ed25519-signed release manifest. It requires the
fixed owner release key fingerprint, verifies the manifest signature and
downloaded archive digest, and byte-matches every installed `src/`,
`scripts/`, `package.json` and `package-lock.json` file against that
signed archive. A missing, modified or unavailable release fails closed
before requesting the owner lease. It then requires the actual HTTPS
renewal to return a separately verified active, device-bound, signed
`owner_unlimited=true` claim with the canonical owner features and limits.
Only then are the original configuration backup and owner-private lease
committed. The running agent is **not** restarted.

The native preflight mode omits `-Apply`. For the migrated Studio checkout, explicitly
select `-ExpectedProjectRoot 'F:\KMJ Calibration Studio'` (the legacy D: checkout
remains the default). This must exactly match the existing owner-private
enrolled project root; it never changes the binding, permits an arbitrary
directory, or replaces a root migration procedure. The selected directory
must exist and pass the native ordinary-path check.

Applied mode additionally requires
`-Confirm OWNER_APPROVES_IDLE_SIGNED_ACTIVATION`; an independently verified
reviewed runtime SHA and separately obtained public-key JSON digest are
mandatory inputs. Never paste tokens, signing keys, lease JWS or private
agent config into chat. External gatewayTokenFile configurations are
intentionally denied in this initial Studio-only implementation.

The published production signer on Elite, actual trusted key distribution,
Windows script parser acceptance, on-device native ACL execution, signed
runtime rollout, successful authenticated renewal and post-restart
`execution_capacity` remain distinct production gates.

## Trust-pinned P520 public keyset import

The Elite-side product signing-key initializer in Main Platform PR #1313
prints only a **public RFC 8410 Ed25519 SPKI SHA-256 fingerprint** after
successful product-scoped registration. It does not expose a private key.
Obtain that fingerprint from an independently owner-attested Elite root
session, never from an unauthenticated HTTP result.

On the existing enrolled P520, the reviewed, signed CodeBridge runtime
provides \`scripts/windows/IMPORT-P520-OWNER-LICENSE-PUBLIC-KEYS.ps1\`.
It requires the independently attested exact
\`-PublicSpkiSha256 <64-lowercase-hex>\` and literal
\`-Confirm OWNER_APPROVES_PINNED_PUBLIC_KEY_IMPORT\`. The fixed HTTPS
endpoint \`https://kmjtechno.com/api/v1/codebridge/license-keys\` is fetched
with the existing public IPv4 DNS-pinned downloader, without redirects.
The importer verifies product \`KMJ_CODEBRIDGE\`, Ed25519 type, active
finite-validity key window, deterministic \`cb-license-\` key ID, canonical
base64url public key and matching out-of-band SPKI digest. It stores
only the matching public PEM in a private NTFS owner-only file, with
exclusive no-overwrite staging and SHA-256 receipt.

The import deliberately does **not** grant any license, issue a lease,
modify the existing agent config or gateway token, restart the Studio app
or bypass the required signed-runtime acceptance. It outputs
\`OWNER_PUBLIC_KEYS_SHA256\` as the local keyset JSON digest. Supply this
digest to the separately reviewed
\`ENABLE-P520-OWNER-SIGNED-ENTITLEMENT.ps1\` only after all Elite
renewal-service and Windows signed-runtime proofs pass. Existing key files
must be reviewed and rotated explicitly; the importer never overwrites them.
