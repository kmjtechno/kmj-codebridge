#include "native_update_directory_lock.hpp"
#include "native_update_root_acl.hpp"
#include "native_update_lock_custody.hpp"
#include "native_service_install.hpp"
#include "native_journal_file_custody.hpp"
#include "native_journal_state_machine.hpp"
#include <aclapi.h>
#include <sddl.h>
#include <string>
#include <vector>
#ifdef KMJ_NATIVE_LOCK_DISPOSABLE_TEST
#include <iostream>
#endif

namespace kmj::supervisor {
namespace {
bool same_path(std::wstring_view a, std::wstring_view b) noexcept {
  return a.size()==b.size() && CompareStringOrdinal(
      a.data(),static_cast<int>(a.size()),b.data(),
      static_cast<int>(b.size()),TRUE)==CSTR_EQUAL;
}
bool held_path(HANDLE h,std::wstring_view expected) {
  std::vector<wchar_t> buf(32768);
  DWORD n=GetFinalPathNameByHandleW(h,buf.data(),
      static_cast<DWORD>(buf.size()),FILE_NAME_NORMALIZED);
  if(!n || n>=buf.size())return false;
  std::wstring_view actual(buf.data(),n);
  if(actual.starts_with(L"\\\\?\\"))actual.remove_prefix(4);
  return same_path(actual,expected);
}
bool trusted_directory(HANDLE h,bool root) noexcept {
  BY_HANDLE_FILE_INFORMATION info{};
  if(GetFileType(h)!=FILE_TYPE_DISK ||
     !GetFileInformationByHandle(h,&info) ||
     !valid_native_update_lock_metadata(info))return false;
  PSECURITY_DESCRIPTOR sd=nullptr;
  DWORD error=GetSecurityInfo(h,SE_FILE_OBJECT,
      OWNER_SECURITY_INFORMATION|DACL_SECURITY_INFORMATION,
      nullptr,nullptr,nullptr,nullptr,&sd);
  const bool ok=error==ERROR_SUCCESS &&
      (root?valid_native_update_root_acl(sd):
            valid_native_update_lock_directory_acl(sd));
  if(sd)LocalFree(sd);
  return ok;
}
bool local_ntfs(const std::wstring& root) noexcept {
  wchar_t volume[MAX_PATH]{},fs[32]{};
  return GetVolumePathNameW(root.c_str(),volume,MAX_PATH) &&
      GetDriveTypeW(volume)==DRIVE_FIXED &&
      GetVolumeInformationW(volume,nullptr,0,nullptr,nullptr,nullptr,fs,32) &&
      same_path(fs,L"NTFS");
}
constexpr DWORD kOpenDirectory=
    FILE_FLAG_BACKUP_SEMANTICS|FILE_FLAG_OPEN_REPARSE_POINT;
} // namespace

std::unique_ptr<NativeUpdateDirectoryLock>
NativeUpdateDirectoryLock::acquire_root(std::wstring_view root) noexcept {
  try {
    auto rejected=[](int stage) -> std::unique_ptr<NativeUpdateDirectoryLock> {
#ifdef KMJ_NATIVE_LOCK_DISPOSABLE_TEST
      std::cerr<<"NATIVE_LOCK_REJECT_STAGE="<<stage
               <<" WIN32="<<GetLastError()<<"\n";
#else
      (void)stage;
#endif
      return {};
    };
    if(root.empty() || root.size()>1024 || root.back()==L'\\')return rejected(1);
    const std::wstring path(root);
    if(!local_ntfs(path))return rejected(2);
    auto result=std::unique_ptr<NativeUpdateDirectoryLock>(
        new NativeUpdateDirectoryLock);
    // Keep the verified parent pinned for the ENTIRE transaction lifetime.
    result->root_=CreateFileW(path.c_str(),
        FILE_READ_ATTRIBUTES|READ_CONTROL,FILE_SHARE_READ,nullptr,
        OPEN_EXISTING,kOpenDirectory,nullptr);
    if(result->root_==INVALID_HANDLE_VALUE)return rejected(3);
    if(!trusted_directory(result->root_,true))return rejected(4);
    if(!held_path(result->root_,path))return rejected(5);
    const std::wstring lock_path=path+L"\\update-transaction.lock";
    // Atomic acquisition interoperates with the existing directory lock.
    // Existing, abandoned and ambiguous directories all fail closed.
    PSECURITY_DESCRIPTOR security=nullptr;
    if(!ConvertStringSecurityDescriptorToSecurityDescriptorW(
        L"O:BAG:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)",
        SDDL_REVISION_1,&security,nullptr))return {};
    SECURITY_ATTRIBUTES attributes{sizeof(attributes),security,FALSE};
    const bool created=CreateDirectoryW(lock_path.c_str(),&attributes)!=FALSE;
    LocalFree(security);
    if(!created)return rejected(6);
    result->lock_=CreateFileW(lock_path.c_str(),
        FILE_READ_ATTRIBUTES|READ_CONTROL|DELETE,0,nullptr,
        OPEN_EXISTING,kOpenDirectory,nullptr);
    if(result->lock_==INVALID_HANDLE_VALUE)return rejected(7);
    if(!trusted_directory(result->lock_,false))return rejected(8);
    if(!held_path(result->lock_,lock_path))return rejected(9);
    if(!trusted_directory(result->root_,true))return rejected(10);
    if(!held_path(result->root_,path))return rejected(11);
    result->owned_=true;
    return result;
  } catch (...) { return {}; }
}

std::unique_ptr<NativeUpdateDirectoryLock>
NativeUpdateDirectoryLock::acquire() noexcept {
  try {
    constexpr std::wstring_view suffix=L"\\KMJ\\kmj-supervisor-v2.exe";
    std::wstring root=fixed_native_service_image_path();
    if(root.size()<=suffix.size() || !root.ends_with(suffix))return {};
    root.resize(root.size()-suffix.size());
    root+=L"\\KMJ-CodeBridge-SignedUpdate";
    return acquire_root(root);
  } catch (...) { return {}; }
}
bool NativeUpdateDirectoryLock::release() noexcept {
  bool ok=release_ok_;
  // Do not clear a lock after a pending reservation without a terminal row.
  if(owned_ && journal_started_ && !journal_terminal_) {
    owned_=false;
    ok=false;
  }
  if(owned_) {
    // Delete ONLY the exact directory handle we acquired, never any child.
    FILE_DISPOSITION_INFO disposition{};
    disposition.DeleteFile=TRUE;
    ok=ok && lock_!=INVALID_HANDLE_VALUE &&
        SetFileInformationByHandle(lock_,FileDispositionInfo,
            &disposition,sizeof(disposition))!=FALSE;
    owned_=false;
  }
  if(lock_!=INVALID_HANDLE_VALUE) {
    const bool closed=CloseHandle(lock_)!=FALSE;
    lock_=INVALID_HANDLE_VALUE;
    ok=closed && ok;
  }
  if(root_!=INVALID_HANDLE_VALUE) {
    const bool closed=CloseHandle(root_)!=FALSE;
    root_=INVALID_HANDLE_VALUE;
    ok=closed && ok;
  }
  release_ok_=ok;
  return ok;
}
bool NativeUpdateDirectoryLock::retain_for_recovery() noexcept {
  owned_=false;
  return release();
}
NativeUpdateDirectoryLock::~NativeUpdateDirectoryLock() {
  // After reservation, only the explicit successful caller may release.
  // Exceptions or abandonment (even after terminal write) retain the fence.
  if(journal_started_ && owned_)retain_for_recovery();
  else release();
}

NativeJournalAppendResult NativeUpdateDirectoryLock::append_protected_journal(
    const TrustedNativeInstallAuthority&,
    std::string_view before,std::string_view record) noexcept {
  using R=NativeJournalAppendResult;
  try {
    // Never use a path or lock name supplied by a caller. The held root and
    // lock must still be the exact fixed production objects.
    constexpr std::wstring_view suffix=L"\\KMJ\\kmj-supervisor-v2.exe";
    std::wstring root=fixed_native_service_image_path();
    if(root.size()<=suffix.size() || !root.ends_with(suffix))
      return R::rejected_before_write;
    root.resize(root.size()-suffix.size());
    root+=L"\\KMJ-CodeBridge-SignedUpdate";
    return append_journal_under_lock(root,before,record);
  } catch (...) { return R::rejected_before_write; }
}

NativeJournalAppendResult NativeUpdateDirectoryLock::append_journal_under_lock(
    std::wstring_view root_path,std::string_view before,
    std::string_view record) noexcept {
  using R=NativeJournalAppendResult;
  struct JournalHandle {
    HANDLE h=INVALID_HANDLE_VALUE;
    ~JournalHandle(){close();}
    bool close() noexcept {
      if(h==INVALID_HANDLE_VALUE)return true;
      const bool ok=CloseHandle(h)!=FALSE;
      h=INVALID_HANDLE_VALUE;
      return ok;
    }
  } journal;
  bool entered_append=false;
  const auto uncertain=[&]() noexcept {
    journal.close();
    retain_for_recovery();
    return R::recovery_required;
  };
  try {
    const std::wstring root(root_path);
    if(!owned_ || journal_terminal_)return R::rejected_before_write;
    NativeJournalLedgerObservation prior{},next{};
    if(!validate_native_journal_canonical_state(before,prior) ||
       (journal_started_ ? (prior.state!=NativeJournalState::pending ||
                            before!=pending_bytes_) :
                           prior.state!=NativeJournalState::ready) ||
       before.size()>1024*1024 || record.size()>1024*1024-before.size())
      return R::rejected_before_write;
    std::string combined(before);
    combined.append(record);
    if(!validate_native_journal_canonical_state(combined,next) ||
       next.records!=prior.records+1)
      return R::rejected_before_write;
    const auto lock_path=root+L"\\update-transaction.lock";
    const auto journal_path=root+L"\\update-journal.jsonl";
    const auto lock_trusted=[&]() {
      return owned_ && root_!=INVALID_HANDLE_VALUE &&
          lock_!=INVALID_HANDLE_VALUE && trusted_directory(root_,true) &&
          trusted_directory(lock_,false) && held_path(root_,root) &&
          held_path(lock_,lock_path);
    };
    if(!lock_trusted())return R::rejected_before_write;
    journal.h=CreateFileW(journal_path.c_str(),GENERIC_READ|GENERIC_WRITE,
        0,nullptr,OPEN_EXISTING,FILE_FLAG_OPEN_REPARSE_POINT|
        FILE_FLAG_WRITE_THROUGH,nullptr);
    if(journal.h==INVALID_HANDLE_VALUE)return R::rejected_before_write;
    const auto journal_trusted=[&]() {
      BY_HANDLE_FILE_INFORMATION file{},parent{};
      if(GetFileType(journal.h)!=FILE_TYPE_DISK ||
         !GetFileInformationByHandle(journal.h,&file) ||
         !GetFileInformationByHandle(root_,&parent) ||
         file.dwVolumeSerialNumber!=parent.dwVolumeSerialNumber ||
         file.nNumberOfLinks!=1 ||
         (file.dwFileAttributes&(FILE_ATTRIBUTE_DIRECTORY|FILE_ATTRIBUTE_REPARSE_POINT)) ||
         !held_path(journal.h,journal_path))return false;
      PSECURITY_DESCRIPTOR sd=nullptr;
      const DWORD e=GetSecurityInfo(journal.h,SE_FILE_OBJECT,
          OWNER_SECURITY_INFORMATION|DACL_SECURITY_INFORMATION,
          nullptr,nullptr,nullptr,nullptr,&sd);
      const bool valid=e==ERROR_SUCCESS && valid_native_journal_file_acl(sd);
      if(sd)LocalFree(sd);
      return valid;
    };
    if(!journal_trusted() || !lock_trusted())return R::rejected_before_write;
    entered_append=true;
    const auto result=append_native_journal_record(journal.h,before,record);
    if(result==R::recovery_required)return uncertain();
    if(result==R::flushed_readback_matches &&
        (!journal_trusted() || !lock_trusted()))return uncertain();
    if(result==R::flushed_readback_matches && !journal.close())
      return uncertain();
    if(result==R::flushed_readback_matches) {
      journal_started_=true;
      journal_terminal_=next.state!=NativeJournalState::pending;
      if(journal_terminal_)pending_bytes_.clear();
      else pending_bytes_=std::move(combined);
    }
    return result;
  } catch (...) {
    return entered_append?uncertain():R::rejected_before_write;
  }
}
} // namespace kmj::supervisor
