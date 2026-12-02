#include "native_service_install.hpp"
#include "owner_control.hpp"
#include "owner_service_security.hpp"
#include <windows.h>
#include <winsvc.h>
#include <shlobj.h>
#include <sddl.h>
#include <string>
#include <vector>

namespace kmj::supervisor {
namespace {
constexpr wchar_t kServiceAccount[] =
    L"NT SERVICE\\KMJ-CodeBridge-SupervisorV2";
constexpr wchar_t kRelativeImage[] = L"\\KMJ\\kmj-supervisor-v2.exe";

class ServiceHandle final {
 public:
  explicit ServiceHandle(SC_HANDLE value) : value_(value) {}
  ~ServiceHandle() { if (value_) CloseServiceHandle(value_); }
  ServiceHandle(const ServiceHandle&) = delete;
  ServiceHandle& operator=(const ServiceHandle&) = delete;
  SC_HANDLE get() const noexcept { return value_; }
 private:
  SC_HANDLE value_ = nullptr;
};
class Handle final {
 public:
  explicit Handle(HANDLE value) : value_(value) {}
  ~Handle() {
    if (value_ && value_ != INVALID_HANDLE_VALUE) CloseHandle(value_);
  }
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
  HANDLE get() const noexcept { return value_; }
 private:
  HANDLE value_ = INVALID_HANDLE_VALUE;
};
class LocalSid final {
 public:
  explicit LocalSid(PSID value) : value_(value) {}
  ~LocalSid() { if (value_) LocalFree(value_); }
  LocalSid(const LocalSid&) = delete;
  LocalSid& operator=(const LocalSid&) = delete;
  PSID get() const noexcept { return value_; }
 private:
  PSID value_ = nullptr;
};
bool equal_casefold(std::wstring_view left,
                    std::wstring_view right) noexcept {
  return left.size() == right.size() &&
      CompareStringOrdinal(left.data(), static_cast<int>(left.size()),
                           right.data(), static_cast<int>(right.size()),
                           TRUE) == CSTR_EQUAL;
}

bool elevated_enrolled_token(std::wstring_view enrolled) noexcept {
  try {
    if (enrolled.empty() || enrolled.size() > 184 ||
        enrolled.find(L'\0') != std::wstring_view::npos)
      return false;
    const std::wstring canonical(enrolled);
    PSID raw_sid = nullptr;
    if (!ConvertStringSidToSidW(canonical.c_str(), &raw_sid)) return false;
    LocalSid claimed(raw_sid);
    Handle token;
    // A separate owner-elevated installation invocation is required.
    HANDLE raw = nullptr;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw))
      return false;
    Handle owned(raw);
    TOKEN_ELEVATION elevation{};
    DWORD length = 0;
    if (!GetTokenInformation(owned.get(), TokenElevation, &elevation,
                             sizeof(elevation), &length) ||
        elevation.TokenIsElevated == 0)
      return false;
    length = 0;
    GetTokenInformation(owned.get(), TokenUser, nullptr, 0, &length);
    if (length < sizeof(TOKEN_USER) || length > 65536) return false;
    std::vector<BYTE> data(length);
    if (!GetTokenInformation(owned.get(), TokenUser, data.data(), length,
                             &length))
      return false;
    return EqualSid(claimed.get(),
           reinterpret_cast<TOKEN_USER*>(data.data())->User.Sid) != FALSE;
  } catch (...) {
    return false;
  }
}

// Keep the exact installed binary locked against concurrent write/delete
// during SCM registration. This does NOT replace the Elite-signed pair
// admission performed before TrustedNativeInstallAuthority can exist.
bool protected_local_image(HANDLE file, std::wstring_view expected) noexcept {
  BY_HANDLE_FILE_INFORMATION attributes{};
  if (!GetFileInformationByHandle(file, &attributes) ||
      (attributes.dwFileAttributes &
       (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) != 0 ||
      attributes.nNumberOfLinks != 1)
    return false;
  std::vector<wchar_t> buffer(32768);
  const DWORD length = GetFinalPathNameByHandleW(
      file, buffer.data(), static_cast<DWORD>(buffer.size()),
      FILE_NAME_NORMALIZED);
  if (length == 0 || length >= buffer.size()) return false;
  std::wstring_view actual(buffer.data(), length);
  if (actual.starts_with(L"\\\\?\\")) actual.remove_prefix(4);
  return equal_casefold(actual, expected);
}
}  // namespace

