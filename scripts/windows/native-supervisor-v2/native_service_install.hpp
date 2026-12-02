#pragma once
#ifdef _WIN32
#include <string>
#include <string_view>

namespace kmj::supervisor {
// Intentionally non-constructible by RPC, CLI or ordinary service callers.
// The future in-process, pinned Elite Ed25519 signed-pair verifier alone may
// create an admission after matching exact installed immutable file bytes.
// There is no signer, key-selection API or production installation entrypoint
// in this source change.
class NativeSignedPairVerifier;
class TrustedNativeInstallAuthority final {
  friend class NativeSignedPairVerifier;
  TrustedNativeInstallAuthority() = default;
 public:
  TrustedNativeInstallAuthority(const TrustedNativeInstallAuthority&) = delete;
  TrustedNativeInstallAuthority& operator=(const TrustedNativeInstallAuthority&) = delete;
};

enum class NativeServiceProvisionResult {
  registration_verified_not_started,
  admission_unverified,
  already_present,
  access_denied_or_unavailable,
  registration_failed,
  rollback_required
};

// Returns one fixed OS-known Program Files path, with no caller-controlled
// executable path, service name, command arguments or environment lookup.
std::wstring fixed_native_service_image_path();

// Never start, stop, overwrite or change an existing service. Requires an
// admitted signed-pair authority, the enrolled elevated interactive owner,
// fixed signed image custody, exact DACL and SCM readback. A service creation
// receipt does NOT prove signed activation, runtime health or rollback.
NativeServiceProvisionResult provision_native_service(
    const TrustedNativeInstallAuthority& authority,
    std::wstring_view enrolled_owner_sid) noexcept;
}  // namespace kmj::supervisor
#endif
