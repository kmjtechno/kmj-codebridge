# Owner-scoped one-click to existing V3

> [!IMPORTANT]
> **Release routing and current evidence rules:** start at the
> [official KMJ Universal Release guide](RELEASE-START-HERE.md).
> This page describes one component/phase; its source, legacy examples or
> historical host observations do not by themselves establish a new LIVE
> signed release or override the installed owner-controlled V3 authority.

The historic `release_request` and `release_status` remain read/write
**request-only** records. They never sign, execute or assert live.

The new `release_one_click` endpoint is **default off**. It exists only
when the trusted gateway configuration explicitly enables
`releaseIntentIngress.enableExactDispatch=true`, for the enrolled owner
tenant and exact CodeBridge device/project. It requires the owner's dynamic
read, write **and execute** grants. No caller-defined SHA, route, service,
path or shell is accepted. The gateway obtains the current main SHA from
its fixed read-only source observer and durably writes the immutable intent
before dispatching the exact value through the independently authorized existing Elite Main Platform root
agent, not the unprivileged development agent. A failed or interrupted dispatch never claims LIVE.

The ELITE development Supervisor, previously read-only, exposes exactly one
new opt-in operation: `artifact_v3_exact_request`. It validates the
full forty-hex revision and fixed confirmation, plus every root-owned parent
directory and exact installed controller SHA-256. It re-checks controller
identity immediately before starting the fixed Python V3 controller with
`--request-sha` and no shell; the controller checks the current GitHub main,
standing owner policy, full CI, private signing ledger, signed artifact,
rollback and gateway runtime independently. A request ACK is _not_ a
successful signing, publication, installation or LIVE attestation.

Enabling this requires protected signed runtime rollout, independent review
of the root Supervisor expansion, a previously reviewed Elite-only pinned
controller migration, and an owner-approved gateway configuration change.
Do not enable in an unverified host, or use a legacy/root shell fallback.
Status must be corroborated independently by signed gateway plus Supervisor
live health readback; there is no automatic root privilege escalation.

Root broker rule: both CodeBridge owner execute and Main Platform owner execute must be granted. The ELITE dev Supervisor is nonroot and never receives this root operation. The root Supervisor must be independently pinned to the same signed release, on Linux KMJ-elite with verified UID=0; root entrypoint is fixed to the same SHA-pinned V3 controller. ACK is not live proof.
