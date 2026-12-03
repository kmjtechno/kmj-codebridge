#pragma once
#ifdef _WIN32
#include <windows.h>
#include <winsvc.h>
#include <string>
#include <string_view>
#include <utility>
#include "native_signed_pair_verifier.hpp"

namespace kmj::supervisor {
// Permissions for the one-time *dormant* registration handle. WRITE_DAC is
// necessary for protected ACL installation; SERVICE_START is deliberately
// absent and no caller-controlled SCM action can be selected.
inline constexpr DWORD kNativeServiceProvisionAccess =
    SERVICE_CHANGE_CONFIG | SERVICE_QUERY_STATUS |
    SERVICE_QUERY_CONFIG | READ_CONTROL | WRITE_DAC | DELETE;
inline constexpr DWORD kNativeServiceProvisionStartType = SERVICE_DEMAND_START;
// Only a real enrolled interactive owner token in the current process's
// session can initiate provisioning; never a SYSTEM/session-0 service.
constexpr bool valid_native_install_session(
    DWORD token_session, DWORD process_session) noexcept {
  return token_session > 0 && token_session != 0xffffffff &&
         process_session == token_session;
}
static_assert((kNativeServiceProvisionAccess & WRITE_DAC) != 0);
static_assert((kNativeServiceProvisionAccess & SERVICE_START) == 0);
// Intentionally non-constructible by RPC, CLI or ordinary service callers.
// The fixed locked owner-local admission may construct it only after
// pinned Elite pair/grant verification. Never return it to callers.
class NativeSignedPairVerifier;
class NativeUpdateDirectoryLock;
enum class NativeServiceProvisionResult;
enum class NativeImageInstallResult;
class TrustedNativeInstallAuthority final {
  friend class NativeSignedPairVerifier;
  friend class NativeUpdateDirectoryLock;
  // Bind the exact signed installed component and enrolled owner, rather
  // than mint a content-independent capability.
  TrustedNativeInstallAuthority(NativePairComponent image,
                                NativePairComponent control,
                                std::wstring owner_sid)
      : image_(image), control_(control), owner_sid_(std::move(owner_sid)) {}
  const NativePairComponent image_,control_;
  const std::wstring owner_sid_;
  friend NativeImageInstallResult install_native_images_create_only(
      const TrustedNativeInstallAuthority&, HANDLE, HANDLE) noexcept;
  friend NativeServiceProvisionResult provision_native_service(
      const TrustedNativeInstallAuthority&, std::wstring_view) noexcept;
 public:
  TrustedNativeInstallAuthority(const TrustedNativeInstallAuthority&) = delete;
  TrustedNativeInstallAuthority& operator=(const TrustedNativeInstallAuthority&) = delete;
};

// Only fresh immutable files, never overwrite/rename/delete existing files.
// A partial write is a durable recovery fence, not a retry invitation.
enum class NativeImageInstallResult {
  installed_bytes_verified, rejected_before_mutation, recovery_required
};
NativeImageInstallResult install_native_images_create_only(
    const TrustedNativeInstallAuthority& authority,
    HANDLE held_supervisor, HANDLE held_control) noexcept;

enum class NativeServiceProvisionResult {
  registration_verified_not_started,
  admission_unverified,
  already_present,
  access_denied_or_unavailable,
  registration_failed,
  rollback_required
};

// A successful DeleteService call is only a deletion REQUEST. This bounded,
// read-only SCM status never replaces protected journal reconciliation or
// authorizes another installation.
enum class NativeServiceRemovalState {
  absent_read_only,
  still_present,
  deletion_pending,
  unavailable,
};
constexpr NativeServiceRemovalState classify_native_service_lookup(
    bool service_opened, DWORD last_error) noexcept {
  if (service_opened) return NativeServiceRemovalState::still_present;
  if (last_error == ERROR_SERVICE_DOES_NOT_EXIST)
    return NativeServiceRemovalState::absent_read_only;
  if (last_error == ERROR_SERVICE_MARKED_FOR_DELETE)
    return NativeServiceRemovalState::deletion_pending;
  return NativeServiceRemovalState::unavailable;
}
NativeServiceRemovalState observe_native_service_removal() noexcept;

// Returns one fixed OS-known Program Files path, with no caller-controlled
// executable path, service name, command arguments or environment lookup.
std::wstring fixed_native_service_image_path();
// Pure path-validator used to regression-test OS known-folder formatting.
// Production calls it ONLY with SHGetKnownFolderPath(FOLDERID_ProgramFiles).
std::wstring native_image_path_from_known_program_files(
    std::wstring_view os_known_folder);

// Native service image custody: only administrators and SYSTEM may mutate
// the fixed install directory or image; authenticated principals get RX.
// A protected directory DACL is mandatory, and file inheritance may only
// preserve that exact policy. This validator is read-only and pure.
bool valid_native_service_image_acl(
    PSECURITY_DESCRIPTOR descriptor, bool directory) noexcept;

// Read-only installed supervisor/control bytes against an independently
// verified signed manifest. Fixed Program Files location, held handles,
// exact ACL and SHA-256. Not executing process or activation evidence.
bool observe_installed_native_pair_bytes(
    const ParsedNativePairManifest& manifest) noexcept;

// Read-only comparison against actual non-impersonating elevated interactive
// TokenUser. The claimed SID MUST already be independently Elite-admitted.
bool matches_elevated_native_owner_token(std::wstring_view enrolled) noexcept;

// Never start, stop, overwrite or change an existing service. Requires an
// admitted signed-pair authority, the enrolled elevated interactive owner,
// fixed signed image custody, exact DACL and SCM readback. A service creation
// receipt does NOT prove signed activation, runtime health or rollback.
NativeServiceProvisionResult provision_native_service(
    const TrustedNativeInstallAuthority& authority,
    std::wstring_view enrolled_owner_sid) noexcept;
}  // namespace kmj::supervisor
#endif
