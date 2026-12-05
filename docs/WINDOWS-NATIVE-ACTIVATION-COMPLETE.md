# Complete native Windows activation contract

Status: source-only protocol and admission preparation. The privileged
activation transaction and Windows runtime acceptance remain incomplete. This
document does not authorize execution, change an installed policy, or attest a
Windows deployment. The implementation is separate from reliability PR #1496
and will belong to one complete native activation successor to merged PR #1489.

The current source implements canonical JavaScript/C++ protocol codecs, a
closed-by-default local drain guard and bounded gateway health tickets. The
codecs and guard are not wired to a privileged session launcher or an installed
agent entrypoint. Ticket verification proves fresh authenticated issuance and
exact claims; it explicitly does not prove process custody or activation.

## 1. Existing authority and the migration boundary

The existing native service is `KMJ-CodeBridge-SupervisorV2`. Its legacy fixed
image is the OS-known Program Files directory plus `\KMJ\kmj-supervisor-v2.exe`.
The protected update workspace is Program Files plus
`\KMJ-CodeBridge-SignedUpdate`. These roots come from the Windows known-folder
API, never an environment variable, request, URL, or caller-supplied path.

The existing owner/service DACL remains exact: LocalSystem can administer the
service; the enrolled owner has query/custom-control access; Administrators
have the existing read/query subset. Neither the owner nor Administrators gain
SERVICE_START, SERVICE_STOP, WRITE_DAC, WRITE_OWNER, or a general executor.
Inspection and `attest-first-activation` remain read-only.

The sequence61 bootstrap READY row proves admitted dormant installation, not a
running native61 agent. The actual legacy owner-session agent is a separate
predecessor. Its identity must be observed; it is not inferred from that row,
the project checkout, a running task, or a stale receipt. Initial migration and
an ordinary update are distinct transactions.

The existing first-activation grant and start-only MSI do not authorize this
migration. They retain their existing grammar and operation. A new, separately
versioned signed migration bundle and exact owner approval are required. A
valid old grant must fail admission for every new mutation entrypoint.

## 2. Versioned exact migration authority

The new bundle type is `KMJ_NATIVE_DORMANT_MIGRATION_V2`. Elite signs its
canonical bytes with the existing pinned Ed25519 authority. The separate
owner approval binds the complete bundle digest and the specific migration
operation. An expired or differently scoped approval never authorizes a new
activation. No approval is synthesized from generic development permission,
an existing install receipt, or an MSI exit code.

The closed canonical bundle contains these groups; their eventual serializer
and native parser must agree byte for byte and reject duplicates, unknown
fields, noncanonical numbers/strings, oversized input and alternate encodings:

| Group                | Required bindings                                                                                                                                                                                                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authority            | Schema/type, tenant, device, initiating project, complete canonical project set and its SHA256, enrolled owner SID, issue/expiry times, unique transaction ID                                                                                                                       |
| Dormant installation | Exact existing journal SHA256 and complete accepted identity; exact native pair manifest digest; installed supervisor/control digests; exact service name/account/start mode/config/DACL digest; STOPPED with PID0                                                                  |
| Legacy predecessor   | Observed process PID and creation time, owner SID and interactive session, executable identity, independently established runtime/config identity, existing autostart mechanism and exact readback digest; retained process object and subsequently verified owner-maintenance stop |
| Candidate            | Strictly higher signed sequence, source revision, release manifest/archive identities, native pair manifest and both executable identities, complete immutable runtime/dependency identities                                                                                        |
| Bootstrap            | Exact new migration MSI byte length/SHA256, embedded installer component identity and package identity; the installed staging/admission implementation pins                                                                                                                         |
| Operation            | Fixed migrate-dormant-to-native operation; exact initial predecessor and candidate; no caller-selected executable, shell, service, URL, task, or arbitrary file path                                                                                                                |

The legacy process tuple is short-lived evidence. A changed PID, creation time,
session, executable, task definition or enrollment requires a fresh observation
and exact owner approval; it is not silently normalized to the latest process.
Configuration contents and credentials remain local and are never printed in
the bundle readback. Digests are evidence bindings, not permissions.

