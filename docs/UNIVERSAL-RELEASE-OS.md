# KMJ Universal Release OS — phase 1 source implementation

> [!IMPORTANT]
> **Release routing and current evidence rules:** start at the
> [official KMJ Universal Release guide](RELEASE-START-HERE.md).
> This page describes one component/phase; its source, legacy examples or
> historical host observations do not by themselves establish a new LIVE
> signed release or override the installed owner-controlled V3 authority.

The existing owner-controlled Elite V3 release controller and Main Platform
staged activation remain the production authorities. This phase adds a shared,
read-only, deterministic release-planning contract. It does not enroll a
signer, change a policy, install a host service, or launch a production release.

## Fixed product inventory and plan

The registry covers 12 product repositories discovered in the connected KMJ
GitHub installation on 06-12-2026, plus the Main Platform ModelFabric component.
The Cloud IDE default branch is `kmj/product-main`; this is inventory evidence,
not proof that it is a protected deployable branch. The GitHub organization
profile and website repositories are excluded. Only CodeBridge V3 and Main
Platform staged source adapter contracts are currently identified; an adapter
name is not installation or readiness proof. Other products are explicitly
`ADAPTER_NOT_ENROLLED`.

Run the source CLI from a reviewed repository checkout:

```sh
node scripts/universal-release-plan.mjs --list
printf '%s\n' '{"mode":"one-click","projectIds":["codebridge","main-platform"],"notBefore":null,"observations":[]}' |
  node scripts/universal-release-plan.mjs --plan
```

The input is a bounded JSON report, not an approval or command. Each observation
must bind its fixed project, repository, branch, exact revision, optional
reported live revision, observation time and at most one report per fixed gate.
Each gate report binds that same revision, a categorical status, observation
time and a digest-shaped receipt identifier (null for unknown). The planner
does not verify signatures or receipt bytes. Reports older than five minutes
become unknown. Future times, duplicate reports, unexpected fields, unknown
projects, branch drift and malformed receipts are refused. Automatic and
scheduled modes are planning labels only. Scheduled times are bounded to 30
days; no scheduler is created here.

Every plan returns `authorization: NONE` and `execution: NOT_PERFORMED`, even
if every reported gate passes. Only the owning enrolled adapter may independently
verify its exact protected evidence, sign or mutate production. Raw reports,
digests, dashboard clicks and AI-generated requests can never supply that authority.

## Integration contract and next gates

1. Complete V3 evidence pagination and exact local ancestry repair in PR #1547;
   independently review the rollback-safe installed dependency upgrade. Do not
   bypass signer admission or re-enable a legacy channel.
2. Feed the planner authenticated, bounded status observations through the
   existing project-specific read-only status interfaces. Keep unknowns explicit.
3. Add a persistent release-intent ledger, idempotent request IDs, project
   single-flight locks and an owner-authenticated Main Platform Release Center.
   The ledger records intent and observations, not authorization.
4. Bind each enrolled adapter to its own immutable source, independent review,
   exact CI, signed artifact, owner policy, cost budget, backup/restore, staging,
   publication and live-health proofs. Release requests must fail closed if
   these are absent. Keep private keys inside the separately authorized signer.
5. Add reviewed Mail Engine, CloudOS, Windows and other product adapters
   individually; require real project-specific rollback and live readback before
   claiming automatic availability. ModelFabric remains separately verified
   even when the parent platform source is released.

No paid infrastructure is added by this phase. No claims of zero-cost cloud
execution, completed CI, signed deployment, production UI, or autonomous
execution are implied by the source implementation.

## CodeBridge as a first-class release request origin

Both **CodeBridge MCP and Mission Control** must be able to request releases
for their authorized projects, including CodeBridge itself. The source
contract in `src/universal-release-intent.js` models three fixed ingress
origins: CodeBridge MCP, Mission Control and Main Platform Super Admin.
The request contains only an idempotency key, fixed project ID, mode and
optional schedule. The future authenticated gateway derives the subject and
authorized project scope from its existing server-side authentication; it
reads the fixed repository's exact current revision itself. Neither the
scope, ingress identity, repository, branch, revision nor command may be
supplied by the chat client.

The contract binds every intent to the fixed adapter and immutable revision,
with a deterministic digest and scoped request identity. Reusing the same
identity with a changed binding must be rejected by the future persistent
ledger. It deliberately returns `REQUEST_ONLY`, `authorization: NONE` and
`execution: NOT_PERFORMED`. The pure function is not authentication or
durable admission and must not be directly exposed to a caller.

