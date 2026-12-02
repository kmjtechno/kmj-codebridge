# Graph-first engineering and fast mission scheduling

This change is inspired by the upstream MIT-licensed
[codebase-memory-mcp](https://github.com/DeusData/codebase-memory-mcp) and
[Shrimp Task Manager](https://github.com/cjo4m06/mcp-shrimp-task-manager).
It is a native CodeBridge implementation, not a bundled or installed copy
of either project.

- Repository intelligence skips regex extraction on files without the exact
  identifier, finds a requested definition after the first 100 symbols, and
  counts definitions against the same result limit as references.
- The existing repository map uses one shared lexical symbol parser and emits
  up to 64 relative import/include edges between selected policy-visible files.
  Edges are lexical hints from bounded single lines, not a full AST or
  runtime call graph. Context packs keep changed files first, then direct
  dependency neighbors of strong query matches before unrelated files.
- HyperIndex reuses SQL statements during reconciliation and verifies each
  fallback result file once rather than once per matching line. This retains
  live policy checks and exact substring matching.
- The existing mission journal uses a project-local task ID map and a single
  priority scan instead of repeated global dependency scans and sorting.
  Mission status shows ready tasks and blocking dependency keys.
- Existing path authorization, bounded reads, journal durability, lease fencing,
  review and deployment gates remain in force.

No model, remote indexing, third-party executable, watcher or additional
hosting is installed. A full graph backend requires a pinned, reviewed
artifact, dependency-license review, isolation and benchmarks. The existing
HyperIndex reconciliation and Windows ACL restrictions are intentionally
preserved until equivalent freshness and security can be demonstrated.
