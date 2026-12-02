# Native ACL ACE SID bounds

Both the fixed Windows updater root ACL preflight and journal file ACL
preflight now call a single _pure, inline, bounded_ ordinary allow-ACE
SID validator. It checks the ACE header and complete variable-length
SID fields (revision, subauthority count, byte length and exact ACE
boundary) **before** `IsValidSid`, `GetLengthSid` or `EqualSid`.

This prevents accepting malformed ACEs whose SID subauthority count
would reach outside the ACE's own `AceSize`, even when a broader ACL
buffer is available. Both existing Windows CTests add disposable
in-memory truncated-SID and oversized-count negative cases. No root
or journal ACL is modified during tests or production observation.

Only read-only security descriptor validation is affected; it cannot
authorize a signed release, owner admission, file flush durability,
native SCM installation, runtime update or P520 activation.
