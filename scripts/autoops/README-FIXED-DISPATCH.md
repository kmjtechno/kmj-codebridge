# KMJ AutoOps fixed maintenance request — owner enrollment

Only one host-pinned operation: request the existing v1 maintenance playbook.
This does not implement arbitrary administrator commands or production releases.
The already installed AutoOps v1 timer remains independent.

The exact source paths are autoops_fixed_dispatch.py, autoops_fixed_client.py,
owner_enroll_fixed_dispatch.py, kmj-autoops-request.socket, and
kmj-autoops-request-template.service (source spelling; installed as kmj-autoops-request@.service). SHA256 pins in the enrollment script are
reviewed immutable file identity requirements. The owner must place verified
source files in a trusted root-owned private directory on KMJ-elite. Run
owner_enroll_fixed_dispatch.py without arguments for a non-mutating preflight.
Only after independent review and consent, run it with
--apply --confirm-owner-fixed-job-enrollment. It refuses differing installed
AutoOps v1 or existing request units and never overwrites existing files.

CodeBridge autoops_fixed_maintenance_request requires explicit confirmation,
an authenticated execute grant and the exact Elite device/project. The agent
runs an unprivileged fixed client with no caller-selected arguments. The local
root socket enforces pinned root files, exact kmjdev peer identity and timer
kill switch, single-flight, a one-minute rate limit and verified unit readback.
It returns categorical receipts, not root privileges, a shell or release
authority. Successful CI and source merge do not equal physical enrollment;
owner must check real installed socket and invocation evidence.
