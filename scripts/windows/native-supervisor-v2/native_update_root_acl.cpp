#include "native_update_root_acl.hpp"
#include "native_bounded_ace_sid.hpp"
#include "native_service_install.hpp"
#include <aclapi.h>
#include <shlobj.h>
#include <string>
#include <string_view>
#include <vector>

namespace kmj::supervisor {
namespace {
constexpr std::wstring_view kSupervisorImageSuffix =
    L"\\KMJ\\kmj-supervisor-v2.exe";
constexpr wchar_t kUpdateRootSuffix[] = L"\\KMJ-CodeBridge-SignedUpdate";
class Handle final {
 public:
  explicit Handle(HANDLE value) : value_(value) {}
  ~Handle() {
    if (value_ != INVALID_HANDLE_VALUE && value_) CloseHandle(value_);
  }
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
  HANDLE get() const noexcept { return value_; }
 private:
  HANDLE value_ = INVALID_HANDLE_VALUE;
};
class Descriptor final {
 public:
  explicit Descriptor(PSECURITY_DESCRIPTOR value) : value_(value) {}
  ~Descriptor() { if (value_) LocalFree(value_); }
  Descriptor(const Descriptor&) = delete;
  Descriptor& operator=(const Descriptor&) = delete;
  PSECURITY_DESCRIPTOR get() const noexcept { return value_; }
 private:
  PSECURITY_DESCRIPTOR value_ = nullptr;
};
bool equal_name(std::wstring_view a, std::wstring_view b) noexcept {
  return a.size() == b.size() &&
      CompareStringOrdinal(a.data(), static_cast<int>(a.size()),
                           b.data(), static_cast<int>(b.size()), TRUE) ==
      CSTR_EQUAL;
}
bool same_file(const BY_HANDLE_FILE_INFORMATION& a,
               const BY_HANDLE_FILE_INFORMATION& b) noexcept {
  return a.dwVolumeSerialNumber == b.dwVolumeSerialNumber &&
         a.nFileIndexHigh == b.nFileIndexHigh &&
         a.nFileIndexLow == b.nFileIndexLow &&
         a.dwFileAttributes == b.dwFileAttributes &&
         a.nNumberOfLinks == b.nNumberOfLinks;
}
bool local_ntfs(std::wstring_view path) noexcept {
  if (path.empty() || path.size() > 1024) return false;
  wchar_t volume[MAX_PATH]{};
  const std::wstring owned(path);
  if (!GetVolumePathNameW(owned.c_str(), volume, MAX_PATH) ||
      GetDriveTypeW(volume) != DRIVE_FIXED)
    return false;
  wchar_t filesystem[32]{};
  return GetVolumeInformationW(volume, nullptr, 0, nullptr, nullptr,
             nullptr, filesystem, 32) != FALSE &&
         equal_name(filesystem, L"NTFS");
}
std::wstring fixed_update_root() {
  // Reuse the existing, audited OS-known ProgramFiles formatting gate,
  // then drop only its fixed suffix. No user input or environment strings.
  std::wstring image = fixed_native_service_image_path();
  if (!image.ends_with(kSupervisorImageSuffix) ||
      image.size() <= kSupervisorImageSuffix.size())
    return {};
  image.resize(image.size() - kSupervisorImageSuffix.size());
  image += kUpdateRootSuffix;
  return image;
}
}  // namespace

bool valid_native_update_root_acl(
    PSECURITY_DESCRIPTOR descriptor) noexcept {
  if (!descriptor || !IsValidSecurityDescriptor(descriptor)) return false;
  SECURITY_DESCRIPTOR_CONTROL flags{};
  DWORD revision = 0;
  if (!GetSecurityDescriptorControl(descriptor, &flags, &revision) ||
      (flags & SE_DACL_PROTECTED) == 0 ||
      (flags & SE_DACL_PRESENT) == 0)
    return false;
  BYTE administrators[SECURITY_MAX_SID_SIZE]{};
  BYTE local_system[SECURITY_MAX_SID_SIZE]{};
  DWORD admin_bytes = sizeof(administrators);
  DWORD system_bytes = sizeof(local_system);
  if (!CreateWellKnownSid(WinBuiltinAdministratorsSid, nullptr,
                          administrators, &admin_bytes) ||
      !CreateWellKnownSid(WinLocalSystemSid, nullptr,
                          local_system, &system_bytes))
    return false;

  PSID owner = nullptr;
  BOOL defaulted = FALSE;
  if (!GetSecurityDescriptorOwner(descriptor, &owner, &defaulted) ||
      !owner || !IsValidSid(owner) ||
      (!EqualSid(owner, administrators) &&
       !EqualSid(owner, local_system)))
    return false;
  PACL dacl = nullptr;
  BOOL present = FALSE;
  if (!GetSecurityDescriptorDacl(descriptor, &present, &dacl, &defaulted) ||
      !present || !dacl || !IsValidAcl(dacl))
    return false;
  ACL_SIZE_INFORMATION size{};
  if (!GetAclInformation(dacl, &size, sizeof(size), AclSizeInformation) ||
      size.AceCount != 2)
    return false;
  bool found_admin = false, found_system = false;
  for (DWORD n=0; n<2; ++n) {
    void* raw = nullptr;
    if (!GetAce(dacl, n, &raw) || !raw) return false;
    auto* header = static_cast<ACE_HEADER*>(raw);
    if (header->AceType != ACCESS_ALLOWED_ACE_TYPE ||
        header->AceFlags !=
          (CONTAINER_INHERIT_ACE | OBJECT_INHERIT_ACE) ||
        header->AceSize < sizeof(ACCESS_ALLOWED_ACE))
      return false;
    auto* ace = static_cast<ACCESS_ALLOWED_ACE*>(raw);
    if (ace->Mask != FILE_ALL_ACCESS) return false;
    PSID sid = nullptr;
    if (!bounded_native_allow_ace_sid(header, sid)) return false;
    if (EqualSid(sid, administrators)) {
      if (found_admin) return false;
      found_admin = true;
    } else if (EqualSid(sid, local_system)) {
      if (found_system) return false;
      found_system = true;
    } else {
      return false;
    }
  }
  return found_admin && found_system;
}

NativeUpdateRootAclObservation observe_native_update_root_acl() noexcept {
  using State = NativeUpdateRootAclObservation;
  try {
    const std::wstring root = fixed_update_root();
    if (root.empty() || !local_ntfs(root))
      return State::unavailable_or_untrusted;
    // Hold the directory against replacement. The no-write/delete-sharing
    // handle is never passed to a remote caller or used as an installer.
    Handle opened(CreateFileW(root.c_str(),
        FILE_READ_ATTRIBUTES | READ_CONTROL, FILE_SHARE_READ, nullptr,
        OPEN_EXISTING,
        FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
    if (opened.get() == INVALID_HANDLE_VALUE) {
      const DWORD error = GetLastError();
      return error == ERROR_PATH_NOT_FOUND || error == ERROR_FILE_NOT_FOUND
          ? State::absent_read_only : State::unavailable_or_untrusted;
    }
    BY_HANDLE_FILE_INFORMATION before{}, after{};
    if (!GetFileInformationByHandle(opened.get(), &before) ||
        (before.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) == 0 ||
        (before.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0 ||
        before.nNumberOfLinks != 1)
      return State::unavailable_or_untrusted;
    std::vector<wchar_t> canonical(32768);
    const DWORD length = GetFinalPathNameByHandleW(
        opened.get(), canonical.data(),
        static_cast<DWORD>(canonical.size()), FILE_NAME_NORMALIZED);
    if (!length || length >= canonical.size())
      return State::unavailable_or_untrusted;
    std::wstring_view resolved(canonical.data(), length);
    if (resolved.starts_with(L"\\\\?\\")) resolved.remove_prefix(4);
    if (!equal_name(resolved, root))
      return State::unavailable_or_untrusted;

    // Query the DACL/owner via the SAME verified directory handle, not
    // its pathname: this prevents checking security on a different object
    // after a path resolution race. Query twice and fail closed if either
    // observation is untrusted; no ACL writes are performed.
    PSECURITY_DESCRIPTOR first_raw = nullptr;
    PSID first_owner = nullptr;
    PACL first_dacl = nullptr;
    const DWORD first_error = GetSecurityInfo(
        opened.get(), SE_FILE_OBJECT,
        OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
        &first_owner, nullptr, &first_dacl, nullptr, &first_raw);
    Descriptor first_security(first_raw);
    if (first_error != ERROR_SUCCESS ||
        !valid_native_update_root_acl(first_security.get()))
      return State::unavailable_or_untrusted;
    PSECURITY_DESCRIPTOR second_raw = nullptr;
    PSID second_owner = nullptr;
    PACL second_dacl = nullptr;
    const DWORD second_error = GetSecurityInfo(
        opened.get(), SE_FILE_OBJECT,
        OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
        &second_owner, nullptr, &second_dacl, nullptr, &second_raw);
    Descriptor second_security(second_raw);
    if (second_error != ERROR_SUCCESS ||
        !valid_native_update_root_acl(second_security.get()) ||
        !GetFileInformationByHandle(opened.get(), &after) ||
        !same_file(before, after))
      return State::unavailable_or_untrusted;
    return State::existing_protected_acl_only;
  } catch (...) {
    return State::unavailable_or_untrusted;
  }
}
}  // namespace kmj::supervisor
