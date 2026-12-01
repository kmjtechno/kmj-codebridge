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
}  // namespace kmj::supervisor
#endif
