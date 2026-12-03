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
struct StageHandle {
  HANDLE h=INVALID_HANDLE_VALUE;
  ~StageHandle(){if(h!=INVALID_HANDLE_VALUE)CloseHandle(h);}
  StageHandle()=default;
  StageHandle(const StageHandle&)=delete;
  StageHandle& operator=(const StageHandle&)=delete;
  HANDLE take() noexcept { const auto value=h; h=INVALID_HANDLE_VALUE; return value; }
};
bool stage_object_trusted(HANDLE object,std::wstring_view expected,
                          DWORD volume,bool directory) {
  BY_HANDLE_FILE_INFORMATION info{};
  if(object==INVALID_HANDLE_VALUE || GetFileType(object)!=FILE_TYPE_DISK ||
     !GetFileInformationByHandle(object,&info) ||
     info.dwVolumeSerialNumber!=volume || info.nNumberOfLinks!=1 ||
     bool(info.dwFileAttributes&FILE_ATTRIBUTE_DIRECTORY)!=directory ||
     (info.dwFileAttributes&FILE_ATTRIBUTE_REPARSE_POINT) ||
     !held_path(object,expected))return false;
  PSECURITY_DESCRIPTOR sd=nullptr;
  const DWORD error=GetSecurityInfo(object,SE_FILE_OBJECT,
      OWNER_SECURITY_INFORMATION|DACL_SECURITY_INFORMATION,
      nullptr,nullptr,nullptr,nullptr,&sd);
  const bool ok=error==ERROR_SUCCESS && valid_native_journal_file_acl(sd);
  if(sd)LocalFree(sd);
  return ok;
}
bool read_stage_small(HANDLE file,DWORD max,std::string& result) {
  LARGE_INTEGER size{},zero{};
  if(!GetFileSizeEx(file,&size) || size.QuadPart<=0 ||
     size.QuadPart>max || !SetFilePointerEx(file,zero,nullptr,FILE_BEGIN))
    return false;
  std::string bytes(static_cast<std::size_t>(size.QuadPart),'\0');
  DWORD offset=0;
  while(offset<bytes.size()) {
    DWORD got=0;
    if(!ReadFile(file,bytes.data()+offset,
                 static_cast<DWORD>(bytes.size()-offset),&got,nullptr) ||
       !got || got>bytes.size()-offset)return false;
    offset+=got;
  }
  result=std::move(bytes);
  return true;
}
bool owner_grant_matches(std::string_view raw,std::string_view encoded,
    std::span<const std::uint8_t,32> key,std::string_view device,
    std::string_view project,const NativeJournalReservationCandidate& candidate) {
  std::array<std::uint8_t,64> sig{};
  NativeOwnerEnrollmentGrant parsed{};
  if(!decode_native_pair_signature(encoded,sig) ||
     !verify_native_owner_enrollment(
         {reinterpret_cast<const std::uint8_t*>(raw.data()),raw.size()},
         sig,key,parsed))return false;
  FILETIME ft{};
  GetSystemTimeAsFileTime(&ft);
  ULARGE_INTEGER ticks{};
  ticks.LowPart=ft.dwLowDateTime;ticks.HighPart=ft.dwHighDateTime;
  constexpr std::uint64_t epoch=116444736000000000ULL;
  if(ticks.QuadPart<epoch)return false;
  const auto now=(ticks.QuadPart-epoch)/10000000ULL;
  return native_owner_enrollment_matches(parsed,device,project,
      candidate.sequence,candidate.revision,now) &&
      matches_elevated_native_owner_token(
          std::wstring(parsed.owner_sid.begin(),parsed.owner_sid.end()));
}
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
void NativeUpdateDirectoryLock::clear_stage_custody() noexcept {
  // Children close before parents; invalidation never unlinks stage data.
  for(auto it=stage_custody_.rbegin();it!=stage_custody_.rend();++it) {
    if(*it!=INVALID_HANDLE_VALUE) {
      if(!CloseHandle(*it))release_ok_=false;
      *it=INVALID_HANDLE_VALUE;
    }
  }
}
bool NativeUpdateDirectoryLock::release() noexcept {
  clear_stage_custody();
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

NativeJournalSignedCandidateResult
NativeUpdateDirectoryLock::observe_signed_pending_stage(
    std::span<const std::uint8_t,32> owner_public_key) noexcept {
  using R=NativeJournalSignedCandidateResult;
  clear_stage_custody();
  try {
    if(!owned_ || !release_ok_ || !journal_started_ || journal_terminal_ ||
       pending_bytes_.empty())return R::no_eligible_pending_candidate;
    NativeJournalLedgerObservation ledger{};
    if(!validate_native_journal_canonical_state(pending_bytes_,ledger))
      return R::no_eligible_pending_candidate;
    return observe_signed_stage_for_ledger(pending_bytes_,ledger,owner_public_key);
  } catch (...) {return R::signature_manifest_or_file_mismatch;}
}

NativeJournalSignedCandidateResult
NativeUpdateDirectoryLock::observe_signed_reservation(
    std::string_view expected_ready,std::string_view device,
    std::string_view project,const NativeJournalReservationCandidate& candidate,
    std::span<const std::uint8_t,32> owner_public_key) noexcept {
  using R=NativeJournalSignedCandidateResult;
  clear_stage_custody();
  try {
    if(!owned_ || !release_ok_ || journal_started_ || journal_terminal_)
      return R::no_eligible_pending_candidate;
    std::string row;
    if(!plan_native_journal_reservation(expected_ready,device,project,candidate,row))
      return R::no_eligible_pending_candidate;
    std::string combined(expected_ready);
    combined+=row;
    NativeJournalLedgerObservation ledger{};
    if(!validate_native_journal_canonical_state(combined,ledger))
      return R::no_eligible_pending_candidate;
    return observe_signed_stage_for_ledger(expected_ready,ledger,owner_public_key);
  } catch (...) {return R::signature_manifest_or_file_mismatch;}
}

bool NativeUpdateDirectoryLock::observe_owner_signed_reservation(
    std::string_view expected_ready,std::string_view device,
    std::string_view project,const NativeJournalReservationCandidate& candidate,
    std::span<const std::uint8_t,32> owner_public_key) noexcept {
  const auto reject=[&]() noexcept {clear_stage_custody();return false;};
  try {
    if(observe_signed_reservation(expected_ready,device,project,candidate,
          owner_public_key)!=
       NativeJournalSignedCandidateResult::matched_signature_and_open_component_bytes_only)
      return reject();
    constexpr std::wstring_view suffix=L"\\KMJ\\kmj-supervisor-v2.exe";
    std::wstring root=fixed_native_service_image_path();
    if(root.size()<=suffix.size() || !root.ends_with(suffix))return reject();
    root.resize(root.size()-suffix.size());
    root+=L"\\KMJ-CodeBridge-SignedUpdate";
    BY_HANDLE_FILE_INFORMATION root_info{};
    if(!owned_ || !release_ok_ || !trusted_directory(root_,true) ||
       !trusted_directory(lock_,false) || !held_path(root_,root) ||
       !held_path(lock_,root+L"\\update-transaction.lock") ||
       !GetFileInformationByHandle(root_,&root_info))return reject();
    // Exact candidate slot, not a mutable root-level shared grant.
    const auto slot_path=root+L"\\stages\\"+std::wstring(
        candidate.native_pair_slot.begin(),candidate.native_pair_slot.end());
    if(!stage_object_trusted(stage_custody_[1],slot_path,
          root_info.dwVolumeSerialNumber,true))return reject();
    const auto grant_path=slot_path+L"\\owner-enrollment.json";
    const auto signature_path=slot_path+L"\\owner-enrollment.sig";
    StageHandle grant,signature;
    const auto open=[&](StageHandle& file,const std::wstring& path) {
      file.h=CreateFileW(path.c_str(),
          READ_CONTROL|FILE_READ_ATTRIBUTES|FILE_READ_DATA,
          FILE_SHARE_READ,nullptr,OPEN_EXISTING,FILE_FLAG_OPEN_REPARSE_POINT,nullptr);
      return stage_object_trusted(file.h,path,root_info.dwVolumeSerialNumber,false);
    };
    if(!open(grant,grant_path) || !open(signature,signature_path))return reject();
    std::string raw,encoded;
    if(!read_stage_small(grant.h,2048,raw) ||
       !read_stage_small(signature.h,86,encoded) ||
       !owner_grant_matches(raw,encoded,owner_public_key,device,project,candidate) ||
       !stage_object_trusted(stage_custody_[1],slot_path,
           root_info.dwVolumeSerialNumber,true) ||
       !stage_object_trusted(grant.h,grant_path,root_info.dwVolumeSerialNumber,false) ||
       !stage_object_trusted(signature.h,signature_path,root_info.dwVolumeSerialNumber,false) ||
       !trusted_directory(root_,true) || !trusted_directory(lock_,false) ||
       !held_path(root_,root) || !held_path(lock_,root+L"\\update-transaction.lock"))
      return reject();
    stage_custody_[8]=grant.take();
    stage_custody_[9]=signature.take();
    // Grant + local token + held stage only, no verified running health,
    // drain receipt, durable reservation, or SCM activation authority.
    return true;
  } catch (...) {return reject();}
}

NativeServiceProvisionResult
NativeUpdateDirectoryLock::provision_owner_admitted_dormant_service(
    std::string_view expected_ready,std::string_view device,
    std::string_view project,const NativeJournalReservationCandidate& candidate,
    std::span<const std::uint8_t,32> owner_public_key) noexcept {
  using R=NativeServiceProvisionResult;
  bool intent_created=false;
  const auto failed=[&]() noexcept {
    if(intent_created) {
      retain_for_recovery();
      return R::rollback_required;
    }
    return R::admission_unverified;
  };
  try {
    // No bootstrap or stale READY preimage, and no existing native service
    // modification. The legacy scheduled supervisor is not touched.
    std::string before;
    NativeJournalLedgerObservation ledger{};
    if(!read_protected_ready_journal(before,ledger) || before!=expected_ready ||
       ledger.device!=device || ledger.project!=project ||
       !ledger.active_native_pair_manifest_sha256.empty() ||
       !observe_owner_signed_reservation(before,device,project,candidate,
           owner_public_key))return R::admission_unverified;
    const auto existing=observe_native_service_removal();
    if(existing==NativeServiceRemovalState::still_present)return R::already_present;
    if(existing!=NativeServiceRemovalState::absent_read_only)
      return R::access_denied_or_unavailable;
    // Re-verify the exact held signed bytes and grant. These handles are
    // private to the lock and cannot be supplied by a caller.
    std::string raw,encoded,grant_raw,grant_encoded;
    std::array<std::uint8_t,64> sig{},grant_sig{};
    ParsedNativePairManifest manifest{};
    NativeOwnerEnrollmentGrant grant{};
    if(!release_ok_ || !read_stage_small(stage_custody_[3],16384,raw) ||
       !read_stage_small(stage_custody_[4],86,encoded) ||
       !read_stage_small(stage_custody_[8],2048,grant_raw) ||
       !read_stage_small(stage_custody_[9],86,grant_encoded) ||
       !decode_native_pair_signature(encoded,sig) ||
       !decode_native_pair_signature(grant_encoded,grant_sig) ||
       !NativeSignedPairVerifier::verify(
          {reinterpret_cast<const std::uint8_t*>(raw.data()),raw.size()},
          sig,owner_public_key,manifest) ||
       !verify_native_owner_enrollment(
          {reinterpret_cast<const std::uint8_t*>(grant_raw.data()),grant_raw.size()},
          grant_sig,owner_public_key,grant) ||
       !owner_grant_matches(grant_raw,grant_encoded,owner_public_key,
          device,project,candidate) ||
       manifest.sequence!=candidate.sequence || manifest.revision!=candidate.revision ||
       observe_native_pair_open_handles(manifest,
          {stage_custody_[5],stage_custody_[6],stage_custody_[7]})!=
            NativePairBytesObservation::bytes_match_only)
      return R::admission_unverified;
    // Registration itself holds and rehashes BOTH installed executables
    // across SCM creation/readback; authority never leaves this call.
    const std::wstring owner(grant.owner_sid.begin(),grant.owner_sid.end());
    TrustedNativeInstallAuthority authority(
        manifest.supervisor_exe,manifest.owner_control_exe,owner);
    // Write-ahead *installation intent*, separate from the actual update
    // journal. Dormant registration does not prove a drained legacy runtime.
    // Do not consume its sequence or advance the running release here.
    std::string reservation;
    if(!plan_native_journal_reservation(before,device,project,candidate,reservation))
      return failed();
    const std::string intent=before+reservation;
    if(intent.empty() || intent.size()>1024*1024)return failed();
    constexpr std::wstring_view suffix=L"\\KMJ\\kmj-supervisor-v2.exe";
    auto root=fixed_native_service_image_path();
    if(root.size()<=suffix.size() || !root.ends_with(suffix))return failed();
    root.resize(root.size()-suffix.size());
    root+=L"\\KMJ-CodeBridge-SignedUpdate";
    const auto slot=root+L"\\stages\\"+std::wstring(
        candidate.native_pair_slot.begin(),candidate.native_pair_slot.end());
    const auto filename=slot+L"\\dormant-install-intent.jsonl";
    BY_HANDLE_FILE_INFORMATION info{};
    const auto trusted=[&]() {
      return owned_ && release_ok_ && trusted_directory(root_,true) &&
          trusted_directory(lock_,false) && held_path(root_,root) &&
          held_path(lock_,root+L"\\update-transaction.lock") &&
          GetFileInformationByHandle(root_,&info) &&
          stage_object_trusted(stage_custody_[1],slot,info.dwVolumeSerialNumber,true);
    };
    if(!trusted())return failed();
    PSECURITY_DESCRIPTOR sd=nullptr;
    if(!ConvertStringSecurityDescriptorToSecurityDescriptorW(
        L"O:BAG:BAD:P(A;;FA;;;BA)(A;;FA;;;SY)",
        SDDL_REVISION_1,&sd,nullptr))return failed();
    SECURITY_ATTRIBUTES attributes{sizeof(attributes),sd,FALSE};
    StageHandle intent_file;
    intent_file.h=CreateFileW(filename.c_str(),GENERIC_READ|GENERIC_WRITE|READ_CONTROL,
        0,&attributes,CREATE_NEW,FILE_FLAG_OPEN_REPARSE_POINT|
        FILE_FLAG_WRITE_THROUGH,nullptr);
    LocalFree(sd);
    if(intent_file.h==INVALID_HANDLE_VALUE) {
      // An existing intent is not retry permission. Preserve evidence.
      retain_for_recovery();
      return R::rollback_required;
    }
    intent_created=true;
    DWORD written=0;
    std::string back,unchanged;
    NativeJournalLedgerObservation rechecked{};
    if(!stage_object_trusted(intent_file.h,filename,info.dwVolumeSerialNumber,false) ||
       !WriteFile(intent_file.h,intent.data(),static_cast<DWORD>(intent.size()),
          &written,nullptr) || written!=intent.size() ||
       !FlushFileBuffers(intent_file.h) ||
       !read_stage_small(intent_file.h,1024*1024,back) || back!=intent ||
       !stage_object_trusted(intent_file.h,filename,info.dwVolumeSerialNumber,false) ||
       !trusted() || !read_protected_ready_journal(unchanged,rechecked) ||
       unchanged!=before || !owner_grant_matches(grant_raw,grant_encoded,
          owner_public_key,device,project,candidate))
      return failed();
    // Keep the write-ahead evidence pinned until both fixed images and SCM
    // registration have been read back. Never remove the intent automatically.
    const auto images=install_native_images_create_only(
        authority,stage_custody_[6],stage_custody_[7]);
    if(images!=NativeImageInstallResult::installed_bytes_verified)return failed();
    const auto result=provision_native_service(authority,owner);
    if(result!=R::registration_verified_not_started || !trusted() ||
       !read_stage_small(intent_file.h,1024*1024,back) || back!=intent ||
       !CloseHandle(intent_file.take()))return failed();
    return result;
  } catch (...) {return failed();}
}

NativeServiceProvisionResult
NativeUpdateDirectoryLock::provision_first_signed_dormant_service(
    std::string_view device,std::string_view project,
    const NativeJournalReservationCandidate& candidate,
    std::span<const std::uint8_t,32> owner_public_key,
    std::string_view owner_grant,
    std::string_view detached_grant_signature) noexcept {
  using R=NativeServiceProvisionResult;
  bool mutated=false;
  const auto fail=[&]() noexcept {
    if(mutated) {
      retain_for_recovery();
      return R::rollback_required;
    }
    clear_stage_custody();
    return R::admission_unverified;
  };
  try {
    if(!owned_ || !release_ok_ || journal_started_ || journal_terminal_ ||
       owner_grant.empty() || owner_grant.size()>2048 ||
       detached_grant_signature.size()!=86 ||
       !owner_grant_matches(owner_grant,detached_grant_signature,
                            owner_public_key,device,project,candidate) ||
       !observe_signed_initial_stage(device,project,candidate,owner_public_key))
      return fail();
    const auto existing=observe_native_service_removal();
    if(existing==NativeServiceRemovalState::still_present)
      return R::already_present;
    if(existing!=NativeServiceRemovalState::absent_read_only)
      return R::access_denied_or_unavailable;

    std::string raw,encoded;
    std::array<std::uint8_t,64> sig{};
    ParsedNativePairManifest signed_pair{};
    if(!read_stage_small(stage_custody_[3],16384,raw) ||
       !read_stage_small(stage_custody_[4],86,encoded) ||
       !decode_native_pair_signature(encoded,sig) ||
       !NativeSignedPairVerifier::verify(
           {reinterpret_cast<const std::uint8_t*>(raw.data()),raw.size()},
           sig,owner_public_key,signed_pair) ||
       signed_pair.sequence!=candidate.sequence ||
       signed_pair.revision!=candidate.revision ||
       observe_native_pair_open_handles(signed_pair,
           {stage_custody_[5],stage_custody_[6],stage_custody_[7]}) !=
           NativePairBytesObservation::bytes_match_only)
      return fail();
    std::string genesis;
    if(!plan_native_journal_initial_ready(
          device,project,candidate,genesis))return fail();

    constexpr std::wstring_view suffix=L"\\KMJ\\kmj-supervisor-v2.exe";
    std::wstring root=fixed_native_service_image_path();
    if(root.size()<=suffix.size() || !root.ends_with(suffix))return fail();
    root.resize(root.size()-suffix.size());
    root+=L"\\KMJ-CodeBridge-SignedUpdate";
    const auto lock_path=root+L"\\update-transaction.lock";
    const auto slot=root+L"\\stages\\"+std::wstring(
        candidate.native_pair_slot.begin(),candidate.native_pair_slot.end());
    BY_HANDLE_FILE_INFORMATION volume_info{};
    const auto trusted=[&]() {
      return owned_ && release_ok_ && trusted_directory(root_,true) &&
          trusted_directory(lock_,false) && held_path(root_,root) &&
          held_path(lock_,lock_path) &&
          GetFileInformationByHandle(root_,&volume_info) &&
          stage_object_trusted(stage_custody_[1],slot,
                               volume_info.dwVolumeSerialNumber,true);
    };
    if(!trusted())return fail();
    // Grant is never loaded from an arbitrary path. It is signed on Elite,
    // matches the in-process elevated owner SID, and is materialized only
    // inside the exact already-held signed pair slot as protected CREATE_NEW.
    const auto write_grant=[&](const std::wstring& path,std::string_view bytes) {
      if(!trusted() || bytes.empty() || bytes.size()>2048)return false;
      PSECURITY_DESCRIPTOR sd=nullptr;
      if(!ConvertStringSecurityDescriptorToSecurityDescriptorW(
          L"O:BAG:BAD:P(A;;FA;;;BA)(A;;FA;;;SY)",
          SDDL_REVISION_1,&sd,nullptr))return false;
      SECURITY_ATTRIBUTES sa{sizeof(sa),sd,FALSE};
      StageHandle out;
      out.h=CreateFileW(path.c_str(),GENERIC_READ|GENERIC_WRITE|READ_CONTROL,
          0,&sa,CREATE_NEW,FILE_FLAG_OPEN_REPARSE_POINT|
          FILE_FLAG_WRITE_THROUGH,nullptr);
      LocalFree(sd);
      if(out.h==INVALID_HANDLE_VALUE)return false;
      mutated=true;
      DWORD written=0;
      std::string observed;
      if(!stage_object_trusted(out.h,path,volume_info.dwVolumeSerialNumber,false) ||
         !WriteFile(out.h,bytes.data(),static_cast<DWORD>(bytes.size()),&written,nullptr) ||
         written!=bytes.size() || !FlushFileBuffers(out.h) ||
         !read_stage_small(out.h,2048,observed) ||
         observed!=bytes ||
         !stage_object_trusted(out.h,path,volume_info.dwVolumeSerialNumber,false) ||
         !trusted())return false;
      return CloseHandle(out.take())!=FALSE;
    };
    const auto grant_path=slot+L"\\owner-enrollment.json";
    const auto signature_path=slot+L"\\owner-enrollment.sig";
    if(!write_grant(grant_path,owner_grant) ||
       !write_grant(signature_path,detached_grant_signature))
      return fail();
    // Pin the exact grant files against replacement for the duration of
    // journal creation and SCM registration.
    const auto open_grant=[&](std::size_t index,const std::wstring& path,
                              std::string_view expected) {
      StageHandle pinned;
      pinned.h=CreateFileW(path.c_str(),
          READ_CONTROL|FILE_READ_ATTRIBUTES|FILE_READ_DATA,
          FILE_SHARE_READ,nullptr,OPEN_EXISTING,FILE_FLAG_OPEN_REPARSE_POINT,nullptr);
      std::string actual;
      if(!trusted() ||
         !stage_object_trusted(pinned.h,path,
                              volume_info.dwVolumeSerialNumber,false) ||
         !read_stage_small(pinned.h,2048,actual) || actual!=expected)
        return false;
      stage_custody_[index]=pinned.take();
      return true;
    };
    if(!open_grant(8,grant_path,owner_grant) ||
       !open_grant(9,signature_path,detached_grant_signature))
      return fail();
    // Admission cannot be replayed after expiry or a token change.
    if(!owner_grant_matches(owner_grant,detached_grant_signature,
                            owner_public_key,device,project,candidate) ||
       !trusted() ||
       observe_native_service_removal()!=NativeServiceRemovalState::absent_read_only)
      return fail();
    // The signed first genesis must be written once, durably and read back
    // BEFORE mutating fixed Program Files or SCM state.
    if(create_initial_journal_under_lock(root,genesis)!=
       NativeJournalAppendResult::flushed_readback_matches)
      return fail();
    mutated=true;
    // The service remains demand-start and is NOT activated here.
    NativeOwnerEnrollmentGrant enrolled{};
    std::array<std::uint8_t,64> grant_sig{};
    if(!decode_native_pair_signature(detached_grant_signature,grant_sig) ||
       !verify_native_owner_enrollment(
         {reinterpret_cast<const std::uint8_t*>(owner_grant.data()),
          owner_grant.size()},grant_sig,owner_public_key,enrolled) ||
       !owner_grant_matches(owner_grant,detached_grant_signature,
                            owner_public_key,device,project,candidate))
      return fail();
    const std::wstring owner(enrolled.owner_sid.begin(),enrolled.owner_sid.end());
    TrustedNativeInstallAuthority authority(
        signed_pair.supervisor_exe,signed_pair.owner_control_exe,owner);
    if(install_native_images_create_only(
          authority,stage_custody_[6],stage_custody_[7])!=
       NativeImageInstallResult::installed_bytes_verified)
      return fail();
    const auto provisioned=provision_native_service(authority,owner);
    if(provisioned!=R::registration_verified_not_started)return fail();
    // The pinned grant and signed pair are retained until the caller
    // explicitly releases the completed protection fence.
    return R::registration_verified_not_started;
  } catch (...) {return fail();}
}

bool NativeUpdateDirectoryLock::stage_owner_signed_reservation(
    std::string_view expected_ready,std::string_view device,
    std::string_view project,const NativeJournalReservationCandidate& candidate,
    std::span<const std::uint8_t,32> owner_public_key,
    std::string_view grant,std::string_view detached_signature) noexcept {
  bool created=false;
  const auto reject=[&]() noexcept {
    if(created)retain_for_recovery();
    else clear_stage_custody();
    return false;
  };
  try {
    // Validate and privately copy inputs before touching any file.
    if(grant.empty() || grant.size()>2048 || detached_signature.size()!=86)
      return reject();
    const std::string raw(grant),encoded(detached_signature);
    if(!owner_grant_matches(raw,encoded,owner_public_key,device,project,candidate) ||
       observe_signed_reservation(expected_ready,device,project,candidate,
           owner_public_key)!=
           NativeJournalSignedCandidateResult::matched_signature_and_open_component_bytes_only)
      return reject();
    constexpr std::wstring_view suffix=L"\\KMJ\\kmj-supervisor-v2.exe";
    std::wstring root=fixed_native_service_image_path();
    if(root.size()<=suffix.size() || !root.ends_with(suffix))return reject();
    root.resize(root.size()-suffix.size());
    root+=L"\\KMJ-CodeBridge-SignedUpdate";
    const auto slot=root+L"\\stages\\"+std::wstring(
        candidate.native_pair_slot.begin(),candidate.native_pair_slot.end());
    BY_HANDLE_FILE_INFORMATION info{};
    const auto trusted=[&]() {
      return owned_ && release_ok_ && trusted_directory(root_,true) &&
          trusted_directory(lock_,false) && held_path(root_,root) &&
          held_path(lock_,root+L"\\update-transaction.lock") &&
          GetFileInformationByHandle(root_,&info) &&
          stage_object_trusted(stage_custody_[1],slot,info.dwVolumeSerialNumber,true);
    };
    if(!trusted())return reject();
    // Fresh per-release stage only. Neither existing files nor partial
    // grants are overwritten, renamed, deleted or automatically repaired.
    const auto write_new=[&](const std::wstring& path,const std::string& data) {
      if(!trusted())return false;
      PSECURITY_DESCRIPTOR sd=nullptr;
      if(!ConvertStringSecurityDescriptorToSecurityDescriptorW(
          L"O:BAG:BAD:P(A;;FA;;;BA)(A;;FA;;;SY)",SDDL_REVISION_1,
          &sd,nullptr))return false;
      SECURITY_ATTRIBUTES attributes{sizeof(attributes),sd,FALSE};
      StageHandle f;
      f.h=CreateFileW(path.c_str(),GENERIC_READ|GENERIC_WRITE|READ_CONTROL,
          0,&attributes,CREATE_NEW,FILE_FLAG_OPEN_REPARSE_POINT|
          FILE_FLAG_WRITE_THROUGH,nullptr);
      LocalFree(sd);
      if(f.h==INVALID_HANDLE_VALUE)return false;
      created=true;
      DWORD written=0;
      std::string back;
      if(!stage_object_trusted(f.h,path,info.dwVolumeSerialNumber,false) ||
         !WriteFile(f.h,data.data(),static_cast<DWORD>(data.size()),&written,nullptr) ||
         written!=data.size() || !FlushFileBuffers(f.h) ||
         !read_stage_small(f.h,2048,back) || back!=data ||
         !stage_object_trusted(f.h,path,info.dwVolumeSerialNumber,false) ||
         !trusted())return false;
      return CloseHandle(f.take())!=FALSE;
    };
    if(!write_new(slot+L"\\owner-enrollment.json",raw) ||
       !write_new(slot+L"\\owner-enrollment.sig",encoded))
      return reject();
    // Reopen both fixed files through the full signed admission gate;
    // verification retains the stage and grant handles until invalidated.
    if(!observe_owner_signed_reservation(expected_ready,device,project,
         candidate,owner_public_key))return reject();
    return true;
  } catch (...) {return reject();}
}

bool NativeUpdateDirectoryLock::observe_signed_initial_stage(
    std::string_view device,std::string_view project,
    const NativeJournalReservationCandidate& candidate,
    std::span<const std::uint8_t,32> owner_public_key) noexcept {
  clear_stage_custody();
  try {
    if(!owned_ || !release_ok_ || journal_started_ || journal_terminal_)
      return false;
    std::string genesis;
    NativeJournalLedgerObservation ledger{};
    return plan_native_journal_initial_ready(
          device,project,candidate,genesis) &&
        validate_native_journal_canonical_state(genesis,ledger) &&
        ledger.state==NativeJournalState::ready && ledger.records==1 &&
        observe_signed_stage_for_ledger("",ledger,owner_public_key)==
          NativeJournalSignedCandidateResult::matched_signature_and_open_component_bytes_only;
  } catch (...) {
    clear_stage_custody();
    return false;
  }
}

NativeJournalSignedCandidateResult
NativeUpdateDirectoryLock::observe_signed_stage_for_ledger(
    std::string_view expected_disk_journal,
    const NativeJournalLedgerObservation& ledger,
    std::span<const std::uint8_t,32> owner_public_key) noexcept {
  using R=NativeJournalSignedCandidateResult;
  try {
    const bool first_install=expected_disk_journal.empty();
    if(!owned_ || !release_ok_ || !ledger.canonical_state_transitions_verified ||
       (first_install ?
          (ledger.state!=NativeJournalState::ready || ledger.records!=1 ||
           ledger.active_native_pair_slot.empty() ||
           ledger.active_native_runtime_slot.empty()) :
          (ledger.state!=NativeJournalState::pending ||
           ledger.candidate_native_pair_slot.empty())))
      return R::no_eligible_pending_candidate;
    constexpr std::wstring_view suffix=L"\\KMJ\\kmj-supervisor-v2.exe";
    std::wstring root=fixed_native_service_image_path();
    if(root.size()<=suffix.size() || !root.ends_with(suffix))
      return R::signature_manifest_or_file_mismatch;
    root.resize(root.size()-suffix.size());
    root+=L"\\KMJ-CodeBridge-SignedUpdate";
    const auto trusted_lock=[&]() {
      return owned_ && release_ok_ && trusted_directory(root_,true) &&
          trusted_directory(lock_,false) && held_path(root_,root) &&
          held_path(lock_,root+L"\\update-transaction.lock");
    };
    BY_HANDLE_FILE_INFORMATION root_info{};
    if(!trusted_lock() || !GetFileInformationByHandle(root_,&root_info))
      return R::signature_manifest_or_file_mismatch;
    const DWORD volume=root_info.dwVolumeSerialNumber;
    const auto journal_path=root+L"\\update-journal.jsonl";
    const auto stages_path=root+L"\\stages";
    const auto& pair_slot=first_install ?
        ledger.active_native_pair_slot : ledger.candidate_native_pair_slot;
    const auto& runtime_slot=first_install ?
        ledger.active_native_runtime_slot : ledger.candidate_native_runtime_slot;
    const auto slot_path=stages_path+L"\\"+std::wstring(
        pair_slot.begin(),pair_slot.end());
    const auto runtime_slot_path=stages_path+L"\\"+std::wstring(
        runtime_slot.begin(),runtime_slot.end());
    const auto open=[&](StageHandle& handle,const std::wstring& name,
                        bool directory) {
      handle.h=CreateFileW(name.c_str(),
          READ_CONTROL|FILE_READ_ATTRIBUTES|(directory?0:FILE_READ_DATA),
          FILE_SHARE_READ,nullptr,OPEN_EXISTING,
          directory?kOpenDirectory:FILE_FLAG_OPEN_REPARSE_POINT,nullptr);
      return stage_object_trusted(handle.h,name,volume,directory);
    };
    StageHandle journal,stages,slot,runtime_slot,manifest,signature,archive,supervisor,control,release_manifest,release_signature;
    const auto manifest_path=slot_path+L"\\native-pair.json";
    const auto signature_path=slot_path+L"\\native-pair.sig";
    const auto archive_path=slot_path+L"\\runtime-archive.bin";
    const auto supervisor_path=slot_path+L"\\kmj-supervisor-v2.exe";
    const auto control_path=slot_path+L"\\kmj-supervisorctl.exe";
    const auto release_path=slot_path+L"\\release-manifest.json";
    const auto release_sig_path=slot_path+L"\\release-manifest.sig";
    if(first_install) {
      // A symlink, directory, unreadable path or existing file at the
      // canonical location is NOT a new installation. Never overwrite it.
      if(GetFileAttributesW(journal_path.c_str())!=INVALID_FILE_ATTRIBUTES ||
         GetLastError()!=ERROR_FILE_NOT_FOUND)
        return R::signature_manifest_or_file_mismatch;
    } else if(!open(journal,journal_path,false)) {
      return R::signature_manifest_or_file_mismatch;
    }
    if(!open(stages,stages_path,true) ||
       !open(slot,slot_path,true) || !open(runtime_slot,runtime_slot_path,true) ||
       !open(manifest,manifest_path,false) ||
       !open(signature,signature_path,false) ||
       !open(archive,archive_path,false) ||
       !open(supervisor,supervisor_path,false) ||
       !open(control,control_path,false) ||
       !open(release_manifest,release_path,false) ||
       !open(release_signature,release_sig_path,false))
      return R::signature_manifest_or_file_mismatch;
    // Different stage names must resolve to independently held directory IDs.
    BY_HANDLE_FILE_INFORMATION native_info{},runtime_info{};
    if(!GetFileInformationByHandle(slot.h,&native_info) ||
       !GetFileInformationByHandle(runtime_slot.h,&runtime_info) ||
       (native_info.nFileIndexHigh==runtime_info.nFileIndexHigh &&
        native_info.nFileIndexLow==runtime_info.nFileIndexLow))
      return R::signature_manifest_or_file_mismatch;
    std::string journal_bytes,raw,encoded;
    std::array<std::uint8_t,64> sig{};
    if((!first_install &&
        (!read_stage_small(journal.h,1024*1024,journal_bytes) ||
         journal_bytes!=expected_disk_journal)) ||
       !read_stage_small(manifest.h,16384,raw) ||
       !read_stage_small(signature.h,86,encoded) ||
       !decode_native_pair_signature(encoded,sig))
      return R::signature_manifest_or_file_mismatch;
    std::string release_raw,release_encoded;
    ParsedNativePairManifest parsed_pair{};
    if(!parse_canonical_native_pair(
          {reinterpret_cast<const std::uint8_t*>(raw.data()),raw.size()},parsed_pair) ||
       !read_stage_small(release_manifest.h,65536,release_raw) ||
       !read_stage_small(release_signature.h,86,release_encoded) ||
       !observe_native_retained_runtime_manifest(
          first_install ? ledger.active_runtime_manifest_sha256 :
              ledger.candidate_manifest_sha256,
          {reinterpret_cast<const std::uint8_t*>(release_raw.data()),release_raw.size()},
          release_encoded,owner_public_key,parsed_pair))
      return R::signature_manifest_or_file_mismatch;
    // Only a canonical first READY can create this local comparison view.
    // The stage signatures MUST still match every proposed native digest.
    NativeJournalLedgerObservation pending_proof=ledger;
    if(first_install) {
      pending_proof.state=NativeJournalState::pending;
      pending_proof.candidate_sequence=ledger.active_sequence;
      pending_proof.candidate_revision=ledger.active_revision;
      pending_proof.candidate_native_pair_manifest_sha256=
          ledger.active_native_pair_manifest_sha256;
      pending_proof.candidate_archive_sha256=ledger.active_archive_sha256;
      pending_proof.candidate_manifest_sha256=ledger.active_runtime_manifest_sha256;
      pending_proof.candidate_archive_bytes=ledger.active_archive_bytes;
      pending_proof.candidate_native_pair_slot=ledger.active_native_pair_slot;
      pending_proof.candidate_native_runtime_slot=ledger.active_native_runtime_slot;
    }
    const auto observed=observe_native_signed_pending_candidate(pending_proof,
        {reinterpret_cast<const std::uint8_t*>(raw.data()),raw.size()},
        sig,owner_public_key,{archive.h,supervisor.h,control.h});
    // Recheck the actual held objects and exact journal after hashing; no
    // path re-open or filename-only evidence is accepted as custody.
    if(observed!=R::matched_signature_and_open_component_bytes_only ||
       !trusted_lock() ||
       (first_install ?
          (GetFileAttributesW(journal_path.c_str())!=INVALID_FILE_ATTRIBUTES ||
           GetLastError()!=ERROR_FILE_NOT_FOUND) :
          !stage_object_trusted(journal.h,journal_path,volume,false)) ||
       !stage_object_trusted(stages.h,stages_path,volume,true) ||
       !stage_object_trusted(slot.h,slot_path,volume,true) ||
       !stage_object_trusted(runtime_slot.h,runtime_slot_path,volume,true) ||
       !stage_object_trusted(manifest.h,manifest_path,volume,false) ||
       !stage_object_trusted(signature.h,signature_path,volume,false) ||
       !stage_object_trusted(archive.h,archive_path,volume,false) ||
       !stage_object_trusted(supervisor.h,supervisor_path,volume,false) ||
       !stage_object_trusted(control.h,control_path,volume,false) ||
       !stage_object_trusted(release_manifest.h,release_path,volume,false) ||
       !stage_object_trusted(release_signature.h,release_sig_path,volume,false) ||
       (!first_install &&
        (!read_stage_small(journal.h,1024*1024,journal_bytes) ||
         journal_bytes!=expected_disk_journal)))
      return R::signature_manifest_or_file_mismatch;
    // Release the read-only journal handle so a later exclusive writer can
    // compare its exact preimage, but preserve every signed stage object.
    // Runtime directory identity alone is not a verified extracted tree.
    stage_custody_={stages.take(),slot.take(),runtime_slot.take(),
        manifest.take(),signature.take(),archive.take(),
        supervisor.take(),control.take(),INVALID_HANDLE_VALUE,
        INVALID_HANDLE_VALUE,release_manifest.take(),release_signature.take()};
    return observed;
  } catch (...) {return R::signature_manifest_or_file_mismatch;}
}

bool NativeUpdateDirectoryLock::read_protected_ready_journal(
    std::string& bytes, NativeJournalLedgerObservation& ledger) noexcept {
  bytes.clear();
  ledger={};
  try {
    constexpr std::wstring_view suffix=L"\\KMJ\\kmj-supervisor-v2.exe";
    std::wstring root=fixed_native_service_image_path();
    if(root.size()<=suffix.size() || !root.ends_with(suffix))return false;
    root.resize(root.size()-suffix.size());
    root+=L"\\KMJ-CodeBridge-SignedUpdate";
    return read_ready_journal_under_lock(root,bytes,ledger);
  } catch (...) { return false; }
}

bool NativeUpdateDirectoryLock::read_ready_journal_under_lock(
    std::wstring_view root_path,std::string& bytes,
    NativeJournalLedgerObservation& ledger) noexcept {
  bytes.clear();
  ledger={};
  try {
    const std::wstring root(root_path);
    const auto path=root+L"\\update-journal.jsonl";
    const auto lock_path=root+L"\\update-transaction.lock";
    const auto trusted=[&]() {
      return owned_ && release_ok_ && !journal_started_ &&
          !journal_terminal_ && trusted_directory(root_,true) &&
          trusted_directory(lock_,false) && held_path(root_,root) &&
          held_path(lock_,lock_path);
    };
    BY_HANDLE_FILE_INFORMATION parent{};
    if(!trusted() || !GetFileInformationByHandle(root_,&parent))return false;
    StageHandle journal;
    journal.h=CreateFileW(path.c_str(),
        READ_CONTROL|FILE_READ_ATTRIBUTES|FILE_READ_DATA,FILE_SHARE_READ,
        nullptr,OPEN_EXISTING,FILE_FLAG_OPEN_REPARSE_POINT,nullptr);
    if(!stage_object_trusted(journal.h,path,parent.dwVolumeSerialNumber,false))
      return false;
    std::string first,second;
    NativeJournalLedgerObservation parsed{};
    if(!read_stage_small(journal.h,1024*1024,first) ||
       !validate_native_journal_canonical_state(first,parsed) ||
       parsed.state!=NativeJournalState::ready ||
       !stage_object_trusted(journal.h,path,parent.dwVolumeSerialNumber,false) ||
       !read_stage_small(journal.h,1024*1024,second) || first!=second ||
       !stage_object_trusted(journal.h,path,parent.dwVolumeSerialNumber,false) ||
       !trusted())return false;
    if(!CloseHandle(journal.take())) {
      release_ok_=false;
      return false;
    }
    // Only canonical bytes observed under this lock. No claim of durable
    // flush, signed active identity, owner admission or activation.
    ledger=std::move(parsed);
    bytes=std::move(first);
    return true;
  } catch (...) {
    bytes.clear();
    ledger={};
    return false;
  }
}

bool NativeUpdateDirectoryLock::observe_installed_active_pair(
    std::span<const std::uint8_t,32> owner_public_key) noexcept {
  try {
    std::string before,after;
    NativeJournalLedgerObservation ledger{},latest{};
    if(!read_protected_ready_journal(before,ledger) ||
       ledger.active_native_pair_slot.empty() ||
       ledger.active_native_runtime_slot.empty() ||
       ledger.active_archive_bytes==0)return false;
    constexpr std::wstring_view suffix=L"\\KMJ\\kmj-supervisor-v2.exe";
    auto root=fixed_native_service_image_path();
    if(root.size()<=suffix.size() || !root.ends_with(suffix))return false;
    root.resize(root.size()-suffix.size());
    root+=L"\\KMJ-CodeBridge-SignedUpdate";
    const auto stages=root+L"\\stages";
    const auto slot=stages+L"\\"+std::wstring(
        ledger.active_native_pair_slot.begin(),ledger.active_native_pair_slot.end());
    BY_HANDLE_FILE_INFORMATION parent{};
    if(!owned_ || !release_ok_ ||
       !GetFileInformationByHandle(root_,&parent))return false;
    const auto runtime_slot=stages+L"\\"+std::wstring(
        ledger.active_native_runtime_slot.begin(),ledger.active_native_runtime_slot.end());
    StageHandle stage_dir,pair_dir,runtime_dir,manifest,signature,archive,supervisor,control,release_manifest,release_signature;
    const auto open=[&](StageHandle& h,const std::wstring& path,bool directory) {
      h.h=CreateFileW(path.c_str(),READ_CONTROL|FILE_READ_ATTRIBUTES|
          (directory?0:FILE_READ_DATA),FILE_SHARE_READ,nullptr,OPEN_EXISTING,
          directory?kOpenDirectory:FILE_FLAG_OPEN_REPARSE_POINT,nullptr);
      return stage_object_trusted(h.h,path,parent.dwVolumeSerialNumber,directory);
    };
    const auto m=slot+L"\\native-pair.json";
    const auto s=slot+L"\\native-pair.sig";
    const auto a=slot+L"\\runtime-archive.bin";
    const auto v=slot+L"\\kmj-supervisor-v2.exe";
    const auto c=slot+L"\\kmj-supervisorctl.exe";
    const auto rm=slot+L"\\release-manifest.json";
    const auto rs=slot+L"\\release-manifest.sig";
    if(!open(stage_dir,stages,true) || !open(pair_dir,slot,true) ||
       !open(runtime_dir,runtime_slot,true) || !open(manifest,m,false) || !open(signature,s,false) ||
       !open(archive,a,false) || !open(supervisor,v,false) ||
       !open(control,c,false) || !open(release_manifest,rm,false) ||
       !open(release_signature,rs,false))return false;
    BY_HANDLE_FILE_INFORMATION pair_info{},runtime_info{};
    if(!GetFileInformationByHandle(pair_dir.h,&pair_info) ||
       !GetFileInformationByHandle(runtime_dir.h,&runtime_info) ||
       (pair_info.nFileIndexHigh==runtime_info.nFileIndexHigh &&
        pair_info.nFileIndexLow==runtime_info.nFileIndexLow))return false;
    std::string raw,encoded;
    std::array<std::uint8_t,64> sig{};
    ParsedNativePairManifest parsed{};
    if(!read_stage_small(manifest.h,16384,raw) ||
       !read_stage_small(signature.h,86,encoded) ||
       !decode_native_pair_signature(encoded,sig))return false;
    const std::span<const std::uint8_t> bytes{
        reinterpret_cast<const std::uint8_t*>(raw.data()),raw.size()};
    if(!NativeSignedPairVerifier::verify(bytes,sig,owner_public_key,parsed) ||
       !matching_native_journal_active_bytes(ledger,parsed,bytes) ||
       parsed.runtime_archive.bytes!=ledger.active_archive_bytes ||
       observe_native_pair_open_handles(parsed,{archive.h,supervisor.h,control.h})!=
          NativePairBytesObservation::bytes_match_only ||
       !observe_installed_native_pair_bytes(parsed))return false;
    std::string release_raw,release_encoded;
    if(!read_stage_small(release_manifest.h,65536,release_raw) ||
       !read_stage_small(release_signature.h,86,release_encoded) ||
       !observe_native_retained_runtime_manifest(
          ledger.active_runtime_manifest_sha256,
          {reinterpret_cast<const std::uint8_t*>(release_raw.data()),release_raw.size()},
          release_encoded,owner_public_key,parsed))return false;
    // Re-observe every held path, ACL and exact READY preimage. No mutable
    // stage selection, process identity, grant or journal-write authority.
    const bool valid=stage_object_trusted(stage_dir.h,stages,parent.dwVolumeSerialNumber,true) &&
       stage_object_trusted(pair_dir.h,slot,parent.dwVolumeSerialNumber,true) &&
       stage_object_trusted(runtime_dir.h,runtime_slot,parent.dwVolumeSerialNumber,true) &&
       stage_object_trusted(manifest.h,m,parent.dwVolumeSerialNumber,false) &&
       stage_object_trusted(signature.h,s,parent.dwVolumeSerialNumber,false) &&
       stage_object_trusted(archive.h,a,parent.dwVolumeSerialNumber,false) &&
       stage_object_trusted(supervisor.h,v,parent.dwVolumeSerialNumber,false) &&
       stage_object_trusted(control.h,c,parent.dwVolumeSerialNumber,false) &&
       stage_object_trusted(release_manifest.h,rm,parent.dwVolumeSerialNumber,false) &&
       stage_object_trusted(release_signature.h,rs,parent.dwVolumeSerialNumber,false) &&
       read_protected_ready_journal(after,latest) && before==after;
    return valid;
  } catch (...) {return false;}
}


NativeJournalAppendResult NativeUpdateDirectoryLock::create_initial_journal_under_lock(
    std::wstring_view root_path,std::string_view signed_genesis) noexcept {
  using R=NativeJournalAppendResult;
  StageHandle journal;
  bool created=false;
  const auto failure=[&]() noexcept {
    if(journal.h!=INVALID_HANDLE_VALUE) {
      if(!CloseHandle(journal.take()))release_ok_=false;
    }
    if(created) {
      retain_for_recovery(); // An ambiguous CREATE_NEW never retries or unlinks.
      return R::recovery_required;
    }
    return R::rejected_before_write;
  };
  try {
    const std::wstring root(root_path);
    const auto lock_path=root+L"\\update-transaction.lock";
    const auto journal_path=root+L"\\update-journal.jsonl";
    NativeJournalLedgerObservation genesis{};
    // Legacy READY or a hash-only native READY cannot mint the first
    // accepted pair. Require the full immutable signed bootstrap identity.
    if(!owned_ || !release_ok_ || journal_started_ || journal_terminal_ ||
       !validate_native_journal_canonical_state(signed_genesis,genesis) ||
       genesis.state!=NativeJournalState::ready ||
       genesis.records!=1 || genesis.active_sequence==0 ||
       genesis.active_native_pair_manifest_sha256.empty() ||
       genesis.active_native_pair_slot.empty() ||
       genesis.active_native_runtime_slot.empty() ||
       genesis.active_archive_sha256.empty() ||
       genesis.active_runtime_manifest_sha256.empty() ||
       genesis.active_archive_bytes==0)
      return R::rejected_before_write;
    BY_HANDLE_FILE_INFORMATION info{};
    const auto trusted=[&]() {
      return owned_ && release_ok_ &&
          trusted_directory(root_,true) &&
          trusted_directory(lock_,false) &&
          held_path(root_,root) && held_path(lock_,lock_path) &&
          GetFileInformationByHandle(root_,&info);
    };
    if(!trusted())return R::rejected_before_write;
    const DWORD attrs=GetFileAttributesW(journal_path.c_str());
    if(attrs!=INVALID_FILE_ATTRIBUTES ||
       GetLastError()!=ERROR_FILE_NOT_FOUND)
      return R::rejected_before_write;
    PSECURITY_DESCRIPTOR sd=nullptr;
    if(!ConvertStringSecurityDescriptorToSecurityDescriptorW(
        L"O:BAG:BAD:P(A;;FA;;;BA)(A;;FA;;;SY)",
        SDDL_REVISION_1,&sd,nullptr))return R::rejected_before_write;
    SECURITY_ATTRIBUTES sa{sizeof(sa),sd,FALSE};
    journal.h=CreateFileW(journal_path.c_str(),
        GENERIC_READ|GENERIC_WRITE|READ_CONTROL,0,&sa,CREATE_NEW,
        FILE_FLAG_OPEN_REPARSE_POINT|FILE_FLAG_WRITE_THROUGH,nullptr);
    LocalFree(sd);
    if(journal.h==INVALID_HANDLE_VALUE)return R::rejected_before_write;
    created=true;
    DWORD written=0;
    std::string readback;
    if(!stage_object_trusted(journal.h,journal_path,
          info.dwVolumeSerialNumber,false) ||
       !trusted() ||
       !WriteFile(journal.h,signed_genesis.data(),
          static_cast<DWORD>(signed_genesis.size()),&written,nullptr) ||
       written!=signed_genesis.size() ||
       !FlushFileBuffers(journal.h) ||
       !read_stage_small(journal.h,1024*1024,readback) ||
       readback!=signed_genesis ||
       !stage_object_trusted(journal.h,journal_path,
          info.dwVolumeSerialNumber,false) || !trusted() ||
       !CloseHandle(journal.take()))
      return failure();
    journal_started_=true;
    journal_terminal_=true;
    return R::flushed_readback_matches;
  } catch (...) {return failure();}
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
    if(!owned_ || !release_ok_ || journal_terminal_)return R::rejected_before_write;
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
    // Defense in depth at the actual storage boundary, including legacy
    // runtime-only rows. A valid PENDING record alone is not enough:
    // reserve enough space/records for either terminal outcome BEFORE
    // changing the durable monotonic sequence or closing the job gate.
    if(prior.state==NativeJournalState::ready) {
      std::string terminal;
      if(!plan_native_journal_finalization(combined,
            NativeJournalFinalization::activated,prior.device,prior.project,
            next.candidate_sequence,next.candidate_revision,terminal) ||
         !plan_native_journal_finalization(combined,
            NativeJournalFinalization::rolled_back,prior.device,prior.project,
            prior.active_sequence,prior.active_revision,terminal))
        return R::rejected_before_write;
    }
    const auto lock_path=root+L"\\update-transaction.lock";
    const auto journal_path=root+L"\\update-journal.jsonl";
    const auto lock_trusted=[&]() {
      return owned_ && release_ok_ && root_!=INVALID_HANDLE_VALUE &&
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
