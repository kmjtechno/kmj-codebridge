# KMJ Mail Engine — owner-signed read-only Supervisor admission (10122026 IST)

This is a dedicated, **read-only** Mail Engine Supervisor enrollment; it does
**not** grant arbitrary production root commands and does **not** activate the
public mail listener. Existing Postfix/OpenDKIM and other CodeBridge projects
remain outside its authority.

## Already installed on KMJ-elite: READ-ONLY status only

If `elite-mail-supervisor-readonly-doctor.py --read-only` already reports
`local_structure_observed: true` with all six structural checks true,
**do not rerun the create-only owner installer**. On 10122026 IST this exact
host reported 6/6 structure PASS and the separately scoped `device_status`
RPC also succeeded. A second installation is deliberately denied as a unit
collision. The CodeBridge `connection_doctor` false-negative was repaired
in reviewed source PR #1627; its signed deployment/readback is a separate step.

For a future host with no Mail Supervisor, the one-time installation
preflight below is *read-only*. Run it only after confirming the dedicated
service/socket is absent. It does not itself issue a privileged grant.

## One owner-only preflight for an ABSENT Supervisor

Do not put `set -e` or `exit` in the top-level interactive root shell: an
error must not close the SSH window. The entire preflight is in a subshell;
afterward the shell prints the exit status even on failure.

```bash
(
  RUNTIME="$(readlink -e /opt/kmj-codebridge-stable/current)" || {
    echo "MAIL_SIGNED_RUNTIME=UNAVAILABLE"
    exit 2
  }
  case "$RUNTIME" in
    /opt/kmj-codebridge-stable/releases/*) ;;
    *) echo "MAIL_SIGNED_RUNTIME=UNTRUSTED"; exit 2 ;;
  esac
  REV="$(python3 - "$RUNTIME/.codebridge-release.json" <<'PY'
import json, re, sys
with open(sys.argv[1], encoding="utf-8") as f:
    payload = json.load(f)
revision = payload.get("revision")
if type(revision) is not str or not re.fullmatch(r"[a-f0-9]{40}", revision):
    raise SystemExit("MAIL_SIGNED_REVISION=BLOCKED")
print(revision)
PY
)" || {
    echo "MAIL_SIGNED_REVISION=BLOCKED"
    exit 2
  }
  sudo python3 "$RUNTIME/scripts/production/owner_install_elite_mail_supervisor.py" --revision "$REV"
)
printf 'MAIL_PREFLIGHT_EXIT=%s\n' "$?"
echo "TERMINAL_STILL_OPEN"
```

Only on an absent, eligible host should the output include
`MAIL_SIGNED_SOURCE_AND_ENROLLMENT=PASS` and
`MAIL_SUPERVISOR_INSTALL=DRY_RUN_NO_CHANGES`.
Any other result is a STOP; never disable hardening, reuse another project's
root Supervisor, or apply to an already installed Mail socket.

The owner installer now emits only a fixed list of actionable, safe blocker
codes; unexpected exceptions and potentially sensitive diagnostic data are
collapsed to `BLOCKED_OWNER_REVIEW_REQUIRED`. No key, credential, path or
raw privileged stderr is printed.

## Later owner-controlled activation

Only after the above exact preflight passes, an independently reviewed
signed-current runtime and an explicit owner-controlled drain/rollback plan,
the owner can separately run this existing bounded installer with:
`--revision "$REV" --apply --confirm-elite-mail-signed-supervisor-owner-go`.
Its apply creates only Mail-specific root-owned units, a 0600 per-agent
AF_UNIX socket and a staged opt-in binding. It does **not** restart the Mail
agent or activate public mail. A separately authorized agent restart and a
fresh authenticated read-only RPC receipt are still required.

No general root shell, arbitrary command execution, cross-project
authorization, certificate export, external mail delivery or production LIVE
claim follows from this installation.

## Separate public activation prerequisites

Keep the public Mail Engine gate blocked until all are independently verified:
the source exact-head CI/review and signed installer, original Postfix retry
window and legacy mailbox/quarantine/backup reconciliation, native scanner
SMTP DATA/outage behavior, correct public CA trust and unique SNI/no-SNI
certificate binding, preserved rollback, explicit owner-signed activation,
and real external inbound/outbound mailbox and SPF/DKIM/DMARC receipts.

The source-only TLS registry gate under
`kmj/elite-mail-public-tls-registry-transaction.py` in the Mail repository
is not a root executor or proof of public delivery.
