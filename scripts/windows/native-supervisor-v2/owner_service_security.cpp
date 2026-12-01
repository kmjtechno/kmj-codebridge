#include "owner_service_security.hpp"
#include <sddl.h>
#include <stdexcept>
#include <string>

namespace kmj::supervisor {
namespace {
class LocalAllocation final {
 public:
  explicit LocalAllocation(HLOCAL value) : value_(value) {}
  ~LocalAllocation() { if (value_) LocalFree(value_); }
  LocalAllocation(const LocalAllocation&) = delete;
  LocalAllocation& operator=(const LocalAllocation&) = delete;
 private:
  HLOCAL value_;
};

std::wstring canonical_owner(std::wstring_view input) {
  if (input.empty() || input.size() > 184 ||
      input.find(L'\0') != std::wstring_view::npos)
    throw std::invalid_argument("SERVICE_OWNER_SID_INVALID");
  const std::wstring value(input);
  PSID sid = nullptr;
  if (!ConvertStringSidToSidW(value.c_str(), &sid))
    throw std::invalid_argument("SERVICE_OWNER_SID_INVALID");
  LocalAllocation free_sid(sid);
  if (!IsValidSid(sid) || *GetSidSubAuthorityCount(sid) != 5)
    throw std::invalid_argument("SERVICE_OWNER_SID_INVALID");
  LPWSTR canonical = nullptr;
  if (!ConvertSidToStringSidW(sid, &canonical))
    throw std::invalid_argument("SERVICE_OWNER_SID_INVALID");
  LocalAllocation free_string(canonical);
  if (value != canonical ||
      !(value.starts_with(L"S-1-5-21-") ||
        value.starts_with(L"S-1-12-1-")))
    throw std::invalid_argument("SERVICE_OWNER_SID_INVALID");
  return value;
}

bool ace_matches(void* raw, const wchar_t* expected_sid, DWORD mask) {
  const auto* header = static_cast<ACE_HEADER*>(raw);
  if (header->AceType != ACCESS_ALLOWED_ACE_TYPE || header->AceFlags != 0 ||
      header->AceSize < sizeof(ACCESS_ALLOWED_ACE))
    return false;
  const auto* ace = static_cast<ACCESS_ALLOWED_ACE*>(raw);
  if (ace->Mask != mask) return false;
  PSID sid = nullptr;
  if (!ConvertStringSidToSidW(expected_sid, &sid)) return false;
  LocalAllocation free_sid(sid);
  // Compare against the known SID length before invoking EqualSid.
  if (header->AceSize != FIELD_OFFSET(ACCESS_ALLOWED_ACE, SidStart) +
                         GetLengthSid(sid))
    return false;
  return EqualSid(sid, const_cast<DWORD*>(&ace->SidStart)) != FALSE;
}
}  // namespace

OwnerServiceSecurity::OwnerServiceSecurity(std::wstring_view owner_sid) {
  const auto owner = canonical_owner(owner_sid);
  // SYSTEM manages service lifecycle. Administrators have ordinary query
  // access; only the enrolled owner SID receives custom control 128.
  // Local administrators still retain OS-level ownership privileges.
  static_assert(kOwnerServiceAccess == 0x00020104);
  static_assert(kAdminServiceAccess == 0x00020005);
  static_assert(SERVICE_ALL_ACCESS == 0x000f01ff);
  const std::wstring sddl =
      L"D:P(A;;0x000f01ff;;;SY)(A;;0x00020005;;;BA)"
      L"(A;;0x00020104;;;" + owner + L")";
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(
          sddl.c_str(), SDDL_REVISION_1, &descriptor_, nullptr))
    throw std::runtime_error("SERVICE_OWNER_DACL_BUILD_FAILED");
  if (!verify_owner_service_dacl(descriptor_, owner)) {
    LocalFree(descriptor_);
    descriptor_ = nullptr;
    throw std::runtime_error("SERVICE_OWNER_DACL_VERIFY_FAILED");
  }
}

OwnerServiceSecurity::~OwnerServiceSecurity() {
  if (descriptor_) LocalFree(descriptor_);
}

bool verify_owner_service_dacl(PSECURITY_DESCRIPTOR descriptor,
                               std::wstring_view owner_sid) noexcept {
  try {
    const auto owner = canonical_owner(owner_sid);
    if (!descriptor || !IsValidSecurityDescriptor(descriptor)) return false;
    SECURITY_DESCRIPTOR_CONTROL control{};
    DWORD revision = 0;
    if (!GetSecurityDescriptorControl(descriptor, &control, &revision) ||
        !(control & SE_DACL_PROTECTED))
      return false;
    PACL acl = nullptr;
    BOOL present = FALSE, defaulted = TRUE;
    if (!GetSecurityDescriptorDacl(descriptor, &present, &acl, &defaulted) ||
        !present || defaulted || !acl || !IsValidAcl(acl) ||
        acl->AceCount != 3)
      return false;
    const wchar_t* sids[] = {L"S-1-5-18", L"S-1-5-32-544", owner.c_str()};
    const DWORD masks[] = {SERVICE_ALL_ACCESS, kAdminServiceAccess,
                           kOwnerServiceAccess};
    for (DWORD i = 0; i < 3; ++i) {
      void* raw = nullptr;
      if (!GetAce(acl, i, &raw) || !ace_matches(raw, sids[i], masks[i]))
        return false;
    }
    return true;
  } catch (...) {
    return false;
  }
}
}  // namespace kmj::supervisor
