# KMJ-elite Mail Engine dedicated root Supervisor — source-only preflight

**Status:** Code contract only. This repository source does **not** install a
root service, start a socket, rewrite the enrolled agent config, sign or
release the Mail Engine, stop Postfix, or change public SMTP/DNS.

## Why root RPC currently says SUPERVISOR_UNAVAILABLE

The enrolled device `kmj-mail-engine-kmj-elite` and sole project
`kmj-mail-engine` may be online through CodeBridge while **no root Supervisor
is attached**. `connection_overview=READY` only confirms the remote agent.

The Mail agent source checks an exact distinct Unix socket and explicitly
requires root-controlled opt-in. Sharing `/run/kmj-codebridge/supervisor.sock`
(Main Platform), the CloudOS socket, or the development socket would violate
project isolation. An absent or differently owned Mail socket is a blocker,
not permission to switch sockets.

## Owner-signed installer requirements for a future separate release

- The authorized machine must be **KMJ-elite**, under existing zero-cost
  infrastructure. An independent exact-SHA source review, signed owner
  approval, backup/rollback, and protected host preflight are mandatory.
- A separate root-owned systemd socket unit must provide exactly
  `/run/kmj-codebridge-mail/supervisor.sock`. Its parent directory must be
  owned by root, non-symlink and not group/world-writable; the socket must
  be a single-linked Unix socket **owned by the enrolled non-root Mail agent's
  UID and GID**, mode **0600**. Do not chmod/chgrp/ACL-share other sockets.
- The root service must use only the independently reviewed
  `KMJ_CODEBRIDGE_SUPERVISOR_PROFILE=mail-elite` profile, with immutable
  root-owned source and systemd socket activation. No root execution from
  the user-owned agent checkout.
- The operator, separately and explicitly, sets
  `KMJ_CODEBRIDGE_ELITE_MAIL_SUPERVISOR_BIND=1` in the correct Mail agent's
  root-owned systemd environment drop-in. No enrollment JSON/token copying,
  no secret printing, no bypass of agent startup scope checks. After a
  guarded agent restart, read back the exact unit, identity and socket.
- This **initial** source profile intentionally allows only bounded
  `device_status`. It rejects service restarts, shell commands, config
  or log access, Main Platform operations, mail sends, and public cutover.
  A root Supervisor becoming reachable is not a production release grant.
- A future separately reviewed and exact-owner-signed Mail cutover
  capability needs its *own* narrow release/rollback broker, public CA
  cert binding and renewal, no-SNI/SNI proof, queue/history backup,
  PROXYv2 source-IP antiabuse, and post-cutover external inbound/outbound
  delivery receipts. No such privileged release operation is enabled here.

## Source verification

```bash
node --test tests/elite-mail-supervisor-profile.test.js tests/elite-mail-supervisor-binding.test.js
```

`mail-elite` default-denies every RPC other than the fixed, bounded
`device_status`. A missing signed installer, root socket, or owner
permission remains **BLOCKED**, not **LIVE**.
