#include "native_journal_file_custody.hpp"
#include "native_bounded_ace_sid.hpp"
#include "native_update_root_acl.hpp"
#include "native_service_install.hpp"
#include <aclapi.h>
#include <array>
#include <string>
#include <string_view>
#include <vector>

namespace kmj::supervisor {
namespace {
class File final {
 public:
  explicit File(HANDLE h) : h_(h) {}
  ~File() { if (h_ && h_ != INVALID_HANDLE_VALUE) CloseHandle(h_); }
  File(const File&) = delete;
  File& operator=(const File&) = delete;
  HANDLE get() const noexcept { return h_; }
 private:
  HANDLE h_;
};
class SecurityDescriptor final {
 public:
  explicit SecurityDescriptor(PSECURITY_DESCRIPTOR p) : descriptor_(p) {}
  ~SecurityDescriptor() { if (descriptor_) LocalFree(descriptor_); }
  SecurityDescriptor(const SecurityDescriptor&) = delete;
  SecurityDescriptor& operator=(const SecurityDescriptor&) = delete;
  PSECURITY_DESCRIPTOR get() const noexcept { return descriptor_; }
 private:
  PSECURITY_DESCRIPTOR descriptor_;
};
bool same_name(std::wstring_view a,std::wstring_view b) noexcept {
  return a.size()==b.size() &&
      CompareStringOrdinal(a.data(),static_cast<int>(a.size()),
                           b.data(),static_cast<int>(b.size()),TRUE)==
      CSTR_EQUAL;
}
bool identical_file(const BY_HANDLE_FILE_INFORMATION& a,
                    const BY_HANDLE_FILE_INFORMATION& b) noexcept {
  return a.dwVolumeSerialNumber==b.dwVolumeSerialNumber &&
      a.nFileIndexHigh==b.nFileIndexHigh &&
      a.nFileIndexLow==b.nFileIndexLow &&
      a.nNumberOfLinks==b.nNumberOfLinks &&
      a.dwFileAttributes==b.dwFileAttributes &&
      a.nFileSizeHigh==b.nFileSizeHigh &&
      a.nFileSizeLow==b.nFileSizeLow &&
      a.ftLastWriteTime.dwHighDateTime==b.ftLastWriteTime.dwHighDateTime &&
      a.ftLastWriteTime.dwLowDateTime==b.ftLastWriteTime.dwLowDateTime;
}
bool regular_unaliased(const BY_HANDLE_FILE_INFORMATION& f) noexcept {
  return f.nNumberOfLinks==1 &&
      (f.dwFileAttributes &
       (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT))==0;
}
bool file_acl(HANDLE handle) noexcept {
  PSECURITY_DESCRIPTOR raw=nullptr;
  PSID owner=nullptr;
  PACL dacl=nullptr;
  const DWORD result=GetSecurityInfo(
      handle,SE_FILE_OBJECT,
      OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
      &owner,nullptr,&dacl,nullptr,&raw);
  SecurityDescriptor sd(raw);
  return result==ERROR_SUCCESS &&
      valid_native_journal_file_acl(sd.get());
}
std::wstring fixed_journal_path() {
  constexpr std::wstring_view suffix=L"\\KMJ\\kmj-supervisor-v2.exe";
  // NativeServiceInstall derives the Program Files path from the OS
  // KnownFolder, not an environment variable, gateway input or RPC.
  std::wstring path=fixed_native_service_image_path();
  if(path.size()<=suffix.size() || !path.ends_with(suffix)) return {};
  path.resize(path.size()-suffix.size());
  path+=L"\\KMJ-CodeBridge-SignedUpdate\\update-journal.jsonl";
  return path;
}
bool matches_handle_path(HANDLE handle,const std::wstring& expected) {
  std::vector<wchar_t> buffer(32768);
  const DWORD n=GetFinalPathNameByHandleW(
      handle,buffer.data(),static_cast<DWORD>(buffer.size()),
      FILE_NAME_NORMALIZED);
  if(!n || n>=buffer.size())return false;
  std::wstring_view actual(buffer.data(),n);
  if(actual.starts_with(L"\\\\?\\"))actual.remove_prefix(4);
  return same_name(actual,expected);
}
} // namespace

bool valid_native_journal_file_acl(PSECURITY_DESCRIPTOR sd) noexcept {
  if(!sd || !IsValidSecurityDescriptor(sd))return false;
  BYTE admins[SECURITY_MAX_SID_SIZE]{},system[SECURITY_MAX_SID_SIZE]{};
  DWORD admins_len=sizeof(admins),system_len=sizeof(system);
  if(!CreateWellKnownSid(WinBuiltinAdministratorsSid,nullptr,
                         admins,&admins_len) ||
     !CreateWellKnownSid(WinLocalSystemSid,nullptr,
                         system,&system_len))
    return false;
  PSID owner=nullptr;
  BOOL defaulted=FALSE;
  if(!GetSecurityDescriptorOwner(sd,&owner,&defaulted) ||
     !owner || !IsValidSid(owner) ||
     (!EqualSid(owner,admins) && !EqualSid(owner,system)))
    return false;
  PACL acl=nullptr;
  BOOL present=FALSE;
  if(!GetSecurityDescriptorDacl(sd,&present,&acl,&defaulted) ||
     !present || !acl || !IsValidAcl(acl))
    return false;
  ACL_SIZE_INFORMATION size{};
  if(!GetAclInformation(acl,&size,sizeof(size),AclSizeInformation) ||
     size.AceCount!=2)
    return false;
  bool seen_admin=false,seen_system=false;
  for(DWORD n=0;n<2;++n) {
    void* raw=nullptr;
    if(!GetAce(acl,n,&raw) || !raw)return false;
    auto* h=static_cast<ACE_HEADER*>(raw);
    if(h->AceType!=ACCESS_ALLOWED_ACE_TYPE ||
       h->AceSize<sizeof(ACCESS_ALLOWED_ACE) ||
       (h->AceFlags & INHERIT_ONLY_ACE) ||
       (h->AceFlags & ~(OBJECT_INHERIT_ACE |
                       CONTAINER_INHERIT_ACE |
                       INHERITED_ACE))!=0)
      return false;
    auto* ace=static_cast<ACCESS_ALLOWED_ACE*>(raw);
    if(ace->Mask!=FILE_ALL_ACCESS)return false;
    PSID sid = nullptr;
    if (!bounded_native_allow_ace_sid(h, sid)) return false;
    if(EqualSid(sid,admins)) {
      if(seen_admin)return false;
      seen_admin=true;
    } else if(EqualSid(sid,system)) {
      if(seen_system)return false;
      seen_system=true;
    } else return false;
  }
  return seen_admin && seen_system;
}

NativeJournalFileCustody observe_native_journal_file_custody(
    NativeJournalSnapshot& snapshot,
    NativeJournalLedgerObservation& ledger) noexcept {
  snapshot=NativeJournalSnapshot{};
  ledger=NativeJournalLedgerObservation{};
  using Outcome=NativeJournalFileCustody;
  try {
    if(observe_native_update_root_acl() !=
       NativeUpdateRootAclObservation::existing_protected_acl_only)
      return Outcome::unavailable_or_untrusted;
    const std::wstring path=fixed_journal_path();
    if(path.empty())return Outcome::unavailable_or_untrusted;
    // Share-read excludes writers and deletion while this handle is held.
    // FileShare.None isn't required for read-only inspections and would
    // collide with other authorized read-only observers.
    File file(CreateFileW(path.c_str(),
        FILE_READ_DATA | FILE_READ_ATTRIBUTES | READ_CONTROL,
        FILE_SHARE_READ,nullptr,OPEN_EXISTING,
        FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,nullptr));
    if(file.get()==INVALID_HANDLE_VALUE) {
      const DWORD e=GetLastError();
      return e==ERROR_FILE_NOT_FOUND || e==ERROR_PATH_NOT_FOUND ?
          Outcome::missing_read_only : Outcome::unavailable_or_untrusted;
    }
    BY_HANDLE_FILE_INFORMATION before{},after{};
    if(GetFileType(file.get())!=FILE_TYPE_DISK ||
       !GetFileInformationByHandle(file.get(),&before) ||
       !regular_unaliased(before) ||
       !matches_handle_path(file.get(),path) ||
       !file_acl(file.get()))
      return Outcome::unavailable_or_untrusted;
    if(read_native_journal_canonical_snapshot(
          file.get(),snapshot,ledger)!=
          NativeJournalSnapshotState::canonical_state_transitions_only ||
       !file_acl(file.get()) ||
       !GetFileInformationByHandle(file.get(),&after) ||
       !regular_unaliased(after) || !identical_file(before,after) ||
       !matches_handle_path(file.get(),path) ||
       observe_native_update_root_acl()!=
          NativeUpdateRootAclObservation::existing_protected_acl_only) {
      snapshot=NativeJournalSnapshot{};
      ledger=NativeJournalLedgerObservation{};
      return Outcome::unavailable_or_untrusted;
    }
    // This receipt covers ONE read-only observation. It cannot be
    // elevated into append authority, live rollback or signed SCM start.
    return Outcome::protected_file_and_canonical_bytes_only;
  } catch (...) {
    snapshot=NativeJournalSnapshot{};
    ledger=NativeJournalLedgerObservation{};
    return Outcome::unavailable_or_untrusted;
  }
}
} // namespace kmj::supervisor
