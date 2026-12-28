# Stable release reconciliation

Elite V3 owns the sequence, archive, signed manifest and publication. For routine V3 releases use the existing controller after independent review and exact-commit CI. A second signing job or a manifest pull request is unnecessary.

If a GitHub mirror is required, copy the V3 manifest and signature byte for byte from the immutable directory. The existing create-only workflow checks protected source ancestry and owner signature. Its archive-output verifier also requires the current signed origin, immutable metadata, archive bytes and a stable feed reread before returning publication outputs. An unavailable origin blocks publication. The verifier checks historical Git compression through sequence 174. Later entries use the same raw Git tar and gzip level 9 as V3. Any compressor difference that changes the signed digest still blocks publication.

## Sequence 174 evidence

Both owner-signed records reference d698f7b5e408e732e79fd02fc445c3a5fd00ddfe. The GitHub asset is 4,260,177 bytes. The Elite asset is 4,239,609 bytes. Each matches its own signed digest. Both decompress to the same 16,926,720-byte tar with SHA-256 f11f22e398aaa697fcf5db4f019f487df5428bd30c46d597b37b58946834f6d5. Recompressing the tar with the V3 settings reproduced the Elite asset byte for byte.

The conflicting signed metadata remains an incident even when the content agrees. Preserve both historical records. Reject any attempt to replace either artifact or lower the sequence floor. Record the currently installed agent and gateway, verify the previous known-good recovery bundle and rehearse rollback in isolation. The enrolled owner controller must reconcile its ledger and admit the next unique source revision under the next permitted sequence. Stop if a transaction is pending or the ledger is ambiguous.

Before closing the incident, independently check the new signed release, immutable origin, running process and rollback evidence. Require two successful deployment smoke results. This change does not modify the historical release or relax smoke checks.
