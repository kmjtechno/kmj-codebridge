# ELITE V3 exact request cooldown qualification

A source merge does not install the controller. The default owner check is read-only.

After a verified live predecessor, a different explicit current-main SHA
may enter normal signing checks after 300 seconds. Autonomous ticks and
same-source requests retain the existing 1800 seconds. No caller selects
a duration. The controller still checks current main, CI, review, policy,
transaction state, locks, signed artifacts and gateway health. Eligibility
does not guarantee a completed release within five minutes.

Before host rollout, independently review the reconstructed successor digest,
coordinate the Supervisor exact-controller pin and the recovery helper pin,
and require a fenced owner migration with a tested rollback. Installing only
the controller would break the current enrolled callers. Do not modify the
live controller, release timestamps, timer or lock by hand.

## Owner rollout

Ship both caller pins in a signed release before upgrading. Wait for the
root CodeBridge Supervisor to bind to the signed current release and go
idle. Run `owner_upgrade_elite_v3_cooldown.py` only from that immutable
release with the live SHA as its sole argument. Check the reported old
digest and active timer. Only the reviewed owner operation adds
`--apply --confirm-owner-v3-exact-cooldown`. A failed check is a stop,
never a reason to edit state or restart a busy Supervisor.

The existing V3 file transaction takes the existing lock, pauses the timer,
backs up the original controller, verifies replacement and rolls back on
verification failure while ownership is proven. It leaves uncertain states
for owner review. No release is initiated. Verify the resulting digest,
timer and gateway after apply. The boundary tests use synthetic time,
never a second production release.
