# Native KMJ ModelFabric coding activation

This is the native route, not the legacy FreeLLMAPI adapter. A signed runtime,
a working Supervisor, a queue entry, and a started worker are separate facts.
None alone proves autonomous coding.

## Owner admission

Use the KMJ Main Platform owner panel at
https://kmjtechno.com/operator/modelfabric to create a dedicated, revocable,
short-lived token with private-source-coding scope. Never paste the token into
a chat, command line, Git, job output or a PR. Explicitly approve transfer of
only the selected tracked source files to the eligible free cloud provider.
Use a protected, owner-installed service environment for the token; preserve
existing enrollment and never print the effective environment.

For the specific writable project in its protected agent configuration, use
these worker settings (illustrative recipe, not a drop-in configuration):

```json
{
  "enabled": true,
  "inferenceRoute": "native-verified-free-cloud-only",
  "nativeModelFabricApproved": true,
  "cloudSourceTransferApproved": true,
  "cloudProxyApproved": false,
  "localProcessingApproved": false,
  "nativeTokenEnv": "CODEBRIDGE_KMJ_MODELFABRIC_TOKEN",
  "model": "modelfabric-auto",
  "maxTokens": 1024,
  "timeoutSeconds": 90,
  "recipes": {
    "pilot": {
      "verifyGate": "fast_check",
      "paths": ["src/example.js", "tests/example.test.js"],
      "contextPaths": ["src/example.js", "tests/example.test.js"]
    }
  }
}
```

Replace both example files with exact, existing tracked text files reviewed for
cloud transfer. Inspect the actual named gate command and arguments; only set
`autopilotCodingSafe: true` for a non-destructive independent verifier.
Require executable entitlement, a clean exact-head worktree, and available
capacity. Back up the existing protected config, validate the candidate against
the installed signed schema and stage only after the owner has approved the
recipe and source scope. Do not restart a busy agent; use the job-drained
activation path and preserve the previous config for rollback.

## Native free-price proof contract

A ModelFabric admission is no longer accepted from a ticket, quota counter
or planned free-route catalog alone. The fixed authenticated ModelFabric
endpoint must return a request-bound `native_admission` for
`modelfabric-auto` with route type `verified-free-cloud`, explicit
account no-charge verification, exact route binding, no paid fallback,
private-source approval, and **numeric zero** input/output USD-per-token
prices. Any absent, false, string `"0"` or positive price field blocks
both readiness and generation. The client passes those actual server
fields into the generation gate instead of synthesizing `true` and
`0` from ticket availability. The owner backend must independently
substantiate these account-specific statements before activation; an
older endpoint without this contract is intentionally unavailable.

## Owner-only read-only admission check

From a trusted exact-head checkout with locked dependencies, an owner can run
the native admission check using the dedicated token already present in a
protected environment. Do not place the token in the command or shell history.

```sh
node scripts/native-modelfabric-admission-check.mjs --confirm-readonly-native-admission
```

This checks a short-lived admission using only an authenticated GET to the
fixed native endpoint. Exit 0 means admission was verified at the instant of
the check; it does not authorize generation, transfer any source, activate a
worker, reserve quota for a task or prove the live signed runtime. Each actual
coding request still requires fresh request-bound admission. Exit 2 is a
blocker, not permission to use another inference route.

## Guarded native pilot configuration preparation

The owner-side `stageAdmittedNativePilot` helper in
`src/native-coding-pilot-stage.js` reuses the fixed Elite pilot plan and
candidate schema. It requires exact device/project, reviewed source revision,
explicit source-transfer consent for `src/skill-packs.js`, and the exact
reviewed `native_pilot_check` test gate with explicit
`autopilotCodingSafe: true`. The generated recipe pins
`approvedSourceHead` to the approved immutable commit; a different task
revision is rejected before model contact. The protected scoped token must pass
a fresh read-only native admission GET. Missing consent, token, quota,
changed preimages or configuration conflicts fail closed.

The result `ADMITTED_CANDIDATE_ONLY` is an in-memory private configuration
candidate, not a live worker. Never serialize it into chat, a tool receipt,
Git, or job output. This helper does not validate installed runtime
provenance, acquire a worktree, install the protected service credential,
write the active configuration, restart a service, reserve inference quota
or run inference. The owner must still independently verify the exact
reviewed checkout, signed runtime schema, idle/drained agent, available lane,
entitlement, protected backup and rollback before applying the candidate.
Each actual model request independently obtains fresh request-bound admission.

## First real coding task

The worker recognizes only keys of the form
`auto-code:pilot:FULL_40_CHARACTER_SOURCE_SHA`. Use the exact current source
HEAD, not the release metadata merge SHA unless that is actually checked out.
A generic roadmap task does not become an executable coding job. Start with a
small reviewable existing-file patch objective, not production deployment or an
unbounded roadmap. A request-specific native admission ticket must bind the
request to the zero-price route with available quota. Missing or expired
admission, token revocation, or unavailable capacity means no inference.
Never switch to a paid provider, local model or legacy router to recover.