The subsequent reviewed gateway integration should expose a narrow release
request and read-only release status capability, enforce existing project
authorization and explicit owner policy, persist intent before returning an
accepted receipt, and dispatch only to a separately enrolled fixed adapter.
A CodeBridge self-update must be handled by the independently running Elite
V3 controller, with durable handoff and actual new gateway identity/health
readback; the requesting gateway must never sign, replace or restart itself.
Requests, retries, cancellation, and rollback must respect existing release
fences. No direct shell, arbitrary target, key access, approval override,
or automatic retry of an uncertain production mutation is introduced.

This PR adds only the request contract and tests. MCP tool registration,
authenticated gateway binding, durable queue, adapter execution and real
production verification are subsequent implementation gates.

## Durable intent ledger (server-side source)

The new Linux non-root server-side `UniversalReleaseIntentStore` records only
request intents. It uses Node 24's built-in SQLite, a private fixed subdirectory
under trusted application state, rollback-journal mode, FULL synchronous writes,
transactional inserts and a bounded row count. No additional npm package,
external database service or paid resource is required. Duplicate requests
return the immutable original receipt; a changed binding conflicts. The current
scope is revalidated on replay, and a corrupt stored row fails closed. The store
does not implement job consumption, release execution, project deployment locks,
root mutation, or signing. A separate reviewed gateway/authentication integration
must supply both the trusted subject and fresh server-side source observation.
Windows clients are not ledger hosts. Production installation and CI evidence
remain separate acceptance gates.

## Default-off CodeBridge MCP ingress pilot

The optional gateway `releaseIntentIngress` configuration enables a single
`release_request` tool for an explicitly enrolled owner subject and tenant.
The pilot supports the existing CodeBridge and Main Platform adapters and
an explicitly allowed Mail Engine **request-only** target. Mail requests
bind the fixed Elite Mail device/project and exact GitHub main SHA, record
`adapter: null`, and cannot dispatch, schedule or authorize deployment.
The owner must explicitly add `mail-engine` to `allowedTargets`; default
installations are unchanged. It requires OAuth with dynamic
user introspection, explicit per-device project grants, both read and write
scope, the gateway's existing authorization checks, and an allowlisted fixed
GitHub origin. The gateway obtains the exact current branch ref without its
metadata cache and rechecks project authorization before persisting the
immutable intent. No client supplies a repository, ref, command, device ID,
owner identity, authorization receipt or state path. The ledger path and
allowed targets are trusted operator configuration only.

The tool is not registered in default installations. No configuration was
enabled by this source change. A stored request is not a release authorization,
a worker claim, a signature, or a deployment. This pilot deliberately has no
executor or status claim for production; independent adapter enrollment,
execution contracts and live readback remain separate gates.

## Scoped release receipt status

The default-off ingress now exposes `release_status` as a read-only lookup
of the current enrolled owner's exact request key and project. The same
explicit project grant is required; unlike request creation, write scope
is not needed. Missing storage is not initialized by the lookup, and a
different owner or ungranted target cannot obtain the stored receipt.
The result explicitly marks `liveStatus: UNVERIFIED`. It is not a runtime
deployment status, adapter receipt, queue consumer, or proof of signing.

### Ledger admission hardening

Both write and read-only status paths must verify the exact version-one
table and internal primary-key index, not only the SQLite version number.
Unexpected triggers, views, tables or indexes fail closed. A status read
for a different project under the same owner/request key returns the
ordinary not-found receipt. It does not grant authority or initialize storage.
These checks are source-level hardening; the optional pilot still needs
actual owner enrollment and independent adapter execution evidence.

## Smart CI build-profile pilot

The same read-only Release OS CLI accepts `--ci-plan` with an exact
project/repository/branch, event, base and head SHA, completeness flag and
bounded file-status/mode comparison report. It recommends a faster PR profile
only for existing regular Python files in the Mail Engine pilot. All other
projects and incomplete, risky or release comparisons retain full validation.
The Mail Engine workflow independently computes its actual Git diff; the
planner report cannot authorize a fast build or satisfy an exact-head check.
Required tests, security checks, independent review, and the full release build
remain mandatory. No cache service, additional runner, signing key, or paid
infrastructure is introduced. No project is automatically enrolled for release.
