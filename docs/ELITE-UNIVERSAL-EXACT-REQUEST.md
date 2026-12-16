# Universal Release exact-source successor

The existing V3 controller and signer remain the only release authority.
The new offline candidate qualifies the installed observer controller and
signer against fixed SHA-256 pins and derives the exact-request successors.
No historical enrolled file is edited by this change.

An explicit controller request can bind an exact current-main SHA. The
signer rejects a moved source before entering its signing fence. The
controller rejects another in-flight revision and a mismatched staged
bundle. Existing automatic ticks, independent policy, CI, signature,
publication, recovery, and health checks remain mandatory.

This is source qualification, not a root installation or new MCP authority.
The installed controller, signer and source manifest require a separately
reviewed fenced migration before the request can be exposed to the existing
authenticated intent ingress. The automatic timer is not an exact-SHA
executor. Do not report a queued request, accepted invocation or GitHub
merge as a live deployment.

The remaining gates are atomic multi-file migration with rollback, durable
intent consumption through a fixed enrolled adapter, and independently
verified gateway/Supervisor live health. No paid service is added.