std::wstring fixed_native_service_image_path() {
  PWSTR raw = nullptr;
  if (FAILED(SHGetKnownFolderPath(FOLDERID_ProgramFiles, KF_FLAG_DEFAULT,
                                 nullptr, &raw)) || !raw)
    return {};
  const std::wstring program_files(raw);
  CoTaskMemFree(raw);
  if (program_files.size() < 3 || program_files.size() > 900 ||
      program_files.find(L'\0') != std::wstring::npos ||
      !((program_files[0] >= L'A' && program_files[0] <= L'Z') ||
        (program_files[0] >= L'a' && program_files[0] <= L'z')) ||
      program_files[1] != L':' || program_files[2] != L'\\' ||
      program_files.back() == L'\\')
    return {};
  return program_files + kRelativeImage;
}

NativeServiceProvisionResult provision_native_service(
    const TrustedNativeInstallAuthority& authority,
    std::wstring_view enrolled_owner_sid) noexcept {
  static_cast<void>(authority);
  try {
    // No remote path, user-provided command, or mutable environment override.
    const std::wstring image = fixed_native_service_image_path();
    if (image.empty() || !elevated_enrolled_token(enrolled_owner_sid))
      return NativeServiceProvisionResult::admission_unverified;
    // The owner SID is independently compared to TokenUser before building
    // the fixed protected 3-ACE SCM descriptor.
    OwnerServiceSecurity security(enrolled_owner_sid);
    Handle binary(CreateFileW(image.c_str(), FILE_READ_ATTRIBUTES,
           FILE_SHARE_READ, nullptr, OPEN_EXISTING,
           FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
    if (binary.get() == INVALID_HANDLE_VALUE ||
        !protected_local_image(binary.get(), image))
      return NativeServiceProvisionResult::admission_unverified;

    ServiceHandle manager(OpenSCManagerW(nullptr, nullptr,
        SC_MANAGER_CONNECT | SC_MANAGER_CREATE_SERVICE));
    if (!manager.get())
      return NativeServiceProvisionResult::access_denied_or_unavailable;
    // Never update/replace any existing service, including one whose owner
    // config or DACL is different; require separate protected recovery.
    ServiceHandle existing(OpenServiceW(manager.get(), kServiceName,
                                        SERVICE_QUERY_CONFIG));
    if (existing.get())
      return NativeServiceProvisionResult::already_present;
    if (GetLastError() != ERROR_SERVICE_DOES_NOT_EXIST)
      return NativeServiceProvisionResult::access_denied_or_unavailable;
    const std::wstring command = L"\"" + image + L"\"";
    ServiceHandle created(CreateServiceW(manager.get(), kServiceName,
        kServiceName, SERVICE_CHANGE_CONFIG | READ_CONTROL | DELETE |
        SERVICE_QUERY_CONFIG, SERVICE_WIN32_OWN_PROCESS, SERVICE_AUTO_START,
        SERVICE_ERROR_NORMAL, command.c_str(), nullptr, nullptr,
        nullptr, kServiceAccount, nullptr));
    if (!created.get())
      return NativeServiceProvisionResult::registration_failed;

    bool complete = false;
    SERVICE_SID_INFO service_sid{SERVICE_SID_TYPE_UNRESTRICTED};
    if (ChangeServiceConfig2W(created.get(), SERVICE_CONFIG_SERVICE_SID_INFO,
                             &service_sid) &&
        SetServiceObjectSecurity(created.get(), DACL_SECURITY_INFORMATION,
                                 security.descriptor()) &&
        readback_supervisor_service(enrolled_owner_sid, image,
                                    kServiceAccount) ==
            ServiceReadback::verified)
      complete = true;
    if (!complete) {
      // Fail closed: never start a service when any ACL/config readback
      // failed. Deletion may itself be incomplete (marked for deletion).
      if (!DeleteService(created.get()))
        return NativeServiceProvisionResult::rollback_required;
      return NativeServiceProvisionResult::registration_failed;
    }
    return NativeServiceProvisionResult::registration_verified_not_started;
  } catch (...) {
    return NativeServiceProvisionResult::admission_unverified;
  }
}
}  // namespace kmj::supervisor
