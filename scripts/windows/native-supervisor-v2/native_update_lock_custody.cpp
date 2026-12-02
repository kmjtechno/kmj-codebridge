#include "native_update_lock_custody.hpp"
#include "native_update_root_acl.hpp"
#include "native_journal_file_custody.hpp"
#include "native_service_install.hpp"
#include <aclapi.h>
#include <string>
#include <string_view>
#include <vector>

namespace kmj::supervisor {
namespace {
class Handle final {
 public:
  explicit Handle(HANDLE h) noexcept : handle_(h) {}
  ~Handle() { if (handle_ && handle_ != INVALID_HANDLE_VALUE)
                CloseHandle(handle_); }
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
  HANDLE get() const noexcept { return handle_; }
 private:
  HANDLE handle_;
};
class Descriptor final {
 public:
  explicit Descriptor(PSECURITY_DESCRIPTOR ptr) noexcept : ptr_(ptr) {}
  ~Descriptor() { if (ptr_) LocalFree(ptr_); }
  Descriptor(const Descriptor&) = delete;
  Descriptor& operator=(const Descriptor&) = delete;
  PSECURITY_DESCRIPTOR get() const noexcept { return ptr_; }
 private:
  PSECURITY_DESCRIPTOR ptr_;
};
bool same_path(std::wstring_view a, std::wstring_view b) noexcept {
  return a.size()==b.size() && CompareStringOrdinal(
      a.data(),static_cast<int>(a.size()),
      b.data(),static_cast<int>(b.size()),TRUE)==CSTR_EQUAL;
}
std::wstring fixed_lock_path() {
  constexpr std::wstring_view suffix=L"\\KMJ\\kmj-supervisor-v2.exe";
  std::wstring image=fixed_native_service_image_path();
  if(image.size()<=suffix.size() || !image.ends_with(suffix))
    return {};
  image.resize(image.size()-suffix.size());
  image+=L"\\KMJ-CodeBridge-SignedUpdate\\update-transaction.lock";
  return image;
}
bool same_held_path(HANDLE file,std::wstring_view expected) {
  std::vector<wchar_t> name(32768);
  const DWORD count=GetFinalPathNameByHandleW(
      file,name.data(),static_cast<DWORD>(name.size()),
      FILE_NAME_NORMALIZED);
  if(!count || count>=name.size())return false;
  std::wstring_view observed(name.data(),count);
  if(observed.starts_with(L"\\\\?\\"))observed.remove_prefix(4);
  return same_path(observed,expected);
}
bool held_directory_acl(HANDLE h) noexcept {
  PSECURITY_DESCRIPTOR raw=nullptr;
  PSID owner=nullptr;
  PACL dacl=nullptr;
  const DWORD result=GetSecurityInfo(
      h,SE_FILE_OBJECT,
      OWNER_SECURITY_INFORMATION|DACL_SECURITY_INFORMATION,
      &owner,nullptr,&dacl,nullptr,&raw);
  Descriptor security(raw);
  return result==ERROR_SUCCESS &&
      valid_native_update_lock_directory_acl(security.get());
}
}  // namespace

bool valid_native_update_lock_metadata(
    const BY_HANDLE_FILE_INFORMATION& info) noexcept {
  return (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)!=0 &&
      (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT)==0 &&
      info.nNumberOfLinks==1;
}
bool unchanged_native_update_lock_metadata(
    const BY_HANDLE_FILE_INFORMATION& before,
    const BY_HANDLE_FILE_INFORMATION& after) noexcept {
  return valid_native_update_lock_metadata(before) &&
      valid_native_update_lock_metadata(after) &&
      before.dwVolumeSerialNumber==after.dwVolumeSerialNumber &&
      before.nFileIndexHigh==after.nFileIndexHigh &&
      before.nFileIndexLow==after.nFileIndexLow &&
      before.dwFileAttributes==after.dwFileAttributes &&
      before.nNumberOfLinks==after.nNumberOfLinks &&
      before.ftLastWriteTime.dwHighDateTime==
          after.ftLastWriteTime.dwHighDateTime &&
      before.ftLastWriteTime.dwLowDateTime==
          after.ftLastWriteTime.dwLowDateTime;
}
bool valid_native_update_lock_directory_acl(
    PSECURITY_DESCRIPTOR descriptor) noexcept {
  // The lock directory inherits from the owner-protected root; it need
  // not itself have SE_DACL_PROTECTED. Strict exact Admin/System ACEs,
  // no Everyone/Users and no sid truncation are required.
  return valid_native_journal_file_acl(descriptor);
}
NativeUpdateLockObservation observe_native_update_lock_directory() noexcept {
  using Observation=NativeUpdateLockObservation;
  try {
    if(observe_native_update_root_acl()!=
       NativeUpdateRootAclObservation::existing_protected_acl_only)
      return Observation::unavailable_or_untrusted;
    const std::wstring name=fixed_lock_path();
    if(name.empty())return Observation::unavailable_or_untrusted;
    Handle lock(CreateFileW(name.c_str(),
        FILE_READ_ATTRIBUTES|READ_CONTROL,FILE_SHARE_READ,nullptr,
        OPEN_EXISTING,
        FILE_FLAG_BACKUP_SEMANTICS|FILE_FLAG_OPEN_REPARSE_POINT,nullptr));
    if(lock.get()==INVALID_HANDLE_VALUE) {
      const DWORD error=GetLastError();
      if(error==ERROR_PATH_NOT_FOUND||error==ERROR_FILE_NOT_FOUND)
        return Observation::absent_read_only;
      return Observation::unavailable_or_untrusted;
    }
    BY_HANDLE_FILE_INFORMATION before{},after{};
    if(GetFileType(lock.get())!=FILE_TYPE_DISK ||
       !GetFileInformationByHandle(lock.get(),&before) ||
       !valid_native_update_lock_metadata(before) ||
       !same_held_path(lock.get(),name) ||
       !held_directory_acl(lock.get()) ||
       !held_directory_acl(lock.get()) ||
       !GetFileInformationByHandle(lock.get(),&after) ||
       !unchanged_native_update_lock_metadata(before,after) ||
       !same_held_path(lock.get(),name) ||
       observe_native_update_root_acl()!=
          NativeUpdateRootAclObservation::existing_protected_acl_only)
      return Observation::unavailable_or_untrusted;
    // The directory may be STALE or owned by a different process. Never
    // infer exclusivity, acquisition, age expiry, success or durability.
    return Observation::existing_protected_directory_only;
  } catch (...) {
    return Observation::unavailable_or_untrusted;
  }
}

NativeExclusiveUpdateLease::~NativeExclusiveUpdateLease() {
  if (lease_ != INVALID_HANDLE_VALUE) CloseHandle(lease_);
  if (root_ != INVALID_HANDLE_VALUE) CloseHandle(root_);
}
std::unique_ptr<NativeExclusiveUpdateLease>
NativeExclusiveUpdateLease::try_acquire() noexcept {
  try {
    using Root = NativeUpdateRootAclObservation;
    if (observe_native_update_root_acl() != Root::existing_protected_acl_only)
      return {};
    std::wstring root = fixed_lock_path();
    constexpr std::wstring_view suffix = L"\\update-transaction.lock";
    if (root.size() <= suffix.size() || !root.ends_with(suffix)) return {};
    root.resize(root.size() - suffix.size());
    const std::wstring path = root + L"\\native-update-exclusive.lease";
    auto result = std::unique_ptr<NativeExclusiveUpdateLease>(
        new NativeExclusiveUpdateLease());
    // Pin the root against replacement for the full lease lifetime.
    result->root_ = CreateFileW(root.c_str(),
        FILE_READ_ATTRIBUTES | READ_CONTROL, FILE_SHARE_READ, nullptr,
        OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS |
        FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    BY_HANDLE_FILE_INFORMATION root_info{};
    if (result->root_ == INVALID_HANDLE_VALUE ||
        GetFileType(result->root_) != FILE_TYPE_DISK ||
        !GetFileInformationByHandle(result->root_, &root_info) ||
        !valid_native_update_lock_metadata(root_info) ||
        !same_held_path(result->root_, root)) return {};
    auto protected_root = [&]() noexcept {
      PSECURITY_DESCRIPTOR raw = nullptr;
      PSID owner = nullptr;
      PACL acl = nullptr;
      const DWORD error = GetSecurityInfo(result->root_, SE_FILE_OBJECT,
          OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
          &owner, nullptr, &acl, nullptr, &raw);
      Descriptor sd(raw);
      return error == ERROR_SUCCESS && valid_native_update_root_acl(sd.get());
    };
    if (!protected_root()) return {};
    // OPEN_EXISTING intentionally refuses missing/unprovisioned sentinels.
    // No-share kernel handle lifetime (not path existence or PID age)
    // provides native exclusivity; process death releases the handle.
    result->lease_ = CreateFileW(path.c_str(), kNativeLeaseAccess,
        kNativeLeaseShare, nullptr, OPEN_EXISTING,
        FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    BY_HANDLE_FILE_INFORMATION before{}, after{}, root_after{};
    auto regular_empty = [](const BY_HANDLE_FILE_INFORMATION& f) noexcept {
      return f.nNumberOfLinks == 1 && f.nFileSizeHigh == 0 &&
          f.nFileSizeLow == 0 &&
          !(f.dwFileAttributes &
            (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT));
    };
    if (result->lease_ == INVALID_HANDLE_VALUE ||
        GetFileType(result->lease_) != FILE_TYPE_DISK ||
        !GetFileInformationByHandle(result->lease_, &before) ||
        !regular_empty(before) ||
        before.dwVolumeSerialNumber != root_info.dwVolumeSerialNumber ||
        !same_held_path(result->lease_, path) ||
        !held_directory_acl(result->lease_) ||
        !protected_root() ||
        !GetFileInformationByHandle(result->root_, &root_after) ||
        !unchanged_native_update_lock_metadata(root_info, root_after) ||
        !same_held_path(result->root_, root) ||
        !GetFileInformationByHandle(result->lease_, &after) ||
        !regular_empty(after) ||
        before.dwVolumeSerialNumber != after.dwVolumeSerialNumber ||
        before.nFileIndexHigh != after.nFileIndexHigh ||
        before.nFileIndexLow != after.nFileIndexLow ||
        before.dwFileAttributes != after.dwFileAttributes ||
        !same_held_path(result->lease_, path) ||
        !held_directory_acl(result->lease_)) return {};
    return result;
  } catch (...) {
    return {};
  }
}
}  // namespace kmj::supervisor
