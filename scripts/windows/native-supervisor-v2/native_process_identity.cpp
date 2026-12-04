#include "native_process_identity.hpp"
#include "owner_control.hpp"
#include <winsvc.h>
#include <string>
#include <vector>
#include <sddl.h>

namespace kmj::supervisor {
namespace {
class ScmHandle final {
 public:
  explicit ScmHandle(SC_HANDLE h) : handle_(h) {}
  ~ScmHandle() { if (handle_) CloseServiceHandle(handle_); }
  ScmHandle(const ScmHandle&) = delete;
  ScmHandle& operator=(const ScmHandle&) = delete;
  SC_HANDLE get() const noexcept { return handle_; }
 private:
  SC_HANDLE handle_ = nullptr;
};
class WinHandle final {
 public:
  explicit WinHandle(HANDLE h) : handle_(h) {}
  ~WinHandle() {
    if (handle_ && handle_ != INVALID_HANDLE_VALUE) CloseHandle(handle_);
  }
  WinHandle(const WinHandle&) = delete;
  WinHandle& operator=(const WinHandle&) = delete;
  HANDLE get() const noexcept { return handle_; }
 private:
  HANDLE handle_ = INVALID_HANDLE_VALUE;
};
bool same_path(std::wstring_view a, std::wstring_view b) noexcept {
  if (a.size() != b.size() || a.size() > 32767) return false;
  return CompareStringOrdinal(a.data(), static_cast<int>(a.size()),
                              b.data(), static_cast<int>(b.size()), TRUE) ==
         CSTR_EQUAL;
}
bool read_status(SC_HANDLE service, SERVICE_STATUS_PROCESS& out) noexcept {
  DWORD returned = 0;
  return QueryServiceStatusEx(service, SC_STATUS_PROCESS_INFO,
             reinterpret_cast<BYTE*>(&out), sizeof(out), &returned) != FALSE &&
         returned >= sizeof(out);
}
std::wstring_view strip_long_prefix(std::wstring_view value) noexcept {
  if (value.starts_with(L"\\\\?\\"))
    return value.substr(4);
  return value;
}
}  // namespace

bool valid_expected_native_image_path(std::wstring_view path) noexcept {
  if (path.size() < 25 || path.size() > 1024 ||
      !path.ends_with(L"\\kmj-supervisor-v2.exe") ||
      !((path[0] >= L'A' && path[0] <= L'Z') ||
        (path[0] >= L'a' && path[0] <= L'z')) ||
      path[1] != L':' || path[2] != L'\\')
    return false;
  size_t begin = 3;
  while (begin < path.size()) {
    const auto end = path.find(L'\\', begin);
    const auto part = path.substr(
        begin, end == std::wstring_view::npos ? path.size() - begin
                                             : end - begin);
    if (part.empty() || part == L"." || part == L".." ||
        part.front() == L' ' || part.back() == L' ' || part.back() == L'.')
      return false;
    for (wchar_t c : part)
      if (c < 32 || c == L'"' || c == L':' || c == L'/' ||
          c == L'<' || c == L'>' || c == L'|' || c == L'?' || c == L'*')
        return false;
    if (end == std::wstring_view::npos) break;
    begin = end + 1;
  }
  return true;
}

NativeImageReadback observe_native_supervisor_scm_image(
    std::wstring_view expected_image,
    NativeScmIdentityPurpose purpose) noexcept {
  try {
    if (!valid_expected_native_image_path(expected_image))
      return {NativeImageObservation::invalid_expected_path, 0};
    const std::wstring expected(expected_image);
    // Read the on-disk identity without following the executable itself
    // through a reparse point. Parent aliases are rejected by final-path
    // correlation below. No downloaded or unverified executable is run.
    WinHandle file(CreateFileW(expected.c_str(), FILE_READ_ATTRIBUTES,
                 FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                 nullptr, OPEN_EXISTING,
                 FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
    if (file.get() == INVALID_HANDLE_VALUE)
      return {NativeImageObservation::unavailable, 0};
    BY_HANDLE_FILE_INFORMATION info{};
    if (!GetFileInformationByHandle(file.get(), &info) ||
        (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0 ||
        (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0)
      return {NativeImageObservation::path_mismatch, 0};
    std::vector<wchar_t> resolved(32768);
    const DWORD final_size = GetFinalPathNameByHandleW(
        file.get(), resolved.data(), static_cast<DWORD>(resolved.size()),
        FILE_NAME_NORMALIZED);
    if (final_size == 0 || final_size >= resolved.size())
      return {NativeImageObservation::path_mismatch, 0};
    const std::wstring_view final_path(resolved.data(), final_size);
    if (!same_path(strip_long_prefix(final_path), expected_image))
      return {NativeImageObservation::path_mismatch, 0};

    ScmHandle manager(OpenSCManagerW(nullptr, nullptr, SC_MANAGER_CONNECT));
    if (!manager.get()) return {NativeImageObservation::unavailable, 0};
    ScmHandle service(OpenServiceW(manager.get(), kServiceName,
                                  SERVICE_QUERY_STATUS));
    if (!service.get()) return {NativeImageObservation::unavailable, 0};
    SERVICE_STATUS_PROCESS before{}, after{};
    if (!read_status(service.get(), before))
      return {NativeImageObservation::unavailable, 0};
    if (!native_scm_identity_state_gate(
            before.dwCurrentState, before.dwProcessId,
            GetCurrentProcessId(), purpose) ||
        before.dwServiceType != SERVICE_WIN32_OWN_PROCESS)
      return {NativeImageObservation::not_running, 0};
    WinHandle process(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION|SYNCHRONIZE, FALSE,
                                  before.dwProcessId));
    if (!process.get())
      return {NativeImageObservation::process_unavailable, 0};
    FILETIME created{},exited{},kernel{},user{};
    DWORD session=0xffffffff;
    if(WaitForSingleObject(process.get(),0)!=WAIT_TIMEOUT ||
       !GetProcessTimes(process.get(),&created,&exited,&kernel,&user) ||
       !ProcessIdToSessionId(before.dwProcessId,&session) || session!=0)
      return {NativeImageObservation::process_unavailable,0};
    ULARGE_INTEGER creation{};
    creation.LowPart=created.dwLowDateTime;
    creation.HighPart=created.dwHighDateTime;
    if(!creation.QuadPart)return {NativeImageObservation::process_unavailable,0};

    // SCM registers this service as LocalSystem with an unrestricted
    // NT SERVICE\\KMJ-CodeBridge-SupervisorV2 group SID. The NT SERVICE
    // SID is NOT TokenUser. Require BOTH the LocalSystem TokenUser and
    // the exact enabled service SID in TokenGroups; otherwise another
    // LocalSystem process with the same path could be mistaken for this
    // service. Service registration admission must have already verified
    // SERVICE_SID_TYPE_UNRESTRICTED on the fixed SCM entry.
    HANDLE raw_token=nullptr;
    if(!OpenProcessToken(process.get(),TOKEN_QUERY,&raw_token))
      return {NativeImageObservation::process_unavailable,0};
    WinHandle token(raw_token);
    BYTE system_sid[SECURITY_MAX_SID_SIZE]{};
    DWORD system_sid_bytes=sizeof(system_sid);
    if(!CreateWellKnownSid(WinLocalSystemSid,nullptr,system_sid,
                          &system_sid_bytes))
      return {NativeImageObservation::process_unavailable,0};
    DWORD user_bytes=0;
    GetTokenInformation(token.get(),TokenUser,nullptr,0,&user_bytes);
    if(GetLastError()!=ERROR_INSUFFICIENT_BUFFER ||
       user_bytes<sizeof(TOKEN_USER) || user_bytes>65536)
      return {NativeImageObservation::process_unavailable,0};
    std::vector<BYTE> user_data(user_bytes);
    if(!GetTokenInformation(token.get(),TokenUser,user_data.data(),
                            user_bytes,&user_bytes) ||
       user_bytes<sizeof(TOKEN_USER) ||
       !IsValidSid(reinterpret_cast<TOKEN_USER*>(user_data.data())->User.Sid))
      return {NativeImageObservation::process_unavailable,0};
    const bool system_user=EqualSid(
        reinterpret_cast<TOKEN_USER*>(user_data.data())->User.Sid,
        system_sid)!=FALSE;

    constexpr wchar_t account[]=L"NT SERVICE\\KMJ-CodeBridge-SupervisorV2";
    DWORD sid_size=0,domain_size=0;
    SID_NAME_USE sid_type{};
    LookupAccountNameW(nullptr,account,nullptr,&sid_size,nullptr,
                       &domain_size,&sid_type);
    if(GetLastError()!=ERROR_INSUFFICIENT_BUFFER || !sid_size ||
       sid_size>SECURITY_MAX_SID_SIZE || !domain_size || domain_size>1024)
      return {NativeImageObservation::process_unavailable,0};
    std::vector<BYTE> service_sid(sid_size);
    std::vector<wchar_t> domain(domain_size);
    if(!LookupAccountNameW(nullptr,account,service_sid.data(),&sid_size,
          domain.data(),&domain_size,&sid_type) ||
       !IsValidSid(service_sid.data()))
      return {NativeImageObservation::process_unavailable,0};
    DWORD groups_bytes=0;
    GetTokenInformation(token.get(),TokenGroups,nullptr,0,&groups_bytes);
    if(GetLastError()!=ERROR_INSUFFICIENT_BUFFER ||
       groups_bytes<sizeof(TOKEN_GROUPS) || groups_bytes>65536)
      return {NativeImageObservation::process_unavailable,0};
    std::vector<BYTE> group_data(groups_bytes);
    if(!GetTokenInformation(token.get(),TokenGroups,group_data.data(),
                            groups_bytes,&groups_bytes) ||
       groups_bytes<sizeof(TOKEN_GROUPS))
      return {NativeImageObservation::process_unavailable,0};
    const auto* groups=reinterpret_cast<const TOKEN_GROUPS*>(
        group_data.data());
    const std::size_t max_groups=
        (groups_bytes-FIELD_OFFSET(TOKEN_GROUPS,Groups))/
        sizeof(SID_AND_ATTRIBUTES);
    if(groups->GroupCount==0 || groups->GroupCount>max_groups)
      return {NativeImageObservation::process_unavailable,0};
    bool service_group_enabled=false;
    for(DWORD i=0;i<groups->GroupCount;++i) {
      const auto& group=groups->Groups[i];
      if(group.Sid && IsValidSid(group.Sid) &&
         EqualSid(group.Sid,service_sid.data())) {
        service_group_enabled=
            (group.Attributes & SE_GROUP_ENABLED)!=0 &&
            (group.Attributes & SE_GROUP_USE_FOR_DENY_ONLY)==0;
        break;
      }
    }
    if(!native_local_system_service_token_gate(
         system_user,service_group_enabled,session==0,
         creation.QuadPart!=0))
      return {NativeImageObservation::process_unavailable,0};

    std::vector<wchar_t> actual(32768);
    DWORD actual_size = static_cast<DWORD>(actual.size());
    if (!QueryFullProcessImageNameW(process.get(), 0, actual.data(), &actual_size))
      return {NativeImageObservation::process_unavailable, 0};
    if (!same_path(std::wstring_view(actual.data(), actual_size), expected_image))
      return {NativeImageObservation::path_mismatch, 0};
    if (!read_status(service.get(), after) ||
        !native_scm_identity_state_gate(
            after.dwCurrentState, after.dwProcessId,
            GetCurrentProcessId(), purpose) ||
        after.dwProcessId != before.dwProcessId ||
        after.dwServiceType != SERVICE_WIN32_OWN_PROCESS ||
        WaitForSingleObject(process.get(),0)!=WAIT_TIMEOUT)
      return {NativeImageObservation::process_unavailable, 0};
    return {NativeImageObservation::path_correlated_only, before.dwProcessId,
            creation.QuadPart};
  } catch (...) {
    return {NativeImageObservation::unavailable, 0};
  }
}
}  // namespace kmj::supervisor
