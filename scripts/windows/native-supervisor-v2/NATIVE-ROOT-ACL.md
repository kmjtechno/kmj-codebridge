# Windows V2 update root — native read-only ACL evidence

This Windows 10 native component inspects only the OS KnownFolder-derived
`Program Files\KMJ-CodeBridge-SignedUpdate` root. It rejects nonlocal /
non-NTFS paths, reparse-point roots, noncanonical handle path observations,
unprotected directory DACLs, unexpected owners, extra/denied/inherited ACEs,
and permission masks other than exactly two Administrators/SYSTEM FullControl
inheritable allow ACEs. It performs **no installation or mutation**.

Outputs:

- `existing_protected_acl_only`: narrow owner/DACL snapshot, NOT verified
  journal bytes, durable power-loss persistence, lock ownership, signed
  process, Windows update health or authority to install.
- `absent_read_only`: root not found; does not create it.
- `unavailable_or_untrusted`: any other error, access denial or unsafe ACL.

Required future gates: securely opened journal and lock file instance IDs,
append-only canonical state/sequence validation, durable readback, verified
signed native pair, owner TokenUser, drain, rollback and live P520 acceptance.

CTest only constructs synthetic in-memory Windows security descriptors; it
never creates files, touches Windows services or changes host ACLs.
