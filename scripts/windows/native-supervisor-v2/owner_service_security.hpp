#pragma once
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <winsvc.h>
#include <string_view>

namespace kmj::supervisor {
// This is a descriptor builder and exact readback verifier, not a service
// installer. Owner SID comes from independently admitted local TokenUser.
// No caller-supplied RPC identity or arbitrary service name.
inline constexpr DWORD kOwnerServiceAccess =
    SERVICE_QUERY_STATUS | SERVICE_USER_DEFINED_CONTROL | READ_CONTROL;
inline constexpr DWORD kAdminServiceAccess =
    SERVICE_QUERY_STATUS | SERVICE_QUERY_CONFIG | READ_CONTROL;
static_assert((kOwnerServiceAccess &
    (SERVICE_CHANGE_CONFIG | SERVICE_START | SERVICE_STOP | WRITE_DAC |
     WRITE_OWNER | DELETE)) == 0);

class OwnerServiceSecurity final {
 public:
  explicit OwnerServiceSecurity(std::wstring_view owner_sid);
  ~OwnerServiceSecurity();
  OwnerServiceSecurity(const OwnerServiceSecurity&) = delete;
  OwnerServiceSecurity& operator=(const OwnerServiceSecurity&) = delete;
  PSECURITY_DESCRIPTOR descriptor() const noexcept { return descriptor_; }
 private:
  PSECURITY_DESCRIPTOR descriptor_ = nullptr;
};

// Accept only exact three-ACE protected DACL, no inherited or extra ACE,
// no generic rights. Readback does not establish executable provenance,
// service account, signed installation or actual production activation.
bool verify_owner_service_dacl(PSECURITY_DESCRIPTOR descriptor,
                               std::wstring_view owner_sid) noexcept;
// Fixed-name read-only SCM observation; no create/start/stop/config mutation.
// Expected values must come from admitted protected installation policy, not RPC.
// Does not attest that the binary is signed, the process is healthy, or that
// updates are operational. Access denial and missing service fail closed.
// Newly provisioned services remain demand-start until independently
// authenticated activation and rollback have passed. Never treat a dormant
// SCM registration as an auto-start production deployment.
enum class NativeServiceStartExpectation {
  activated_autostart,
  provisioned_dormant,
};
enum class ServiceReadback {
  verified, unavailable, access_denied, config_mismatch, acl_mismatch,
  state_mismatch
};
// Only a stopped, non-running fixed service is a dormant maintenance
// candidate. A correct demand-start config is NOT proof of STOPPED state.
// This pure predicate does not provide race-free custody or deletion consent.
bool valid_dormant_service_status(
    const SERVICE_STATUS_PROCESS& status) noexcept;
bool valid_supervisor_service_config(const QUERY_SERVICE_CONFIGW& config,
                                     std::wstring_view expected_image,
                                     std::wstring_view expected_account,
                                     NativeServiceStartExpectation mode =
                                         NativeServiceStartExpectation::activated_autostart) noexcept;
ServiceReadback readback_supervisor_service(
    std::wstring_view owner_sid, std::wstring_view expected_image,
    std::wstring_view expected_account,
    NativeServiceStartExpectation mode =
        NativeServiceStartExpectation::activated_autostart) noexcept;
}  // namespace kmj::supervisor
#endif
