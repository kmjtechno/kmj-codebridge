# Mission specification contract

Inspired by the spec-driven development methodology of [GitHub Spec Kit](https://github.com/github/spec-kit) (MIT). This implementation is native JavaScript, with no copied upstream code, executable extension or added dependency.

The pure compiler in `src/mission-spec.js` binds a project, source SHA, policy digest, goal, constitution, acceptance criteria and dependency-ordered tasks into a deterministic revision. Feature and bug modes share the same scope checks. A task handoff verifies the revision and carries only its mapped acceptance criteria. It is not an authorization.

This is a foundation, not an activated Mission Control adapter. Persistence, actual test evidence, worker dispatch, convergence and signed deployment remain separate integration work. Do not interpret a compiled specification as verification or completion.
