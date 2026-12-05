# Scoped IDE debugger transport

This candidate adds a native, dependency-free DAP stdio protocol engine for
trusted local adapters. It is not a public MCP debugging endpoint and does
not start a debugger, attach to a process, read a user's variables or widen
an agent grant.

- Strict bounded Content-Length and UTF-8 JSON frames, including fragmented
  and batched frames.
- Correlated request/response IDs, bounded outstanding requests and event
  metadata, explicit timeouts and connection close instead of replay.
- Fixed debugger command catalogue. Arbitrary expression evaluation, process
  attach, variable mutation and adapter reverse requests are denied.
- Raw adapter response bodies remain internal; they must not be sent to chat
  before path validation, response schemas and secret redaction.

The internal `createScopedDapSession` controller wraps the trusted host's
existing, exclusively owned DAP connection. A bounded observed stopped event
is required before thread inspection, stack inspection, unconditional
breakpoints or stepping. It reconstructs all admitted requests and rechecks
authorization, stop generation and the host-witnessed source revisions before
returning results. Stack frames expose only approved project source keys and
numeric positions, not host paths or raw names. Unapproved frames are omitted.
Event loss, termination, ambiguous replies and stale in-flight results fail
closed. There is no automatic replay. Tests exercise framed transport and
controller behavior, not a launched native debugger.

The internal `bindOwnedDapChild` host binding connects the scoped controller
to an already started, exclusively owned child process using real stdio pipes.
It bounds request time and total session lifetime, closes on stream or
protocol failure, drains private stderr without retaining it, and requests
cleanup through the trusted host's containment-bound callback. It never
selects an executable, launches a debugger, accepts a PID or kills an
unrelated process. Callback completion and direct-child close are reported
separately; neither attests descendant cleanup. Offline tests spawn a fixed
Node DAP fixture without a debuggee or network access.

Next acceptance: use the existing isolated exact-head lane and a separately
approved, pinned debugger binary; implement trusted launch configuration,
verified process-tree cleanup and authenticated project-scoped host/client
wiring. Add separately reviewed variable, watch and pause policies. Prove
the actual adapter on P520 and Linux. The in-memory and child-process fixture
tests establish transport/controller behavior only, not functional native Qt
debugging or physical hardware evidence. No package install, network debugger,
signed update or production mutation is part of this source batch.
