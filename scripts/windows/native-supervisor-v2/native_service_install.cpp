#include "native_service_install.hpp"
#include "owner_control.hpp"
#include "owner_service_security.hpp"
#include "native_component_digest.hpp"
#include "native_bounded_ace_sid.hpp"
#include <aclapi.h>
#include <windows.h>
#include <winsvc.h>
#include <shlobj.h>
#include <sddl.h>
#include <string>
#include <vector>
#include <array>
#include <algorithm>

namespace kmj::supervisor {
namespace {
// This machine-local, signed update broker must read the protected BA/SY
// journal and stage files. An NT SERVICE virtual account has neither SID
// in the existing 2-ACE ACL; it cannot access the update root. Keep the
// narrowly scoped Session-0 SCM code under LocalSystem; every interactive
// desktop/build operation belongs in the separate owner-session agent.
constexpr wchar_t kServiceAccount[] = L"LocalSystem";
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
  bool close() noexcept {
    if(value_==INVALID_HANDLE_VALUE || !value_)return false;
    const auto h=value_;
    value_=INVALID_HANDLE_VALUE;
    return CloseHandle(h)!=FALSE;
  }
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
bool protected_local_object(HANDLE file, std::wstring_view expected,
                            bool directory) {
  if(file==INVALID_HANDLE_VALUE || !file || GetFileType(file)!=FILE_TYPE_DISK)
    return false;
  BY_HANDLE_FILE_INFORMATION attributes{};
  if (!GetFileInformationByHandle(file, &attributes) ||
      (attributes.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) ||
      bool(attributes.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)!=directory ||
      attributes.nNumberOfLinks != 1)
    return false;
  std::vector<wchar_t> buffer(32768);
  const DWORD length = GetFinalPathNameByHandleW(
      file, buffer.data(), static_cast<DWORD>(buffer.size()),
      FILE_NAME_NORMALIZED);
  if (length == 0 || length >= buffer.size()) return false;
  std::wstring_view actual(buffer.data(), length);
  if (actual.starts_with(L"\\\\?\\")) actual.remove_prefix(4);
  if(!equal_casefold(actual, expected))return false;
  PSECURITY_DESCRIPTOR descriptor=nullptr;
  const DWORD error=GetSecurityInfo(file,SE_FILE_OBJECT,
      OWNER_SECURITY_INFORMATION|DACL_SECURITY_INFORMATION,
      nullptr,nullptr,nullptr,nullptr,&descriptor);
  const bool valid=error==ERROR_SUCCESS &&
      valid_native_service_image_acl(descriptor,directory);
  if(descriptor)LocalFree(descriptor);
  return valid;
}
}  // namespace

bool valid_native_service_image_acl(
    PSECURITY_DESCRIPTOR descriptor, bool directory) noexcept {
  if(!descriptor || !IsValidSecurityDescriptor(descriptor))return false;
  SECURITY_DESCRIPTOR_CONTROL control{};
  DWORD revision=0;
  if(!GetSecurityDescriptorControl(descriptor,&control,&revision) ||
     !(control&SE_DACL_PRESENT) ||
     (directory && !(control&SE_DACL_PROTECTED)))return false;
  BYTE admin[SECURITY_MAX_SID_SIZE]{},system[SECURITY_MAX_SID_SIZE]{},
       authenticated[SECURITY_MAX_SID_SIZE]{};
  DWORD a=sizeof(admin),s=sizeof(system),u=sizeof(authenticated);
  if(!CreateWellKnownSid(WinBuiltinAdministratorsSid,nullptr,admin,&a) ||
     !CreateWellKnownSid(WinLocalSystemSid,nullptr,system,&s) ||
     !CreateWellKnownSid(WinAuthenticatedUserSid,nullptr,authenticated,&u))
    return false;
  PSID owner=nullptr;
  BOOL defaulted=FALSE,present=FALSE;
  PACL acl=nullptr;
  if(!GetSecurityDescriptorOwner(descriptor,&owner,&defaulted) ||
     !owner || !IsValidSid(owner) ||
     (!EqualSid(owner,admin) && !EqualSid(owner,system)) ||
     !GetSecurityDescriptorDacl(descriptor,&present,&acl,&defaulted) ||
     !present || !acl || !IsValidAcl(acl) || acl->AceCount!=3)
    return false;
  bool seen_admin=false,seen_system=false,seen_rx=false;
  constexpr DWORD rx=FILE_GENERIC_READ|FILE_GENERIC_EXECUTE;
  for(DWORD i=0;i<3;++i) {
    void* raw=nullptr;
    if(!GetAce(acl,i,&raw) || !raw)return false;
    const auto* header=static_cast<const ACE_HEADER*>(raw);
    if(directory ? header->AceFlags!=(OBJECT_INHERIT_ACE|CONTAINER_INHERIT_ACE)
                 : (header->AceFlags&~INHERITED_ACE)!=0)return false;
    PSID sid=nullptr;
    if(!bounded_native_allow_ace_sid(header,sid))return false;
    const DWORD access=static_cast<const ACCESS_ALLOWED_ACE*>(raw)->Mask;
    if(EqualSid(sid,admin)) {
      if(seen_admin || access!=FILE_ALL_ACCESS)return false;
      seen_admin=true;
    } else if(EqualSid(sid,system)) {
      if(seen_system || access!=FILE_ALL_ACCESS)return false;
      seen_system=true;
    } else if(EqualSid(sid,authenticated)) {
      if(seen_rx || access!=rx)return false;
      seen_rx=true;
    } else return false;
  }
  return seen_admin && seen_system && seen_rx;
}

NativeImageInstallResult install_native_images_create_only(
    const TrustedNativeInstallAuthority& authority,
    HANDLE held_supervisor,HANDLE held_control) noexcept {
  using R=NativeImageInstallResult;
  bool mutated=false;
  const auto failure=[&]() noexcept {
    return mutated?R::recovery_required:R::rejected_before_mutation;
  };
  try {
    if(!matches_elevated_native_owner_token(authority.owner_sid_) ||
       observe_native_service_removal()!=NativeServiceRemovalState::absent_read_only ||
       held_supervisor==held_control ||
       verify_native_component_sha256(held_supervisor,authority.image_.sha256,
           authority.image_.bytes,1024*1024)!=NativeComponentDigestResult::bytes_match_only ||
       verify_native_component_sha256(held_control,authority.control_.sha256,
           authority.control_.bytes,1024*1024)!=NativeComponentDigestResult::bytes_match_only)
      return failure();
    const auto image=fixed_native_service_image_path();
    if(image.empty())return failure();
    const auto parent=image.substr(0,image.find_last_of(L'\\'));
    const auto control=parent+L"\\kmj-supervisorctl.exe";
    // Reuse an existing directory ONLY if its exact ACL is already valid.
    // Never change an existing directory's security to make it pass.
    PSECURITY_DESCRIPTOR raw=nullptr;
    if(!ConvertStringSecurityDescriptorToSecurityDescriptorW(
        L"O:BAG:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;OICI;0x1200a9;;;AU)",
        SDDL_REVISION_1,&raw,nullptr))return failure();
    SECURITY_ATTRIBUTES dir_attributes{sizeof(dir_attributes),raw,FALSE};
    const BOOL created=CreateDirectoryW(parent.c_str(),&dir_attributes);
    const DWORD create_error=created?ERROR_SUCCESS:GetLastError();
    LocalFree(raw);
    if(created)mutated=true;
    else if(create_error!=ERROR_ALREADY_EXISTS)return failure();
    Handle directory(CreateFileW(parent.c_str(),FILE_READ_ATTRIBUTES|READ_CONTROL,
        FILE_SHARE_READ,nullptr,OPEN_EXISTING,FILE_FLAG_BACKUP_SEMANTICS|
        FILE_FLAG_OPEN_REPARSE_POINT,nullptr));
    BY_HANDLE_FILE_INFORMATION root_info{};
    if(!protected_local_object(directory.get(),parent,true) ||
       !GetFileInformationByHandle(directory.get(),&root_info))return failure();
    // Both names must be absent before the first CREATE_NEW. Never replace
    // a pre-existing binary, including a byte-identical one.
    const auto absent=[](const std::wstring& path) {
      const DWORD attrs=GetFileAttributesW(path.c_str());
      return attrs==INVALID_FILE_ATTRIBUTES && GetLastError()==ERROR_FILE_NOT_FOUND;
    };
    if(!absent(image) || !absent(control))return failure();
    const auto write_new=[&](const std::wstring& path,HANDLE source,
                            const NativePairComponent& component) {
      if(!protected_local_object(directory.get(),parent,true) ||
         !matches_elevated_native_owner_token(authority.owner_sid_) ||
         observe_native_service_removal()!=NativeServiceRemovalState::absent_read_only ||
         verify_native_component_sha256(source,component.sha256,component.bytes,
             1024*1024)!=NativeComponentDigestResult::bytes_match_only)return false;
      LARGE_INTEGER zero{};
      if(!SetFilePointerEx(source,zero,nullptr,FILE_BEGIN))return false;
      PSECURITY_DESCRIPTOR sd=nullptr;
      if(!ConvertStringSecurityDescriptorToSecurityDescriptorW(
          L"O:BAG:BAD:P(A;;FA;;;BA)(A;;FA;;;SY)(A;;0x1200a9;;;AU)",
          SDDL_REVISION_1,&sd,nullptr))return false;
      SECURITY_ATTRIBUTES attributes{sizeof(attributes),sd,FALSE};
      Handle destination(CreateFileW(path.c_str(),GENERIC_READ|GENERIC_WRITE|READ_CONTROL,
          0,&attributes,CREATE_NEW,FILE_FLAG_OPEN_REPARSE_POINT|
          FILE_FLAG_WRITE_THROUGH,nullptr));
      LocalFree(sd);
      if(destination.get()==INVALID_HANDLE_VALUE)return false;
      mutated=true;
      BY_HANDLE_FILE_INFORMATION info{};
      if(!protected_local_object(destination.get(),path,false) ||
         !GetFileInformationByHandle(destination.get(),&info) ||
         info.dwVolumeSerialNumber!=root_info.dwVolumeSerialNumber)return false;
      std::array<BYTE,65536> buffer{};
      auto remaining=component.bytes;
      while(remaining) {
        const auto wanted=static_cast<DWORD>(std::min<std::uint64_t>(remaining,buffer.size()));
        DWORD got=0,written=0;
        if(!ReadFile(source,buffer.data(),wanted,&got,nullptr) || !got || got>wanted ||
           !WriteFile(destination.get(),buffer.data(),got,&written,nullptr) ||
           written!=got)return false;
        remaining-=got;
      }
      if(!FlushFileBuffers(destination.get()) ||
         verify_native_component_sha256(destination.get(),component.sha256,
             component.bytes,1024*1024)!=NativeComponentDigestResult::bytes_match_only ||
         !protected_local_object(destination.get(),path,false) ||
         !protected_local_object(directory.get(),parent,true))return false;
      return destination.close();
    };
    if(!write_new(image,held_supervisor,authority.image_) ||
       !write_new(control,held_control,authority.control_))return failure();
    ParsedNativePairManifest manifest{};
    manifest.supervisor_exe=authority.image_;
    manifest.owner_control_exe=authority.control_;
    if(!observe_installed_native_pair_bytes(manifest) ||
       observe_native_service_removal()!=NativeServiceRemovalState::absent_read_only)
      return failure();
    return R::installed_bytes_verified;
  } catch (...) {return failure();}
}

bool observe_installed_native_pair_bytes(
    const ParsedNativePairManifest& manifest) noexcept {
  try {
    const auto image=fixed_native_service_image_path();
    if(image.empty())return false;
    const auto parent=image.substr(0,image.find_last_of(L'\\'));
    const auto control=parent+L"\\kmj-supervisorctl.exe";
    Handle directory(CreateFileW(parent.c_str(),FILE_READ_ATTRIBUTES|READ_CONTROL,
        FILE_SHARE_READ,nullptr,OPEN_EXISTING,FILE_FLAG_BACKUP_SEMANTICS|
        FILE_FLAG_OPEN_REPARSE_POINT,nullptr));
    const auto open=[](const std::wstring& path) {
      return CreateFileW(path.c_str(),FILE_READ_DATA|FILE_READ_ATTRIBUTES|
          READ_CONTROL,FILE_SHARE_READ,nullptr,OPEN_EXISTING,
          FILE_FLAG_OPEN_REPARSE_POINT,nullptr);
    };
    Handle supervisor(open(image)),owner_control(open(control));
    const auto custody=[&]() {
      BY_HANDLE_FILE_INFORMATION d{},s{},c{};
      return protected_local_object(directory.get(),parent,true) &&
          protected_local_object(supervisor.get(),image,false) &&
          protected_local_object(owner_control.get(),control,false) &&
          GetFileInformationByHandle(directory.get(),&d) &&
          GetFileInformationByHandle(supervisor.get(),&s) &&
          GetFileInformationByHandle(owner_control.get(),&c) &&
          d.dwVolumeSerialNumber==s.dwVolumeSerialNumber &&
          d.dwVolumeSerialNumber==c.dwVolumeSerialNumber &&
          (s.nFileIndexHigh!=c.nFileIndexHigh || s.nFileIndexLow!=c.nFileIndexLow);
    };
    return custody() &&
        verify_native_component_sha256(supervisor.get(),
            manifest.supervisor_exe.sha256,manifest.supervisor_exe.bytes,
            1024*1024)==NativeComponentDigestResult::bytes_match_only &&
        verify_native_component_sha256(owner_control.get(),
            manifest.owner_control_exe.sha256,manifest.owner_control_exe.bytes,
            1024*1024)==NativeComponentDigestResult::bytes_match_only &&
        custody();
  } catch (...) {return false;}
}

bool matches_elevated_native_owner_token(std::wstring_view enrolled) noexcept {
  return elevated_enrolled_token(enrolled);
}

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
  bool registration_attempted=false;
  try {
    // No remote path, user-provided command, or mutable environment override.
    const std::wstring image = fixed_native_service_image_path();
    if (image.empty() || authority.owner_sid_ != enrolled_owner_sid ||
        authority.image_.bytes == 0 ||
        authority.image_.bytes > 1024 * 1024 ||
        authority.control_.bytes == 0 ||
        authority.control_.bytes > 1024 * 1024 ||
        !matches_elevated_native_owner_token(enrolled_owner_sid))
      return NativeServiceProvisionResult::admission_unverified;
    // The owner SID is independently compared to TokenUser before building
    // the fixed protected 3-ACE SCM descriptor.
    OwnerServiceSecurity security(enrolled_owner_sid);
    const auto parent=image.substr(0,image.find_last_of(L'\\'));
    // Hold the exact protected directory and file against rename/write
    // during SCM registration. No ACL mutation or broad grant is performed.
    Handle directory(CreateFileW(parent.c_str(),
           FILE_READ_ATTRIBUTES | READ_CONTROL, FILE_SHARE_READ, nullptr,
           OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS |
           FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
    Handle binary(CreateFileW(image.c_str(),
           FILE_READ_DATA | FILE_READ_ATTRIBUTES | READ_CONTROL,
           FILE_SHARE_READ, nullptr, OPEN_EXISTING,
           FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
    const auto control_path=parent+L"\\kmj-supervisorctl.exe";
    Handle control(CreateFileW(control_path.c_str(),
           FILE_READ_DATA | FILE_READ_ATTRIBUTES | READ_CONTROL,
           FILE_SHARE_READ, nullptr, OPEN_EXISTING,
           FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
    const auto image_custody=[&]() {
      BY_HANDLE_FILE_INFORMATION d{},f{},c{};
      return protected_local_object(directory.get(),parent,true) &&
          protected_local_object(binary.get(),image,false) &&
          protected_local_object(control.get(),control_path,false) &&
          GetFileInformationByHandle(directory.get(),&d) &&
          GetFileInformationByHandle(binary.get(),&f) &&
          GetFileInformationByHandle(control.get(),&c) &&
          d.dwVolumeSerialNumber==f.dwVolumeSerialNumber &&
          d.dwVolumeSerialNumber==c.dwVolumeSerialNumber &&
          (f.nFileIndexHigh!=c.nFileIndexHigh || f.nFileIndexLow!=c.nFileIndexLow);
    };
    const auto signed_bytes=[&]() {
      return image_custody() &&
          verify_native_component_sha256(binary.get(),authority.image_.sha256,
              authority.image_.bytes,1024*1024)==NativeComponentDigestResult::bytes_match_only &&
          verify_native_component_sha256(control.get(),authority.control_.sha256,
              authority.control_.bytes,1024*1024)==NativeComponentDigestResult::bytes_match_only &&
          image_custody();
    };
    if (!signed_bytes())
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
    registration_attempted=true;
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
    if (complete && !signed_bytes()) complete=false;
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
    // After an SCM creation attempt, ambiguous exceptions must retain
    // the transaction fence; absence must be separately reconciled.
    return registration_attempted ? NativeServiceProvisionResult::rollback_required
                                  : NativeServiceProvisionResult::admission_unverified;
  }
}
}  // namespace kmj::supervisor
