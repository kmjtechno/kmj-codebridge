# Mission specification contract

Inspired by the spec-driven development methodology of [GitHub Spec Kit](https://github.com/github/spec-kit) (MIT). This implementation is native JavaScript, with no copied upstream code, executable extension or added dependency.

The pure compiler in `src/mission-spec.js` binds a project, source SHA, policy digest, goal, constitution, acceptance criteria and dependency-ordered tasks into a deterministic revision. Feature and bug modes share the same scope checks. A task handoff verifies the revision and carries only its mapped acceptance criteria. It is not an authorization.

The optional `mission_compile.specification` field adds mode, source SHA, policy digest, constitution and task-to-criterion mapping to the existing durable journal. The canonical spec is built from redacted mission text; `mission_status` exposes its revision and task-specific handoffs. Existing missions do not need migration. Source and policy references are caller assertions, not independent observations; use the existing context review and action preflight before execution. Worker dispatch, independent convergence evidence and signed deployment remain separate gates. Do not interpret a compiled specification as verification or completion.

An already-authorized coding recipe now receives bounded, task-specific acceptance criteria and specification revision from the journal. Source drift, oversized specification context, and detected cloud credentials fail closed before generation. The worker rechecks the same handoff before accepting generated patches; legacy missions retain their existing path. This does not enable coding workers or change provider, recipe, lease, approval or deployment permissions.

Mission status includes a per-criterion convergence report. It distinguishes recorded task completion and caller-reported evidence from matching historical CI. Neither establishes independent verification or authorizes merge or deployment. Fresh required checks, independent review and signed runtime admission remain mandatory.