Read back the actual worker runtime and scoped cached admission status, the
lease, exact SHA, model receipt, independent gate result and patch digest.
Cached admission is not proof of successful generation. Require the
VERIFIED_PATCH_AWAITING_REVIEW candidate and an independently reviewed result;
do not publish it automatically. Check restart recovery without replaying a
previous inference. Until all this is evidenced, autonomous coding is unproven.

For rollback, drain jobs and restore the previous protected project
configuration and service credential setup via the authorized operator.
Revoke the dedicated token through the owner panel if no longer needed.
Do not change the shared checkout, production gateway, other project services
or signing custody as part of coding activation.

## Native device credential exchange (candidate)

The internal `createNativeDeviceCredentialExchange` helper targets only
`https://kmjtechno.com/api/modelfabric/v1/device-credential`. It accepts the
existing protected, enrolled device credential and exact reviewed source
scope digest, never a GitHub credential. It rejects redirected, cacheable,
oversized, expired or differently scoped responses. The short-lived scoped
credential remains in memory and is only usable by an explicitly authorized
internal consumer. A lost or uncertain response waits for the potential
server-side credential to expire; it is not blindly retried. Revocation or
clock rollback invalidates local custody.

This helper is not wired into the live worker. Its ready state explicitly
does not attest inference admission. The existing generic bearer transport
continues to reject the distinct device credential format. A reviewed
device-aware dispatcher, exact source filtering, fresh strict-free-cloud
ticket, provider quota evidence and protected configuration are separate
activation gates. Do not send source using the exchange endpoint. Both
ModelFabric credential formats are protected by secret scans, context
filters, redaction and Git-child environment filtering.

## Exact device pilot transport (candidate)

The `createNativeDevicePilot` helper implements the paired exact-body pilot
contract of Main Platform PR #1383. The protected caller supplies the reviewed
tenant, device, project, exact source revision, SHA-256 of the approved compact
JSON body, and matching consent scope digest. Both the client and server
independently bind the body to that digest. An authorization callback must
remain true throughout exchange and dispatch. The transport sends no prompt
during credential exchange and sends the reviewed body only to the fixed
first-party pilot endpoint. The server owns all provider admission and
the durable one-attempt consent fence. A lost result must be reconciled
without retrying the source request. Output is untrusted and billing
verification is not claimed.

The candidate worker adapter connects this helper to the existing detached
worktree, committed-context, lease, patch-validation and independent safe-gate
path. The optional `nativeDevicePilot` worker configuration contains one
`recipe`, its exact approved `head`, `bodySha256` and `scopeDigest`. It is
mutually exclusive with the generic `nativeTokenEnv` route. The existing
enrolled gateway credential is reused only with the exact first-party HTTPS
gateway origin and matching tenant/device/project digest. An owner must review
the actual deterministic prompt bytes before configuring the digest. Only the
exact `auto-code:<recipe>:<head>` task is eligible. Local eligibility is
reported separately from verified provider admission; status is network-free.

The worker keeps the existing durable pre-generation checkpoint and the
server's one-attempt consent fence. An accepted patch remains review-only,
not committed, pushed or deployed. This source integration does not issue
owner consent, enroll a live credential or activate a deployed worker.
Independent exact-head tests, owner-approved protected configuration,
signed runtime activation and real free-quota/lease/QA proof are required.

## Preparing exact owner review bytes offline (candidate)

The worker and the offline review helper share the same deterministic prompt
builder. On ELITE Linux, the owner can use the candidate script in a trusted
reviewed checkout with a private, mode-0700 directory outside all project
roots. The mode-0600 review specification JSON contains only these fields:
`root` (absolute repository path), `tenant`, `device`, `project`, `head`,
`recipe` (the configured `approvedSourceHead`, `verifyGate`, `paths` and
`contextPaths`), `objective` and `maxTokens`.

```sh
node scripts/native-device-pilot-review.mjs --spec /private/review/spec.json --output /private/review/body.json --confirm-offline-review
```

The exact pinned revision and selected committed file bytes are checked.
Sensitive context, changed files, malformed identity and unsafe output
custody are denied. The new body file is mode 0600 and is never overwritten.
The console receipt contains only the revision, body and scope hashes and
explicitly unapproved/not-executed status. Review the actual local body before
authorizing these digests; do not paste the body or credentials into a chat
or logs. The helper does not change configuration, claim a task, enroll a
credential or send any request. On Windows the CLI is disabled until
independent ACL custody is implemented. The shared preparation function
remains testable across platforms.
