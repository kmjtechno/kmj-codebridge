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
  Graph-guided maps select up to eight direct neighbors from the already
  scanned candidate set, even if they were below the initial map cutoff.
  Unique extensionless JS/TS imports and directory index files are lexical
  hints; competing visible candidates are not guessed. Unscanned files,
  aliases, compiler resolution and dynamic calls remain outside coverage.
- A bounded per-project memory cache reuses derived graph metadata only
  after current policy-checked reads and exact content hashes. It stores
  no source text or disk state. Metadata is capped at 1,000 entries and
  2 MiB serialized size; oversized entries are not cached. This saves
  parsing CPU, not filesystem reads or authentication. Run
  `node scripts/benchmark-graph-metadata.js` for a synthetic cold/warm
  comparison with equality assertions, not a live speed claim.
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
