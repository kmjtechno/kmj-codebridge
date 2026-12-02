#include "native_service_install.hpp"
#include "owner_control.hpp"
#include "owner_service_security.hpp"
#include "native_component_digest.hpp"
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
    // Reject thread impersonation: an elevated process token does not
    // establish the actual caller when a thread is impersonating.
    HANDLE thread_token = nullptr;
    if (OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, TRUE,
                        &thread_token)) {
      CloseHandle(thread_token);
      return false;
    }
    if (GetLastError() != ERROR_NO_TOKEN) return false;
    const std::wstring canonical(enrolled);
    PSID raw_sid = nullptr;
    if (!ConvertStringSidToSidW(canonical.c_str(), &raw_sid)) return false;
    LocalSid claimed(raw_sid);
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
    DWORD token_session = 0, process_session = 0;
    length = 0;
    if (!GetTokenInformation(owned.get(), TokenSessionId, &token_session,
                             sizeof(token_session), &length) ||
        length != sizeof(token_session) ||
        !ProcessIdToSessionId(GetCurrentProcessId(), &process_session) ||
        !valid_native_install_session(token_session, process_session))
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

// The OS does not promise a trailing separator for FOLDERID_ProgramFiles.
// Canonicalize the trusted known-folder result, never a caller-selected path,
// before composing the service image path.
std::wstring native_image_path_from_known_program_files(
    std::wstring_view folder) {
  if (folder.size() < 4 || folder.size() > 900 ||
      !((folder[0] >= L'A' && folder[0] <= L'Z') ||
        (folder[0] >= L'a' && folder[0] <= L'z')) ||
      folder[1] != L':' || folder[2] != L'\\' ||
      folder.find(L'\0') != std::wstring_view::npos)
    return {};
  if (folder.back() == L'\\') {
    folder.remove_suffix(1);
    // Never normalize a doubled separator into a trusted path.
    if (folder.ends_with(L'\\')) return {};
  }
  if (folder.size() < 4) return {};
  size_t start = 3;
  while (start < folder.size()) {
    const auto end = folder.find(L'\\', start);
    const auto part = folder.substr(start, end == std::wstring_view::npos
        ? folder.size() - start : end - start);
    if (part.empty() || part == L"." || part == L".." ||
        part.back() == L'.' || part.back() == L' ')
      return {};
    for (const wchar_t ch : part) {
      if (ch < 32 || ch == L':' || ch == L'"' || ch == L'/' ||
          ch == L'<' || ch == L'>' || ch == L'|' ||
          ch == L'?' || ch == L'*')
        return {};
    }
    if (end == std::wstring_view::npos) break;
    start = end + 1;
  }
  return std::wstring(folder) + kRelativeImage;
}

std::wstring fixed_native_service_image_path() {
  PWSTR raw = nullptr;
  if (FAILED(SHGetKnownFolderPath(FOLDERID_ProgramFiles, KF_FLAG_DEFAULT,
                                 nullptr, &raw)) || !raw)
    return {};
  const std::wstring program_files(raw);
  CoTaskMemFree(raw);
  return native_image_path_from_known_program_files(program_files);
}

NativeServiceRemovalState observe_native_service_removal() noexcept {
  // The protected transaction may use this to observe a previous DELETE
  // request, but this observation alone never clears a pending journal.
  ServiceHandle manager(OpenSCManagerW(nullptr, nullptr, SC_MANAGER_CONNECT));
  if (!manager.get()) return NativeServiceRemovalState::unavailable;
  ServiceHandle service(OpenServiceW(manager.get(), kServiceName,
                                    SERVICE_QUERY_STATUS));
  const DWORD status = service.get() ? ERROR_SUCCESS : GetLastError();
  return classify_native_service_lookup(service.get() != nullptr, status);
}

