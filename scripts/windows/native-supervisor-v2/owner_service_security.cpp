#include "owner_service_security.hpp"
#include "owner_control.hpp"
#include <sddl.h>
#include <stdexcept>
#include <string>
#include <vector>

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
namespace {
class ScmHandle final {
 public:
  explicit ScmHandle(SC_HANDLE value) : value_(value) {}
  ~ScmHandle() { if (value_) CloseServiceHandle(value_); }
  ScmHandle(const ScmHandle&) = delete;
  ScmHandle& operator=(const ScmHandle&) = delete;
  SC_HANDLE get() const { return value_; }
 private:
  SC_HANDLE value_;
};

bool absolute_local_executable(std::wstring_view path) {
  if (path.size() < 8 || path.size() > 1024 ||
      !((path[0] >= L'A' && path[0] <= L'Z') ||
        (path[0] >= L'a' && path[0] <= L'z')) ||
      path[1] != L':' || path[2] != L'\\' ||
      !path.ends_with(L"\\kmj-supervisor-v2.exe"))
    return false;
  for (size_t i = 3; i < path.size(); ++i) {
    const auto ch = path[i];
    if (ch < 32 || ch == L'"' || ch == L':' || ch == L'/' ||
        ch == L'<' || ch == L'>' || ch == L'|' || ch == L'?' || ch == L'*')
      return false;
  }
  size_t start = 3;
  while (start < path.size()) {
    const auto end = path.find(L'\\', start);
    const auto part = path.substr(start, end == std::wstring_view::npos
                                            ? path.size() - start : end - start);
    if (part.empty() || part.back() == L'.' || part.back() == L' ')
      return false;
    if (end == std::wstring_view::npos) break;
    start = end + 1;
  }
  return true;
}
ServiceReadback access_error() {
  return GetLastError() == ERROR_ACCESS_DENIED
             ? ServiceReadback::access_denied : ServiceReadback::unavailable;
}
}  // namespace

bool valid_supervisor_service_config(const QUERY_SERVICE_CONFIGW& config,
                                     std::wstring_view expected_image,
                                     std::wstring_view expected_account,
                                     NativeServiceStartExpectation mode) noexcept {
  try {
    // An unknown enum must never silently become activated_autostart.
    if (mode != NativeServiceStartExpectation::activated_autostart &&
        mode != NativeServiceStartExpectation::provisioned_dormant)
      return false;
    if (!absolute_local_executable(expected_image) ||
        expected_account.empty() || expected_account.size() > 256 ||
        expected_account.find(L'\0') != std::wstring_view::npos ||
        !config.lpBinaryPathName || !config.lpServiceStartName)
      return false;
    // Exact quoted executable and NO arguments. The caller supplies an
    // independently verified image and account; no SCM-discovered trust.
    const std::wstring command = L"\"" + std::wstring(expected_image) + L"\"";
    const DWORD required_start =
        mode == NativeServiceStartExpectation::provisioned_dormant
            ? SERVICE_DEMAND_START
            : SERVICE_AUTO_START;
    return config.dwServiceType == SERVICE_WIN32_OWN_PROCESS &&
        config.dwStartType == required_start &&
        config.dwErrorControl == SERVICE_ERROR_NORMAL &&
        command == config.lpBinaryPathName &&
        expected_account == config.lpServiceStartName;
  } catch (...) {
    return false;
  }
}

bool valid_dormant_service_status(
    const SERVICE_STATUS_PROCESS& status) noexcept {
  return status.dwServiceType == SERVICE_WIN32_OWN_PROCESS &&
         status.dwCurrentState == SERVICE_STOPPED &&
         status.dwProcessId == 0 &&
         status.dwWin32ExitCode == NO_ERROR &&
         status.dwServiceSpecificExitCode == 0;
}

ServiceReadback readback_supervisor_service(
    std::wstring_view owner_sid, std::wstring_view expected_image,
    std::wstring_view expected_account,
    NativeServiceStartExpectation mode) noexcept {
  try {
    const auto owner = canonical_owner(owner_sid);
    ScmHandle manager(OpenSCManagerW(nullptr, nullptr, SC_MANAGER_CONNECT));
    if (!manager.get()) return access_error();
    ScmHandle service(OpenServiceW(manager.get(), kServiceName,
                                  SERVICE_QUERY_CONFIG | SERVICE_QUERY_STATUS |
                                  READ_CONTROL));
    if (!service.get()) return access_error();
    const auto is_dormant = [&]() {
      SERVICE_STATUS_PROCESS state{};
      DWORD used = 0;
      return QueryServiceStatusEx(service.get(), SC_STATUS_PROCESS_INFO,
          reinterpret_cast<LPBYTE>(&state), sizeof(state), &used) &&
          used == sizeof(state) && valid_dormant_service_status(state);
    };
    // Never authorize a cleanup using demand-start configuration alone.
    // This is read-only, twice-sampled state: a separate protected SCM
    // transaction must still hold an exclusive signed maintenance fence.
    if (mode == NativeServiceStartExpectation::provisioned_dormant &&
        !is_dormant())
      return ServiceReadback::state_mismatch;
    DWORD needed = 0;
    if (QueryServiceConfigW(service.get(), nullptr, 0, &needed) ||
        GetLastError() != ERROR_INSUFFICIENT_BUFFER ||
        needed < sizeof(QUERY_SERVICE_CONFIGW) || needed > 65536)
      return ServiceReadback::unavailable;
    std::vector<BYTE> bytes(needed);
    if (!QueryServiceConfigW(service.get(),
          reinterpret_cast<QUERY_SERVICE_CONFIGW*>(bytes.data()),
          static_cast<DWORD>(bytes.size()), &needed))
      return access_error();
    if (!valid_supervisor_service_config(
          *reinterpret_cast<QUERY_SERVICE_CONFIGW*>(bytes.data()),
          expected_image, expected_account, mode))
      return ServiceReadback::config_mismatch;
    needed = 0;
    if (QueryServiceObjectSecurity(service.get(), DACL_SECURITY_INFORMATION,
                                  nullptr, 0, &needed) ||
        GetLastError() != ERROR_INSUFFICIENT_BUFFER ||
        needed < SECURITY_DESCRIPTOR_MIN_LENGTH || needed > 65536)
      return ServiceReadback::unavailable;
    std::vector<BYTE> descriptor(needed);
    if (!QueryServiceObjectSecurity(service.get(), DACL_SECURITY_INFORMATION,
          descriptor.data(), static_cast<DWORD>(descriptor.size()), &needed))
      return access_error();
    if (!verify_owner_service_dacl(descriptor.data(), owner))
      return ServiceReadback::acl_mismatch;
    if (mode == NativeServiceStartExpectation::provisioned_dormant &&
        !is_dormant())
      return ServiceReadback::state_mismatch;
    return ServiceReadback::verified;
  } catch (...) {
    return ServiceReadback::unavailable;
  }
}
}  // namespace kmj::supervisor