The issuer must verify the new bundle and approval through a separately
reviewed, pinned issuer version. The existing activation issuer is not
automatically upgraded or repurposed by installing source files.

## 3. Legitimate installer-owned initial transaction

Initial migration uses Windows Installer's privileged installation channel,
after the owner verifies the complete signed bundle. The new package is
separate from the existing start-only package and has a separate exact table
validator. It may contain only the specifically reviewed native deferred
installation and rollback actions needed for this migration. No script custom
action, arbitrary command/property, DACL reset, SYSTEM scheduled task, service
takeover, or download is allowed.

The installer-owned native action must establish its real Windows Installer /
LocalSystem execution context and verify the exact protected bundle again.
Receiving an MSI handle, a command-line flag, a JSON boolean, or a matching
filename is insufficient. The owner wrapper performs the interactive owner
check; the privileged action independently rechecks the retained signed owner
binding and all protected preimages.

All downloads, release verification, offline dependency materialization and
runtime import checks finish before the service-start critical section. The
existing MSI `ServiceControl.Wait=1` is at most 30 seconds, not an unlimited
transaction timer. A new package must not disguise a longer download or npm
operation as successful service startup.

The actual legacy agent at `4f0a96ceba203315262da219d51b554e716355c9` has no
authenticated Windows admission-close/drain protocol. Its normal close path
interrupts pending and running jobs. Neither a sampled idle queue, an
owner-writable marker, a task status nor process exit proves graceful drain.
This profile therefore returns `LEGACY_DRAIN_UNSUPPORTED` and
`OWNER_STOP_REQUIRED` while that predecessor is running. It never sends a
termination, scheduled-task end or automatic graceful-stop command to it.

Initial migration supports an explicit owner-maintenance transition instead.
Before the owner stops the legacy agent, the fixed trusted installer action
opens and validates the actual process, holds its kernel object and the native
fence, and records its complete approved identity. The
owner controls the maintenance shutdown and the verified disabling of that
exact legacy autostart mechanism. The installer later requires the retained
process object to be signaled, exact autostart-disabled readback, no replacement
process and the same enrolled owner/session and protected preimages. An
already missing PID without this retained observation is insufficient. The
receipt says `OWNER_MAINTENANCE_STOPPED`; it does not claim that no work was
interrupted. Missing custody or a replacement process blocks migration.

The initial installer timeline is fixed:

1. The owner wrapper verifies the complete signed bundle, its separate exact
   owner approval, the materialized bytes and the present interactive owner.
   Its observations are proposals only; it cannot provide trusted retained
   process custody after that process has exited.
2. Windows Installer admits the exact new package. Its fixed native deferred
   action and rollback entrypoints are compiled, digest-bound package
   components, not a shell/script or general executable dispatcher. The exact
   table validator admits only those entrypoints and their fixed data format.
   The native action independently verifies the installer transaction context,
   System token, retained owner binding, package/component pins and protected
   bundle; a command-line mode or parent PID alone is not that proof.
3. The action acquires the existing protected single-flight fence, rechecks
   every preimage, opens and retains the actual still-running legacy process
   and signed source/predecessor file objects, and flushes a bounded migration
   intent. Only then does an MSI-supported interactive UI or authenticated
   already-present owner-session UI request owner maintenance. System/session0
   never displays a desktop prompt. Waiting and cancellation are bounded and
   do not signal or task-end the legacy process. After its exact held object
   is signaled, autostart-disabled/no-replacement readbacks pass and the owner
   is still present, the action creates immutable execution slots without
   overwriting the installed61 images and reserves the candidate identity.
   Changed PID, creation time or task preimage requires a fresh exact bundle
   and approval; cancellation cannot silently adopt a new predecessor.
4. It changes only the admitted service image/start configuration, retains the
   original service DACL and account, and starts the candidate as subordinate
   to the installer's transaction owner. The candidate establishes the actual
   owner-session host/Node custody with admission closed. The owner must still
   be present; initial migration cannot finish in a waiting-for-owner state.