NativeServiceProvisionResult provision_native_service(
    const TrustedNativeInstallAuthority& authority,
    std::wstring_view enrolled_owner_sid) noexcept {
  try {
    // No remote path, user-provided command, or mutable environment override.
    const std::wstring image = fixed_native_service_image_path();
    if (image.empty() || authority.owner_sid_ != enrolled_owner_sid ||
        authority.image_.bytes == 0 ||
        authority.image_.bytes > 1024 * 1024 ||
        !elevated_enrolled_token(enrolled_owner_sid))
      return NativeServiceProvisionResult::admission_unverified;
    // The owner SID is independently compared to TokenUser before building
    // the fixed protected 3-ACE SCM descriptor.
    OwnerServiceSecurity security(enrolled_owner_sid);
    Handle binary(CreateFileW(image.c_str(),
           FILE_READ_DATA | FILE_READ_ATTRIBUTES,
           FILE_SHARE_READ, nullptr, OPEN_EXISTING,
           FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
    if (binary.get() == INVALID_HANDLE_VALUE ||
        !protected_local_image(binary.get(), image) ||
        verify_native_component_sha256(
            binary.get(), authority.image_.sha256, authority.image_.bytes,
            1024 * 1024) != NativeComponentDigestResult::bytes_match_only)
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
    // WRITE_DAC is mandatory to apply the protected owner-only SCM DACL.
    // Demand-start prevents Windows boot from executing an unactivated
    // candidate before signed transaction and rollback acceptance.
    ServiceHandle created(CreateServiceW(manager.get(), kServiceName,
        kServiceName, kNativeServiceProvisionAccess,
        SERVICE_WIN32_OWN_PROCESS, kNativeServiceProvisionStartType,
        SERVICE_ERROR_NORMAL, command.c_str(), nullptr, nullptr,
        nullptr, kServiceAccount, nullptr));
    if (!created.get())
      return NativeServiceProvisionResult::registration_failed;

    bool complete = false;
    SERVICE_SID_INFO service_sid{SERVICE_SID_TYPE_UNRESTRICTED};
    bool service_sid_ok = false;
    if (ChangeServiceConfig2W(created.get(), SERVICE_CONFIG_SERVICE_SID_INFO,
                             &service_sid)) {
      alignas(SERVICE_SID_INFO) BYTE sid_buffer[sizeof(SERVICE_SID_INFO)]{};
      DWORD size = 0;
      service_sid_ok =
          QueryServiceConfig2W(created.get(), SERVICE_CONFIG_SERVICE_SID_INFO,
                               sid_buffer, sizeof(sid_buffer), &size) &&
          size >= sizeof(SERVICE_SID_INFO) &&
          reinterpret_cast<const SERVICE_SID_INFO*>(sid_buffer)->dwServiceSidType ==
              SERVICE_SID_TYPE_UNRESTRICTED;
    }
    if (service_sid_ok &&
        SetServiceObjectSecurity(created.get(), DACL_SECURITY_INFORMATION,
                                 security.descriptor()) &&
        readback_supervisor_service(
            enrolled_owner_sid, image, kServiceAccount,
            NativeServiceStartExpectation::provisioned_dormant) ==
            ServiceReadback::verified) {
      SERVICE_STATUS_PROCESS status{};
      DWORD bytes = 0;
      complete = QueryServiceStatusEx(
          created.get(), SC_STATUS_PROCESS_INFO,
          reinterpret_cast<BYTE*>(&status), sizeof(status), &bytes) &&
          bytes >= sizeof(status) &&
          status.dwServiceType == SERVICE_WIN32_OWN_PROCESS &&
          status.dwCurrentState == SERVICE_STOPPED &&
          status.dwProcessId == 0;
    }
    if (!complete) {
      // DeleteService only MARKS the service for deletion until every
      // service handle has closed. Even ERROR_SUCCESS is not durable proof
      // that the SCM name has disappeared or the signed installer may retry.
      // Never classify a partially provisioned object as ordinary failure.
      // A separate read-only reconciliation must confirm full disappearance
      // before another enrollment or release attempt is permitted.
      static_cast<void>(DeleteService(created.get()));
      return NativeServiceProvisionResult::rollback_required;
    }
    // No activation, automatic startup, process restart, or signed health
    // receipt is authorized by this registration-only result.
    return NativeServiceProvisionResult::registration_verified_not_started;
  } catch (...) {
    return NativeServiceProvisionResult::admission_unverified;
  }
}
}  // namespace kmj::supervisor
