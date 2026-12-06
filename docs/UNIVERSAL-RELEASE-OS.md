# KMJ Universal Release OS — phase 1 source implementation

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