5. The installer transaction owner independently verifies the direct gateway
   ticket, process/file identities and closed admission, commits and reads back
   the terminal journal/enrollment, then explicitly reopens and observes
   admission before releasing custody. MSI success without these receipts is
   not activation success.
6. A failure runs only the fixed, preimage-checked rollback. It may restore the
   exact dormant service and approved legacy continuity, but never converts a
   consumed native reservation into a fictitious native61 LIVE record. An
   ambiguous rollback keeps the protected fence and recovery evidence.

The installer-context proof and actual native component linkage remain review
and Windows acceptance gates; this document does not substitute for them.

## 4. Immutable execution slots and native self-update

Private stage files remain under `KMJ-CodeBridge-SignedUpdate`. Executable
copies use fixed, content-addressed descendants of Program Files `\KMJ`:

| Role                | Fixed layout                                                                                                                       |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Native pair         | `native-slots\<native-pair-manifest-sha256>\kmj-supervisor-v2.exe` and `kmj-supervisorctl.exe`                                     |
| Node runtime source | `runtime-slots\<release-manifest-sha256>\`                                                                                         |
| Node24 engine       | The separately admitted installed Node24 executable; exact path/bytes/ACL are bound by protected enrollment, never selected by RPC |

The executable-slot root is newly provisioned with the existing protected
native-image ACL policy: only Administrators/System mutate; permitted readers
can execute immutable public runtime bytes. Do not make the private update
workspace or its credentials/journal generally readable. Copy operations are
create-only, bounded, reject reparses/hardlinks, and verify file IDs and hashes
before and after writing. An existing slot is reusable only after exact full
readback, never after a name-only match. No slot GC is part of activation.

The SCM name/account/DACL stay fixed. Its ImagePath can select only the exact
verified active or pending native slot admitted by protected journal/intent.
The old legacy fixed image remains a separately recognized dormant predecessor;
it does not become an arbitrary image-path exception.

A running service cannot replace itself and then synchronously attest its own
successor. Native replacement therefore uses the signed control executable in
a fixed **internal handoff mode**, launched by the admitted System service.
This is not an owner CLI or MCP operation. Admission requires the real parent
service process, System/session0/service-SID context, exact signed control
image, a fresh protected intent, and ownership of the same transaction fence.
No externally supplied raw handle, PID, path or nonce creates authority.

Before the old service exits, the handoff process acknowledges verified custody
of the retained objects and transaction. The old instance reports a distinct
handoff outcome, not CURRENT or ACTIVATED. The handoff process waits for the
exact predecessor service process to exit, changes only the verified ImagePath,
starts the candidate, and observes the actual new SCM process and owner agent.
It owns the transaction through final commit or verified rollback. The new
service cannot race another update or reacquire a second lock while this
handoff is pending.

Transfer uses a move-only `HandoffCustody` whose constructor is private to the
verified native owner. The source duplicates inheritable copies of the same
root/lock/stage/file/process kernel objects, then uses same-session System
`CreateProcessW` with `STARTUPINFOEX` and an explicit handle allowlist. It never
uses `DUPLICATE_CLOSE_SOURCE`. Private inherited bootstrap/ACK pipes carry the
bounded handshake; a command-line nonce or serialized handle number cannot
authorize adoption.

The source creates the child suspended and flushes `HANDOFF_PREPARED`, binding
the transaction, owner epoch, prior journal digest, root/lock volume and file
IDs, exact source and child PID/FILETIME, signed control image and candidate
digests. After resume, the child validates the inherited objects, protected
intent and source SCM/token/image before replying `CUSTODY_READY`. The source
durably writes `HANDED_OFF` with the child owner, sends `GO`, and waits for
`OWNER_ACCEPTED`. Only then does it use explicit `detach_without_delete` and
exit without further mutation. The current directory-lock `release()` deletes
the lock on close; it must never run on transferred custody.

The child may change SCM only after the retained source process is signaled
and the exact service is stopped. The candidate service is subordinate while
handoff owns the fence: it cannot acquire a second fence, write a terminal
journal, reopen admission or delete the lock. An ambiguous ACK, flush or child
exit retains recovery evidence. Recovery opens the same existing directory
exclusively and proves the recorded participants dead; it does not delete and
recreate a lock or use its age as authority.

## 5. Separate owner-session host and Node agent

Keep the SCM broker in System/session0. The owner-session host uses the signed
control executable in a separate fixed internal mode. The broker selects only
the enrolled owner's already authenticated interactive session, verifies the
token SID/session, and launches that exact signed host with the user's token.
The session host never has System privileges.

The native session host verifies the broker's named-pipe server PID, creation
time, System/service-SID token, session0, fixed admitted image and pending/active
identity. The broker independently verifies the pipe client's PID, retained
process object, creation time, owner SID/session and signed host image. A pipe
name or matching SID alone is insufficient. Pipe ACLs remain owner/System-only,
remote clients are rejected, and first-instance/collision guards stay enabled.

The session host launches only the enrolled Node24 executable and the exact
immutable candidate runtime's fixed session entrypoint. Explicit executable,
arguments, working directory, minimal environment and interactive desktop are
derived from the admitted enrollment/slot. Do not inherit System credentials,
environment or arbitrary executable search paths. Hold the actual child
process object and verify creation time/session/token/image. Failure to obtain
the enrolled session or required existing privilege is a closed failure, never
a fallback to a System desktop or a new privilege grant.

The host and Node child communicate over private inherited pipe endpoints
created within the same owner session. The Node entrypoint reserves those
streams for the bounded protocol; diagnostic logs use a separate stream and
cannot be interpreted as protocol frames. This avoids claiming that a Node
named-pipe pathname alone authenticates a privileged server. No new listening
TCP port, arbitrary local API, or generic native executor is introduced.

Default owner-process security is insufficient: another process under the
same owner can otherwise modify memory or duplicate channel handles. Both the
broker-created session host and the host-created Node process use explicit
process and thread security attributes at creation, are created suspended and
are validated before resume. Their protected DACLs deny other owner processes
memory mutation, remote thread/context changes, handle duplication and
WRITE_DAC/WRITE_OWNER while preserving the creator's retained handles. An
OWNER_RIGHTS (`S-1-3-4`) ACE accounts for the object's owner's otherwise
implicit WRITE_DAC right. There is no post-launch hardening interval. Real
same-owner attack tests are required. The duplicated launch token's object
security and default DACL must also protect subsequently created threads;
hardening only the initial thread leaves a context-injection gap. No mutable
launch-token handle escapes the retained native custody. Tests attack a child
thread created after resume as well as the primary process/thread. Local
Administrators/System are outside
this isolation claim. This does not claim Windows protected-process status.

### Source increment: owner token and creation security

`owner-launch-custody/NativeOwnerLaunchSecurity` is a Windows-only preparation
component. It duplicates an already admitted primary token into private,
noninheritable custody and verifies the exact claimed account SID and token
session. The caller's source token remains unchanged. The duplicate has a
protected token-object DACL and a separate restricted `TokenDefaultDacl`;
its `TokenOwner` is set to the existing `TokenUser` SID so later default-created
objects have the enrolled user as their default owner. That field is distinct
from the token object's own security-descriptor owner, which is read back as
the enrolled user, SYSTEM or Administrators. No new privilege is granted.

Process and primary-thread creation descriptors use their respective limited
query/read masks. The common token default DACL grants the owner only
`READ_CONTROL`, because object-specific bits can mean mutation on another
object type. Each descriptor includes a limited `OWNER_RIGHTS` ACE to suppress
implicit owner `WRITE_DAC`. The component verifies the exact allow-list ACLs,
the private token handle's inheritance flag and both token security controls.
The eventual adapter must test the real owner host and Node runtime against
this deliberately restricted default DACL.

This component exposes neither its mutable token nor creation attributes in
the production library. It has no public process creation, resume, PID binding,
session selection or activation method. Matching a supplied token session,
including session zero, is only an identity comparison: the future admitted
adapter must independently select the enrolled owner's live interactive
session and prove grant, release, project-set and transaction authority. The
dormant installation grant is not reused for that purpose.

The separate disposable Windows fixture compiles test-only access to the same
preparation source. It creates only its own test executable suspended, retains
the original process and primary-thread handles, reads their identity and
security, then resumes that exact thread once. A same-SID restricted attacker
has Administrators disabled for allows and no enabled privileges other than
change notification. The fixture probes mutation rights individually before
and after resume, with positive query/read controls. It attacks a second
thread created with default attributes after resume. Separate omission cases
exercise an ordinary writable token-object DACL, an ordinary writable token
default DACL and ordinary process/thread creation ACLs. An actual owner-rights
control proves `WRITE_DAC` is obtainable when `OWNER_RIGHTS` is absent. Finally,
the source token's owner, default DACL and object descriptor must be unchanged.
If Windows assigns the privileged fixture creator as the primary objects'
owner, fixture setup changes only those disposable objects' owner to the test
user while they are suspended, through their original creation handles under
the restricted identity. The exact creation-time DACL must remain unchanged.
This ownership control makes the primary-object owner-rights probes meaningful;
it is not a production owner mutation or post-launch DACL hardening path.

These fixtures require actual Windows CTest execution; a skipped Linux wrapper
is not Windows evidence. Source preparation and fixture creation do not wire
the native host, broker launch adapter, activation or production deployment.
The process/thread handles in this fixture establish only the disposable
test's custody. The production retained-handle launch adapter remains pending.

The first Windows CI execution at source `536f53fb640687c94f293dda59c8befda835a9a1`
compiled the component and failed `CHILD_TOKEN_SECURITY_MISMATCH`. That shared
assertion does not identify which omission case or token invariant differed.
Fixture-only diagnostics now report the case, expected/actual outcome, token
identity comparisons and exact default/object ACL checks as bounded booleans
and error codes. They print no SIDs, LUIDs or security descriptors, and retain
the original failing assertion and all production checks. The failure remains
unresolved until actual Windows execution supplies those observations.

Protected enrollment and bootstrap bind the exact tenant and full sorted
unique project list, between 1 and 100 allowed IDs. The Node configuration must
match that whole list. `project` identifies an initiating member, not the only
queue to drain. `projectSetSha256` is SHA256 of UTF8 `JSON.stringify(projects)`
using ASCII order. The launch is rejected if the complete set cannot be proved.

## 6. Closed observation and drain protocol

Protocol identifier: `KMJ_NATIVE_OWNER_SESSION_V2`. The existing native
length-prefixed transport is reused, with an application bound of 4096 bytes.
Canonical field order, exact types and a fixed version are required. Reject
extra fields, duplicate keys, embedded NULs, invalid UTF8, partial/oversized
frames, timeout, wrong peer or an unexpected message for the current state.
The source-level `NativeOwnerSessionFrameTransport` primitive in
`owner_pipe_transport.*` enforces the 4096-byte bound when it reads the length
header, before allocating or receiving the payload, and before emitting a
write header. The generic `read_owner_frame()` / `write_owner_frame()` API
retains its 64 KiB limit and caller-owned handle contract for existing users.
The new primitive takes sole ownership of an already connected overlapped
byte-pipe handle from the existing native pipe factories. It closes that
handle on every frame exception and rejects all later reads and writes; no
partial payload escapes. Each frame shares one 1..30000 ms monotonic I/O
deadline and optional stop event. On cancellation, it joins the outstanding
overlapped operation before releasing its buffer/event; that kernel completion
join is not a hard wall-clock guarantee. The handle must not have an IOCP
association or concurrent I/O, cancellation, close, reconnect or aliases.

Disposable Windows pipe tests exercise the exact application boundary,
header-only oversize rejection, partial/disconnected/timed-out reads, stopping
a pending read, shared header/payload deadline, failed writes, permanent
close-on-failure and the unchanged legacy 64 KiB behavior. The constructor
checks pipe kind, not opening flags, peer identity or process custody; bytes
returned by the primitive remain unauthenticated. This source component is
not the owner-session host. Its eventual adapter must separately validate
the codec/peer/transcript, close on those failures, abort pending protocol
requests and leave admission closed. Codec tests alone prove none of the
Windows transport behavior, and these transport tests prove no activation.
Every connection is bound to a fresh 256-bit broker nonce, a per-launch UUID,
the exact transaction, tenant/device/project set, release manifest, source
revision and native-pair identities. Native process creation times are fixed
16-digit lowercase hexadecimal FILETIMEs, never lossy JSON numbers; Node
reports only its PID and native code checks the held process. Request numbers
are positive safe integers, start at one, increase exactly and match the one
outstanding request; at most 1024 are admitted per connection. Reconnects need
a fresh nonce and new request state. Neither endpoint accepts executable paths
or free-form commands. Initial Node admission is closed until an explicit,
durably committed reopen.

The broker initiates only these requests:

| Request                      | Required result                                                                                                                                       |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `observe`                    | Current process/runtime identity, fresh gateway evidence, actual active/queued work and admission state                                               |
| `close_admission`            | New local and forwarded work rejected, all relevant workers/draining responses accounted for, actual active/queued work zero, same identity and nonce |
| `reopen_admission`           | Exact durably committed active identity and live transaction owner rechecked; actual gate reopened and observed                                       |
| `stop_committed_predecessor` | Only an already drained, exactly retained predecessor; graceful stop and kernel exit readback; no arbitrary PID                                       |

The gateway extension uses `KMJ_NATIVE_GATEWAY_HEALTH_V1`. The broker creates a
fresh random 32-byte launch secret and retains its preimage. Only
`launchSecretSha256=SHA256(secretBytes)` reaches the held owner host and Node
over their authenticated private bootstrap. Neither raw secret nor hash goes
in argv, environment, logs, status or public receipts.

For each observe/close/reopen request the broker generates a fresh 64-hex
challenge. The transcript binds transactionId, launchId, nonce, operation,
requestId, tenant, device, initiating project, projectSetSha256, sequence,
revision, nativePairManifestSha256, releaseManifestSha256, journalSha256 and
gatewayChallenge. Node calls fixed enrolled HTTPS origin
`POST /agent/native-health/issue` using its existing Bearer credential. The
canonical body contains schema1, protocol, the complete transcript, the exact
sorted projects and launchSecretSha256. The gateway derives tenant/device and
the complete active project grants from authenticated configuration or fresh
introspection; client mismatch, pause or revocation is rejected. It records
runtime/native values as client claims, not execution attestation, and includes
its own catalog contract and gateway revision.

The gateway returns a fresh random 64-hex ticket with a lifetime of at most
30 seconds. Pending entries and per-agent issue rate are bounded; only ticket
and secret hashes are retained. Node returns the ticket in its observation.
The broker itself then calls the same fixed HTTPS origin
`POST /agent/native-health/verify`, with `Authorization: NativeLaunch <secret>`
and the exact transcript plus ticket. Certificate verification is mandatory,
redirects are forbidden, and response size/time are bounded. The verifier
matches the preimage hash, ticket hash, authoritative scope, all claims, expiry
and unconsumed state atomically. It consumes a successful ticket and returns
`VERIFIED_ISSUANCE`, `scopeAuthenticatedAtIssue:true` and
`runtimeCustodyVerified:false`. A lost response requires a new challenge; no
ticket is reused.

This exact verify route is dispatched before generic `/agent/*` Bearer auth;
`identifyAgent` never accepts NativeLaunch. The capability grants no polling,
job, configuration or license access. The broker trusts only the result of
its own direct TLS request and compares every claim against its held native
process/file identities. Node-relayed JSON, gateway echo, old `{ok:true}`,
anonymous `/healthz` or a saved receipt is insufficient. A missing extension,
wrong scope/revision or stale challenge leaves health unverified. Unrelated
agents retain their existing health behavior.

The drain implementation includes running/queued jobs for every enrolled
project, tool handlers and unfinished response delivery, plus all enabled
local worker loops. Observations report separate uint32 activeRequests,
pendingResponses, activeJobs and queuedJobs counts and a workersIdle boolean.
`DRAINED` requires all four counts zero, workersIdle true and admission closed;
`STOPPING` ACK is never a health or successful-stop receipt. Closing
admission is observable state, not simply sending a request. Cooperative file
markers remain useful for the existing legacy path, but retain their explicit
`nativeActivationVerified=false` meaning.

## 7. State, commit and rollback

The canonical update journal remains the signed sequence authority. Never
truncate it, reset its high-water mark, invent an older accepted row, or treat
an MSI registry anchor as that authority. A separate protected transaction
intent records exact file IDs/hashes, process identities, service preimages,
current phase and intended next mutation. Flush/readback uncertainty retains
the fence and cannot report success.

| Phase                       | Required invariant                                                                                                                                             |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OBSERVED`                  | Signed bundle, actual owner, dormant/current service, live predecessor and all protected preimages verified; no activation mutation                            |
| `STAGED`                    | Complete immutable candidate/native/runtime bytes verified; predecessor still intact                                                                           |
| `DRAINED`                   | Authenticated exact predecessor; no new admission and no active/queued work                                                                                    |
| `OWNER_MAINTENANCE_STOPPED` | Initial legacy predecessor's retained process has exited and exact autostart is disabled; no graceful-drain claim                                              |
| `RESERVED`                  | Exactly one monotonic PENDING journal reservation durably flushed before activation                                                                            |
| `HANDED_OFF`                | Independently authenticated handoff owner holds the same fence and retained objects                                                                            |
| `CANDIDATE_STARTED`         | Actual SCM process and owner-session child identities match the admitted candidate; health still pending                                                       |
| `CANDIDATE_VERIFIED`        | Fresh authenticated gateway/catalog evidence and both process identities match; admission still closed                                                         |
| `COMMITTED`                 | Exact terminal READY record flushed/read back; active identity rechecked; admission reopened and observed before fence release                                 |
| `ROLLED_BACK`               | Only an independently healthy prior native pair may receive the existing ROLLED_BACK journal transition; candidate high-water sequence remains consumed        |
| `LEGACY_RESTORED`           | Initial migration restored the exact legacy runtime and dormant service preimages; this is not native61 LIVE and cannot manufacture a healthy native READY row |
| `RECOVERY_REQUIRED`         | Any uncertain identity, mutation, flush, peer, stop, startup, health, restore or fence release remains blocked with evidence retained                          |

Initial migration failure after reservation may restore the legacy process and
dormant service, but keeps the consumed reservation and protected recovery
evidence. Report legacy continuity separately from native activation; do not
resume automatic native updates as though that bootstrap READY had been live.
Ordinary native rollback must verify the exact previously live native pair,
both new process objects and fresh gateway reconnect before reopening work.

All filesystem/service mutations compare their exact preimages immediately
before acting. Rollback only reverses changes whose ownership and expected
postimage are proved; it never clobbers an occupied/foreign slot or unknown
service configuration. Preserve both predecessor slots and diagnostic evidence.

## 8. Crash recovery and startup

An existing lock with no matching protected intent remains an owner
reconciliation case. It is not stale merely because it is old or a process
cannot be queried. Recovery requires positive proof that the recorded owner
process has exited, exact retained journal/intent/object identities, trusted
ACLs and an unambiguous admissible phase. Access denial and unknown PID identity
are not death proofs. Recovery runs under exclusive native custody and never
deletes a lock to try again.

For a fully verified pending candidate, recovery may complete only its exact
already-authorized terminal transition. For a verified predecessor, it may
finish the permitted rollback. Partial bytes, conflicting processes, missing
objects or an ambiguous service postimage retain the fence. Expired authority
can never start a new activation; it does not forbid restoring an already
mutated transaction's exact verified predecessor under its protected intent.

Manual custom-control128 and the timer use one backend and one fence. Duplicate
requests coalesce; active owner work is deferred without interruption. A
startup worker thread is not health. The SCM host reports RUNNING only after
the admitted startup state permits it; handed-off startup is a separately
authenticated phase, not permission to fake CURRENT.

Autostart is enabled only after verified native activation, durable identity
and recovery readiness. A fixed bounded restart policy may recover a healthy
service; a recovery-required journal does not enter a restart loop. No owner
pause, legacy task or unrelated desktop agent is modified by assumption.

`WAITING_FOR_OWNER_SESSION` is a distinct broker-only boot state. It is allowed
only when a protected completed-native-enrollment record links to an actually
committed and verified activation, the latest canonical journal is terminal
and current, active immutable native/runtime identities and service DACL match,
no intent/fence remains unresolved, and enrollment explicitly authorizes owner
session autostart. The dormant61 READY/start-only receipt never satisfies this
gate. SCM may report RUNNING for broker control readiness, but native
CURRENT/LIVE and agentHealthVerified remain false; the last committed identity
is historical. A matching interactive-session event triggers fresh WTS
SID/session/token verification before launch, and owner pause remains honored.
Initial migration or a pending initial candidate requires the actual owner
session and must block/roll back when it is absent; it cannot convert to waiting
success or a System-desktop fallback.

## 9. Required evidence and implementation gates

Still missing from the source-only candidate are the verified deferred MSI
transaction authority, immutable execution-slot materialization, the actual
System-to-System custody handoff, protected owner-session host/Node launch and
transport adapters, durable activation/rollback wiring, and physical Windows
acceptance. No migration package or owner activation command is ready.

Source gates: exact canonical bundle/parser agreement; old-grant rejection;
real production backend linkage; strict caller/peer/process admission; positive
custody transfer; immutable slot rules; phase-specific crash recovery; no
standalone public privileged entrypoint. All shared contracts need independent
review before the corresponding privileged implementation is connected.

Tests must exercise real disposable file/process/pipe objects where available:
wrong owner/session/PID, PID reuse, server/client substitution, replay/timeout,
partial frames, expired grant, wrong old journal, unchanged and changed DACL,
busy queued/running jobs, response completion, simultaneous manual/timer calls,
every durable mutation boundary, self-update handoff, failed candidate startup,
successful ordinary rollback, and legacy-restored-but-not-native-live outcomes.
Test-only adapters never enter the production service target. No CI test starts
the real named service, alters host policy, signs a release, or deploys a device.

Release gates remain: one complete successor PR; exact combined Windows/Linux
CI and independent review; Elite-only signed higher native pair and migration
bundle; exact owner approval; physical Windows10 acceptance of actual service
and owner-session process identity, authenticated gateway reconnect, manual and
timer update, failure rollback, crash recovery and reboot. SOURCE/TEST/CI,
installed bytes, agent runtime and production activation are separate receipts.

## References

- Existing implementation: `native_transaction_coordinator.hpp`,
  `native_update_directory_lock.*`, `owner_service_security.*`,
  `owner_pipe_security.*`, `owner_pipe_transport.*`, `process-custody/*`,
  `src/windows-update-transaction.js`, `src/windows-agent-drain.js`.
- Microsoft: [WTSQueryUserToken](https://learn.microsoft.com/en-us/windows/win32/api/wtsapi32/nf-wtsapi32-wtsqueryusertoken).
- Microsoft: [CreateProcessAsUserW](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-createprocessasuserw).
- Microsoft: [GetNamedPipeClientProcessId](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-getnamedpipeclientprocessid).
- Microsoft: [ServiceControl table](https://learn.microsoft.com/en-us/windows/win32/msi/servicecontrol-table).
- Microsoft: [DuplicateTokenEx](https://learn.microsoft.com/en-us/windows/win32/api/securitybaseapi/nf-securitybaseapi-duplicatetokenex), [TokenOwner](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-token_owner) and [access-token object rights](https://learn.microsoft.com/en-us/windows/win32/secauthz/access-rights-for-access-token-objects).
- Microsoft: [OWNER_RIGHTS semantics](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-dtyp/81d92bba-d22b-4a8c-908a-554ab29148ab), [thread security](https://learn.microsoft.com/en-us/windows/win32/procthread/thread-security-and-access-rights) and [CreateRestrictedToken](https://learn.microsoft.com/en-us/windows/win32/api/securitybaseapi/nf-securitybaseapi-createrestrictedtoken).
