# Project-scoped Windows desktop UI

The existing visual QA preset cannot control a native application on the
interactive desktop. This opt-in candidate adds a Windows UI Automation
helper using the existing bounded command runner. It operates only on
the exact approved executable in the interactive Default desktop. The
reviewed Inspect/Capture profiles can recover foreground focus only when
the application window is uniquely verified; Invoke remains foreground-only.
Session 0, locked/secure desktop, other executables and unverified window
identities fail closed.

Studio enrollment can add fixed debug/release inspection variants through
EnableDesktopUI. Inspection counts bounded same-process UIA controls and
invokable controls; no window titles, text fields, screenshots or personal
desktop content are returned. An administrator may separately review and
configure a fixed Invoke profile for a specific non-destructive automation ID
and exact executable SHA256. This is not enabled by Studio enrollment.
Invoke requests require a unique enabled, visible matching control and
recheck the process and foreground identity. A returned invoke request
does not establish its application-side effect.

A separate EnableDesktopCapture opt-in provides owner-private PNG evidence of
an approved application window through PrintWindow. The helper does not
fall back to desktop-wide capture; it rechecks the target and stores a unique
owner-only file under protected device state. Capture is bounded to 3840 by
2160 pixels, 16 MiB, and 20 retained images. It returns an evidence ID,
byte count and SHA-256; the capture profile itself never sends image bytes.
PrintWindow may not render GPU content correctly; a receipt is not proof
of visual parity.

## Authenticated private screenshot transfer (V3 source candidate)

The new `studio_desktop_evidence_image` read-only MCP tool retrieves **only** a
previously captured `kmj-desktop-<uuid>.png` from the enrolled P520 Calibration
Studio agent's private state directory. Supply the generated
`DESKTOP_EVIDENCE_ID` as `evidenceId` and the corresponding
`DESKTOP_EVIDENCE_SHA256` as `expectedSha256`, along with the exact
authorized `device` and `project` scope. The caller cannot choose a file
path, camera stream, URL, screen region or action.

The agent validates the regular file, link count, digest, PNG identity,
dimensions and capped length; the gateway separately verifies the image
envelope and forwards actual image bytes as native MCP `image/png` content.
The text receipt contains only bounded metadata. The deliberately conservative
**1.2 MB raw PNG limit** fits the existing 2 MB authenticated result transport;
larger images fail closed rather than being silently truncated. Screenshots
might contain sensitive UI data, so only capture approved application windows
and share evidence with an authorized project client.

This feature is **source-only** until its exact-head CI, required review,
Elite-signed runtime deployment and real P520 MCP image display acceptance
succeed. Successful code tests or an evidence hash must never be advertised
as a live visual check or physical projector acceptance. The user must also
verify that PrintWindow actually renders the Qt/GPU surface.

Global keyboard/mouse injection, arbitrary coordinate actions, clipboard
access, camera activation and arbitrary desktop capture are not introduced.
Real P520 screenshot, mouse/keyboard, multi-monitor and hardware QA remain
separate gated acceptance tests.
