#pragma once
#ifdef _WIN32
#include <array>
#include <cstdint>
#include <span>
#include <string>
#include <string_view>

namespace kmj::supervisor {
struct NativePairComponent {
  std::array<std::uint8_t, 32> sha256{};
  std::uint64_t bytes = 0;
};
struct ParsedNativePairManifest {
  std::uint64_t sequence = 0;
  std::string revision;
  NativePairComponent runtime_archive;
  NativePairComponent supervisor_exe;
  NativePairComponent owner_control_exe;
};

// Parse exactly the canonical JSON.stringify manifest emitted by the
// existing Elite publisher. Parse success does NOT prove a signature.
bool parse_canonical_native_pair(
    std::span<const std::uint8_t> raw,
    ParsedNativePairManifest& output) noexcept;

// Domain-separated, exact-release owner enrollment grant. This is neither
// a native pair manifest nor a reusable owner/SCM installation capability.
struct NativeOwnerEnrollmentGrant {
  std::string device, project, owner_sid, enrollment_id, revision;
  std::uint64_t sequence=0, issued_at=0, expires_at=0;
};
bool parse_canonical_native_owner_enrollment(
    std::span<const std::uint8_t> raw,
    NativeOwnerEnrollmentGrant& output) noexcept;
bool native_owner_enrollment_matches(
    const NativeOwnerEnrollmentGrant& grant,
    std::string_view device,std::string_view project,
    std::uint64_t sequence,std::string_view revision,
    std::uint64_t now) noexcept;
// Pinned Elite Ed25519 public key only. No signing or privilege mutation.
bool verify_native_owner_enrollment(
    std::span<const std::uint8_t> raw,
    std::span<const std::uint8_t,64> signature,
    std::span<const std::uint8_t,32> public_key,
    NativeOwnerEnrollmentGrant& output) noexcept;

// Fresh, single-purpose activation grant, not the expired original owner
// enrollment. The MSI, signed pair and protected READY journal hashes are
// distinct and must be compared under the held machine transaction fence.
struct NativeFirstActivationGrant {
  std::string device, project, owner_sid, revision;
  std::array<std::uint8_t,32> journal_sha256{}, native_pair_sha256{},
                              msi_sha256{};
  std::uint64_t sequence=0, msi_bytes=0, issued_at=0, expires_at=0;
};
bool parse_canonical_native_first_activation_grant(
    std::span<const std::uint8_t> raw,
    NativeFirstActivationGrant& output) noexcept;
bool verify_native_first_activation_grant(
    std::span<const std::uint8_t> raw,
    std::span<const std::uint8_t,64> signature,
    std::span<const std::uint8_t,32> public_key,
    std::uint64_t now,
    NativeFirstActivationGrant& output) noexcept;

// Separate, expiring, single-purpose P520 dormant SCM maintenance grant.
// Parsed/signature-verified bytes are NEVER a directly executable capability.
// The caller must separately attest single-use consumption, original signed
// service/journal/backup custody, stopped state, elevated owner, exclusive
// protected fence, signed replacement, fixed installer and durable rollback.
struct NativeMaintenanceGrant {
  std::string device, project, owner_sid, enrollment_id, revision, grant_id;
  std::array<std::uint8_t,32> original_journal_sha256{},
      stopped_service_preimage_sha256{}, predecessor_backup_sha256{},
      replacement_pair_sha256{}, installer_sha256{};
  std::uint64_t sequence=0, issued_at=0, expires_at=0;
};
bool parse_canonical_native_maintenance_grant(
    std::span<const std::uint8_t> raw,
    NativeMaintenanceGrant& output) noexcept;
// Compare every signed field against INDEPENDENTLY admitted protected state.
// Never build expected from the untrusted grant payload itself. This pure
// check is not proof of single-use intent or SCM mutation authority.
bool native_maintenance_grant_matches_expected(
    const NativeMaintenanceGrant& parsed,
    const NativeMaintenanceGrant& expected) noexcept;
bool verify_native_maintenance_grant(
    std::span<const std::uint8_t> raw,
    std::span<const std::uint8_t,64> signature,
    std::span<const std::uint8_t,32> public_key,
    std::uint64_t now,
    const NativeMaintenanceGrant& expected,
    NativeMaintenanceGrant& output) noexcept;

// The Elite source-runtime publisher emits this exact pretty-printed JSON
// envelope. Bind its release fields to the independently parsed native pair.
// Parsing alone is NOT authorization.
bool native_runtime_manifest_matches_pair(
    std::span<const std::uint8_t> raw,
    const ParsedNativePairManifest& pair) noexcept;
bool verify_native_runtime_manifest(
    std::span<const std::uint8_t> raw,
    std::span<const std::uint8_t,64> signature,
    std::span<const std::uint8_t,32> public_key,
    const ParsedNativePairManifest& pair) noexcept;

class NativeSignedPairVerifier final {
 public:
  // Fixed, review-pinned SPKI fingerprint from the existing JavaScript
  // native-pair verifier. Caller-supplied public keys cannot substitute.
  // A valid signature only proves a native-pair manifest: WITHOUT protected
  // monotonic journal, installed bytes, owner TokenUser and a locked native
  // transaction this method must NEVER mint TrustedNativeInstallAuthority.
  static bool verify(
      std::span<const std::uint8_t> raw,
      std::span<const std::uint8_t, 64> detached_signature,
      std::span<const std::uint8_t, 32> public_key,
      ParsedNativePairManifest& output) noexcept;
};
}  // namespace kmj::supervisor
#endif
