# DASAN dual-hotspot diagnostic — owner-gated CodeBridge profile

Status: **SOURCE PREPARED ONLY**. This change does **not** configure SSH, alter the router, start tests, enable an agent profile, increase bandwidth, or prove 500 Mbps. It gives a network administrator a bounded and auditable way to add the two exact commands to an existing CodeBridge P520 enrollment after review.

## Scope and hard constraints

- Device: DASAN H660GM-A OpenWrt, 192.168.1.1 (LAN only). The two _already identified_ WAN devices are `phy1-sta0` (5 GHz Basic phone) and `phy0-sta0` (2.4 GHz iPhone). The USB WAN is deliberately excluded.
- `inventory`: passive `/sys`, `/proc`, and `iw` readings only; no ping, external download, or configuration write.
- `speed`: owner-approved, bounded **router-origin**, interface-bound HTTPS test against one fixed URL on Cloudflare. At most 160 MB response bodies total per invocation, plus normal protocol overhead. This **does not measure forwarded LAN-to-internet speed** or prove that two independent connections can be bonded into one TCP flow.
- No `uci set`, radio restart, driver replacement, routing change, firewall change, `tc`, firmware flashing, relay/VPS, secrets or remote shell selection.
- This is **not a privileged shortcut** to expand the existing `kmj_router_status` restricted key. Preserve that working key exactly.

## Administrator installation gate

A designated administrator, working with the existing Elite-only signing policy, must independently review and verify the exact script bytes before copying `scripts/operations/dasan-dualwan-bounded.sh` to a root-owned `/usr/sbin/kmj-dasan-dualwan-bounded` and `scripts/operations/dasan-dualwan-dispatch.sh` to `/usr/sbin/kmj-dasan-dualwan-dispatch`. Both require `0755` and must not be writable by the CodeBridge agent.

**A separate dedicated read-only key** (never the existing status key, never a password) may be opted in _only after_ host-key and Dropbear authorized-keys option compatibility checks. The dedicated public key gets an exact forced command to `/usr/sbin/kmj-dasan-dualwan-dispatch`, with port forwarding and PTY denied by the installed Dropbear-supported authorized-key options. The dispatch script checks `SSH_ORIGINAL_COMMAND` for only two literal values:

```
kmj-dualwan inventory
kmj-dualwan speed
```

Everything else exits `126`. Never grant a generic `sh`, `ash`, `bash`, root shell, arbitrary executable, `SSH_ORIGINAL_COMMAND` evaluation or user-chosen arguments. Do not overwrite the existing router key or any network/firewall configuration. If the owner cannot safely enroll the separate key, leave the feature **BLOCKED**; do not weaken the existing key restrictions.

The Windows P520 agent administrator adds **only** these two project-local command profiles to the already approved `kmj-codebridge` project config (using verified `ssh.exe`/IdentityFile/known_hosts paths and existing project privilege boundaries). This is an _illustrative additive shape_, not an executable full config; replace only the administrator-controlled placeholders with locally verified literal paths:

```json
{
  "commands": {
    "kmj_dualwan_inventory": {
      "category": "inspect",
      "description": "Read fixed two-hotspot radio, CPU and interrupt status; no external traffic.",
      "command": "C:\\Windows\\System32\\OpenSSH\\ssh.exe",
      "variants": {
        "snapshot": {
          "args": [
            "-T",
            "-o",
            "BatchMode=yes",
            "-o",
            "StrictHostKeyChecking=yes",
            "-o",
            "IdentitiesOnly=yes",
            "-i",
            "<ADMIN_PINNED_READONLY_KEY_PATH>",
            "root@192.168.1.1",
            "kmj-dualwan inventory"
          ],
          "timeoutMs": 30000
        }
      }
    },
    "kmj_dualwan_speed": {
      "category": "network",
      "description": "Owner-approved fixed 160 MB two-hotspot router-origin speed test; no configuration writes.",
      "command": "C:\\Windows\\System32\\OpenSSH\\ssh.exe",
      "variants": {
        "bounded": {
          "args": [
            "-T",
            "-o",
            "BatchMode=yes",
            "-o",
            "StrictHostKeyChecking=yes",
            "-o",
            "IdentitiesOnly=yes",
            "-i",
            "<ADMIN_PINNED_READONLY_KEY_PATH>",
            "root@192.168.1.1",
            "kmj-dualwan speed"
          ],
          "timeoutMs": 180000
        }
      }
    }
  }
}
```

The agent must reload its **owner-approved** profile through its normal deployment mechanism, without removing existing commands or changing project grants. Verify `list_project_commands` exposes the two exact new profiles before any `run_project_command`. A `network`-category active transfer should only be enabled when the owner confirms mobile-data consumption is acceptable.

## Validation / acceptance

1. In source: `sh -n` both scripts, run `node --test tests/dasan-dualwan-bounded.test.js` (negative-command and scope tests). A green offline test is not router verification.
2. On the router, after trusted installation: a dedicated-key attempt with any other original command must fail `126`. Existing `kmj_router_status` must still succeed through its own separate restricted key.
3. `inventory` must print `KMJ_DASAN_BOUNDED_PROBE=v1` and `INVENTORY=COMPLETE`, with both WANs present.
4. `speed` must report 2 complete individual groups and one concurrent group with correct HTTP 200, 20 MB per request and nonzero local interface binding. Any mismatch prints `INCOMPLETE` and fails closed.
5. The observed HTTP throughput is _router-origin only_. Compare with a matched direct-phone test and with wired PC forwarding before claiming that the Wi-Fi transport or router is capped, or that 500 Mbps is achieved.

Rollback of this **optional enrollment** consists of removing only the newly dedicated authorized-key entry and two new command profiles through the owner-approved process; retain all existing keys, mobile WANs and routing. Do not attempt local installation from a chat client lacking this privilege.
