# Vendored public-domain TweetNaCl (reviewed source copy)

Upstream: https://github.com/ept/curve25519
Upstream `tweetnacl.c` Git blob: `4010ae664918d1d35594645181c26d4ffbcd11d7`.
Upstream `tweetnacl.h` Git blob: `9277fbf8ffa70631daa5c9873814e28459e1f490`.

TweetNaCl original authors placed the C implementation in the public domain;
see https://tweetnacl.cr.yp.to/. These two files are copied verbatim from
the upstream Git blobs. No network download or runtime DLL dependency is used
on P520. Native code calls only `crypto_sign_open`; the required
`randombytes` implementation uses Windows BCryptGenRandom with a
fail-closed CSPRNG error rather than a weak stub.

Important: this primitive does not itself establish the production owner
public-key pin, signed native manifest admission, monotonic journal,
immutable installation custody, SCM authority, rollback or production status.
The wrapper adds strict S < L and canonical encoding checks and RFC 8032
positive/negative tests to avoid signature malleability.
