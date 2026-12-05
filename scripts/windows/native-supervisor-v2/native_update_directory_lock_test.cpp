#include "native_update_directory_lock.hpp"
#include "native_service_install.hpp"
#include <sddl.h>
#include <shlobj.h>
#include <vector>
#include <string>
#include <iostream>
#include <stdexcept>
#include <source_location>
using namespace kmj::supervisor;
namespace {
void require(bool value, std::source_location where=std::source_location::current()) {
  if(!value)throw std::runtime_error("NATIVE_EXCLUSIVE_LOCK_TEST_FAILED_LINE_"+std::to_string(where.line())+"_WIN32_"+std::to_string(GetLastError()));
}
struct Fixture {
  std::wstring root;
  Fixture() {
    wchar_t temp[MAX_PATH]{};
    require(GetTempPathW(MAX_PATH,temp)>0);
    // Hosted Windows CI may put TEMP on a ReFS Dev Drive. Keep the
    // production NTFS requirement and select a disposable NTFS fixture.
    std::wstring base(temp);
    wchar_t volume[MAX_PATH]{},fs[32]{};
    require(GetVolumePathNameW(base.c_str(),volume,MAX_PATH)!=FALSE);
    require(GetVolumeInformationW(volume,nullptr,0,nullptr,nullptr,nullptr,fs,32)!=FALSE);
    if(CompareStringOrdinal(fs,-1,L"NTFS",-1,TRUE)!=CSTR_EQUAL) {
      PWSTR appdata=nullptr;
      require(SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData,0,nullptr,&appdata)));
      base=std::wstring(appdata)+L"\\Temp\\";
      CoTaskMemFree(appdata);
    }
    root=base+L"kmj-native-lock-"+std::to_wstring(GetCurrentProcessId())
         +L"-"+std::to_wstring(GetTickCount64());
    PSECURITY_DESCRIPTOR sd=nullptr;
    require(ConvertStringSecurityDescriptorToSecurityDescriptorW(
        L"O:BAG:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)",
        SDDL_REVISION_1,&sd,nullptr)!=FALSE);
    SECURITY_ATTRIBUTES sa{sizeof(sa),sd,FALSE};
    const bool created=CreateDirectoryW(root.c_str(),&sa)!=FALSE;
    LocalFree(sd);
    require(created);
    // GetTempPath can contain a short-name alias; the held-handle gate
    // intentionally accepts only the normalized final path.
    HANDLE dir=CreateFileW(root.c_str(),FILE_READ_ATTRIBUTES,
        FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,nullptr,
        OPEN_EXISTING,FILE_FLAG_BACKUP_SEMANTICS,nullptr);
    require(dir!=INVALID_HANDLE_VALUE);
    std::vector<wchar_t> normalized(32768);
    DWORD count=GetFinalPathNameByHandleW(dir,normalized.data(),
        static_cast<DWORD>(normalized.size()),FILE_NAME_NORMALIZED);
    CloseHandle(dir);
    require(count>0 && count<normalized.size());
    root.assign(normalized.data(),count);
    if(root.starts_with(L"\\\\?\\"))root.erase(0,4);
  }
  ~Fixture() {
    // Only our freshly created, empty fixture paths; no recursive cleanup.
    DeleteFileW((root+L"\\update-journal.jsonl").c_str());
    RemoveDirectoryW((root+L"\\update-transaction.lock").c_str());
    RemoveDirectoryW(root.c_str());
  }
};
void make_journal(const std::wstring& root,std::string_view bytes) {
  const auto path=root+L"\\update-journal.jsonl";
  PSECURITY_DESCRIPTOR sd=nullptr;
  require(ConvertStringSecurityDescriptorToSecurityDescriptorW(
      L"O:BAG:BAD:P(A;;FA;;;BA)(A;;FA;;;SY)",
      SDDL_REVISION_1,&sd,nullptr)!=FALSE);
  SECURITY_ATTRIBUTES sa{sizeof(sa),sd,FALSE};
  HANDLE h=CreateFileW(path.c_str(),GENERIC_WRITE,0,&sa,
      CREATE_NEW,FILE_ATTRIBUTE_NORMAL,nullptr);
  LocalFree(sd);
  require(h!=INVALID_HANDLE_VALUE);
  DWORD n=0;
  const bool ok=WriteFile(h,bytes.data(),static_cast<DWORD>(bytes.size()),
      &n,nullptr)!=FALSE && n==bytes.size() && FlushFileBuffers(h)!=FALSE;
  const bool closed=CloseHandle(h)!=FALSE;
  require(ok && closed);
}
void exercise_journal_lifetime() {
  using R=NativeJournalAppendResult;
  const auto a=std::string(40,'a'),b=std::string(40,'b');
  const auto prefix="{\"schema\":1,\"device\":\"p520\",\"project\":\"codebridge\",\"active\":{\"sequence\":61,\"revision\":\""+a+"\"},\"highestAcceptedSequence\":";
  const auto ready=prefix+"61,\"state\":\"READY\"}\n";
  const auto pending=prefix+"62,\"state\":\"PENDING\",\"candidate\":{\"sequence\":62,\"revision\":\""+b+"\",\"archiveSha256\":\""+std::string(64,'c')+"\",\"manifestSha256\":\""+std::string(64,'d')+"\",\"archiveBytes\":512}}\n";
  const auto terminal="{\"schema\":1,\"device\":\"p520\",\"project\":\"codebridge\",\"active\":{\"sequence\":62,\"revision\":\""+b+"\"},\"highestAcceptedSequence\":62,\"state\":\"READY\"}\n";
  for(int mode=0;mode<5;++mode) {
    Fixture f;
    make_journal(f.root,ready);
    auto lock=NativeUpdateDirectoryLockTestAccess::acquire_disposable(f.root);
    require(lock!=nullptr);
    std::string observed;
    NativeJournalLedgerObservation observed_ledger{};
    const auto read_ready=[&]() {
      return NativeUpdateDirectoryLockTestAccess::read_ready_disposable(
          *lock,f.root,observed,observed_ledger);
    };
    require(read_ready() && observed==ready &&
        observed_ledger.active_sequence==61 &&
        observed_ledger.canonical_state_transitions_verified &&
        !observed_ledger.durable && !observed_ledger.activation_authorized);
    require(!lock->read_protected_ready_journal(observed,observed_ledger));
    require(observed.empty() && observed_ledger.active_sequence==0);
    require(read_ready() && observed==ready);
    const std::array<std::uint8_t,32> invalid_active_key{};
    require(!lock->observe_installed_active_pair(invalid_active_key));
    auto append=[&](std::string_view before,std::string_view row) {
      return NativeUpdateDirectoryLockTestAccess::append_disposable(
          *lock,f.root,before,row);
    };
    // The read-only proposed-stage gate cannot use a disposable lock as
    // production custody, and cannot turn legacy rows into signed pairs.
    using S=NativeJournalSignedCandidateResult;
    const std::array<std::uint8_t,32> unknown_key{};
    const auto pair_hash=std::string(64,'e');
    const auto archive_hash=std::string(64,'c');
    const auto manifest_hash=std::string(64,'d');
    const auto stage="candidate-"+b+"-Abc123";
    const auto runtime="candidate-"+b+"-Def456";
    const NativeJournalReservationCandidate candidate{
        62,b,archive_hash,manifest_hash,pair_hash,stage,runtime,512};
    require(lock->observe_signed_reservation(ready,"p520","codebridge",
        candidate,unknown_key)==S::signature_manifest_or_file_mismatch);
    require(lock->observe_signed_reservation(ready,"other","codebridge",
        candidate,unknown_key)==S::no_eligible_pending_candidate);
    require(lock->observe_signed_pending_stage(unknown_key)==
        S::no_eligible_pending_candidate);
    require(lock->observe_signed_reservation(ready,"p520","codebridge",
        candidate,unknown_key)==S::signature_manifest_or_file_mismatch);
    // Initial first-install cannot overwrite an existing READY journal.
    require(!lock->observe_signed_initial_stage(
        "p520","codebridge",candidate,unknown_key));
    require(lock->provision_first_signed_dormant_service(
        "p520","codebridge",candidate,unknown_key,"{}",
        std::string(86,'A'))==NativeServiceProvisionResult::admission_unverified);
    // Invalid observations must not manufacture any persistent stage
    // handles or change the exact READY journal/lock lifetime.
    require(lock->observe_signed_reservation(ready,"p520","codebridge",
        candidate,unknown_key)==S::signature_manifest_or_file_mismatch);
    require(!lock->observe_owner_signed_reservation(ready,"p520","codebridge",
        candidate,unknown_key));
    require(lock->provision_owner_admitted_dormant_service(ready,"p520","codebridge",
        candidate,unknown_key)==NativeServiceProvisionResult::admission_unverified);
    require(!lock->observe_owner_signed_reservation(ready,"other","codebridge",
        candidate,unknown_key));
    require(!lock->stage_owner_signed_reservation(ready,"p520","codebridge",
        candidate,unknown_key,"{}","bad"));
    require(!lock->stage_owner_signed_reservation(ready,"p520","codebridge",
        candidate,unknown_key,"{}",std::string(86,'A')));
    if(mode==4) {
      NativeUpdateDirectoryLockTestAccess::poison_disposable(*lock);
      require(!read_ready() && observed.empty() && observed_ledger.active_sequence==0);
      require(lock->observe_signed_reservation(ready,"p520","codebridge",
          candidate,unknown_key)==S::no_eligible_pending_candidate);
      require(append(ready,pending)==R::rejected_before_write);
      require(!lock->release());
      lock.reset();
      require(!NativeUpdateDirectoryLockTestAccess::acquire_disposable(f.root));
      // Prove the rejected write preserved the original exact journal bytes.
      HANDLE h=CreateFileW((f.root+L"\\update-journal.jsonl").c_str(),
          GENERIC_READ,FILE_SHARE_READ,nullptr,OPEN_EXISTING,0,nullptr);
      require(h!=INVALID_HANDLE_VALUE);
      std::string bytes(ready.size()+1,'\0');
      DWORD n=0;
      const bool read=ReadFile(h,bytes.data(),static_cast<DWORD>(bytes.size()),&n,nullptr)!=FALSE;
      const bool closed=CloseHandle(h)!=FALSE;
      require(read && closed && n==ready.size());
      bytes.resize(n);
      require(bytes==ready);
      continue;
    }
    require(append(ready,pending)==R::flushed_readback_matches);
    require(!read_ready() && observed.empty() && observed_ledger.active_sequence==0);
    require(lock->observe_signed_reservation(ready,"p520","codebridge",
        candidate,unknown_key)==S::no_eligible_pending_candidate);
    require(append(ready,pending)==R::rejected_before_write);
    if(mode>=2) {
      require(append(ready+pending,terminal)==R::flushed_readback_matches);
      require(append(ready+pending,terminal)==R::rejected_before_write);
    }
    if(mode==1)require(!lock->release()); // pending explicit release refused
    if(mode==3)require(lock->release()); // terminal, explicit success
    lock.reset(); // pending or abandoned terminal retains the recovery fence
    const bool present=GetFileAttributesW(
        (f.root+L"\\update-transaction.lock").c_str())!=INVALID_FILE_ATTRIBUTES;
    require(present==(mode!=3));
    if(present)require(!NativeUpdateDirectoryLockTestAccess::acquire_disposable(f.root));
  }
}
void exercise_signed_genesis_create_only() {
  using R=NativeJournalAppendResult;
  const auto rev=std::string(40,'b');
  const auto digest=std::string(64,'c');
  const auto runtime=std::string(64,'d');
  const auto manifest=std::string(64,'e');
  const auto pair="candidate-"+rev+"-Abc123";
  const auto runtime_slot="candidate-"+rev+"-Def456";
  const auto genesis="{\"schema\":1,\"device\":\"p520\",\"project\":\"codebridge\","
      "\"active\":{\"sequence\":62,\"revision\":\""+rev+
      "\",\"nativePairManifestSha256\":\""+digest+
      "\"},\"highestAcceptedSequence\":62,\"state\":\"READY\","
      "\"nativeBootstrap\":{\"sequence\":62,\"revision\":\""+rev+
      "\",\"nativePairManifestSha256\":\""+digest+
      "\",\"archiveSha256\":\""+runtime+"\",\"manifestSha256\":\""+manifest+
      "\",\"nativePairCandidateName\":\""+pair+
      "\",\"nativeRuntimeCandidateName\":\""+runtime_slot+
      "\",\"archiveBytes\":512}}\n";
  Fixture f;
  auto lock=NativeUpdateDirectoryLockTestAccess::acquire_disposable(f.root);
  require(lock!=nullptr);
  const auto create=[&](std::string_view bytes) {
    return NativeUpdateDirectoryLockTestAccess::genesis_disposable(
        *lock,f.root,bytes);
  };
  require(create("{\"state\":\"READY\"}\n")==R::rejected_before_write);
  require(GetFileAttributesW((f.root+L"\\update-journal.jsonl").c_str())==
      INVALID_FILE_ATTRIBUTES);
  require(create(genesis)==R::flushed_readback_matches);
  require(create(genesis)==R::rejected_before_write);
  require(lock->release());
  lock.reset();
  auto again=NativeUpdateDirectoryLockTestAccess::acquire_disposable(f.root);
  require(again!=nullptr);
  std::string observed;
  NativeJournalLedgerObservation ledger{};
  require(NativeUpdateDirectoryLockTestAccess::read_ready_disposable(
      *again,f.root,observed,ledger));
  require(observed==genesis && ledger.active_native_pair_slot==pair &&
      ledger.active_native_runtime_slot==runtime_slot &&
      ledger.active_archive_bytes==512);
  require(NativeUpdateDirectoryLockTestAccess::genesis_disposable(
      *again,f.root,genesis)==R::rejected_before_write);
  require(again->release());
}

void reject_invalid_ready_preimage() {
  for(int mode=0;mode<3;++mode) {
    Fixture f;
    if(mode==1)make_journal(f.root,"invalid canonical journal\n");
    if(mode==2)make_journal(f.root,std::string(1024*1024+1,'x'));
    auto lock=NativeUpdateDirectoryLockTestAccess::acquire_disposable(f.root);
    require(lock!=nullptr);
    std::string bytes="stale";
    NativeJournalLedgerObservation ledger{};
    ledger.active_sequence=123;
    require(!NativeUpdateDirectoryLockTestAccess::read_ready_disposable(
        *lock,f.root,bytes,ledger));
    require(bytes.empty() && ledger.active_sequence==0);
    require(lock->release());
  }
}
void crash_child(const std::wstring& root) {
  wchar_t image[32768]{};
  require(GetModuleFileNameW(nullptr,image,32768)>0);
  std::wstring command=L"\""+std::wstring(image)+L"\" --crash \""+root+L"\"";
  STARTUPINFOW startup{}; startup.cb=sizeof(startup);
  PROCESS_INFORMATION child{};
  require(CreateProcessW(image,command.data(),nullptr,nullptr,FALSE,
      CREATE_NO_WINDOW,nullptr,nullptr,&startup,&child)!=FALSE);
  CloseHandle(child.hThread);
  const DWORD waited=WaitForSingleObject(child.hProcess,10000);
  if(waited!=WAIT_OBJECT_0) {
    TerminateProcess(child.hProcess,90);
    WaitForSingleObject(child.hProcess,5000);
  }
  DWORD code=1;
  GetExitCodeProcess(child.hProcess,&code);
  CloseHandle(child.hProcess);
  require(waited==WAIT_OBJECT_0 && code==0);
}
}
int wmain(int argc,wchar_t** argv) {
  if(argc==3 && std::wstring_view(argv[1])==L"--crash") {
    auto lock=NativeUpdateDirectoryLockTestAccess::acquire_disposable(argv[2]);
    // ExitProcess intentionally skips C++ destructors to model power loss.
    ExitProcess(lock?0:2);
  }
  try {
    exercise_journal_lifetime();
    reject_invalid_ready_preimage();
    exercise_signed_genesis_create_only();
    Fixture fixture;
    const std::wstring name=fixture.root+L"\\update-transaction.lock";
    auto first=NativeUpdateDirectoryLockTestAccess::acquire_disposable(fixture.root);
    require(first!=nullptr);
    require(!NativeUpdateDirectoryLockTestAccess::acquire_disposable(fixture.root));
    require(!RemoveDirectoryW(name.c_str()));
    require(!RemoveDirectoryW(fixture.root.c_str()));
    require(first->release());
    first.reset();
    require(GetFileAttributesW(name.c_str())==INVALID_FILE_ATTRIBUTES);
    {
      auto reacquired=NativeUpdateDirectoryLockTestAccess::acquire_disposable(fixture.root);
      require(reacquired!=nullptr);
    }
    require(GetFileAttributesW(name.c_str())==INVALID_FILE_ATTRIBUTES);
    // Existing legacy/stale lock is never claimed or removed.
    require(CreateDirectoryW(name.c_str(),nullptr)!=FALSE);
    require(!NativeUpdateDirectoryLockTestAccess::acquire_disposable(fixture.root));
    require(GetFileAttributesW(name.c_str())!=INVALID_FILE_ATTRIBUTES);
    require(RemoveDirectoryW(name.c_str())!=FALSE);
    // A regular file at the fixed lock name is also never overwritten.
    HANDLE file=CreateFileW(name.c_str(),GENERIC_WRITE,0,nullptr,
        CREATE_NEW,FILE_ATTRIBUTE_NORMAL,nullptr);
    require(file!=INVALID_HANDLE_VALUE);
    CloseHandle(file);
    require(!NativeUpdateDirectoryLockTestAccess::acquire_disposable(fixture.root));
    require(DeleteFileW(name.c_str())!=FALSE);
    // A transaction that cannot commit keeps a recovery fence.
    {
      auto pending=NativeUpdateDirectoryLockTestAccess::acquire_disposable(fixture.root);
      require(pending!=nullptr);
      require(pending->retain_for_recovery());
    }
    require(!NativeUpdateDirectoryLockTestAccess::acquire_disposable(fixture.root));
    require(RemoveDirectoryW(name.c_str())!=FALSE);
    // Release must not recursively erase unexpected child evidence.
    {
      auto blocked=NativeUpdateDirectoryLockTestAccess::acquire_disposable(fixture.root);
      require(blocked!=nullptr);
      const std::wstring evidence=name+L"\\evidence";
      HANDLE child=CreateFileW(evidence.c_str(),GENERIC_WRITE,0,nullptr,
          CREATE_NEW,FILE_ATTRIBUTE_NORMAL,nullptr);
      require(child!=INVALID_HANDLE_VALUE);
      CloseHandle(child);
      require(!blocked->release());
      require(!blocked->release()); // cleanup failure stays sticky
      require(GetFileAttributesW(evidence.c_str())!=INVALID_FILE_ATTRIBUTES);
      require(DeleteFileW(evidence.c_str())!=FALSE);
    }
    require(!NativeUpdateDirectoryLockTestAccess::acquire_disposable(fixture.root));
    require(RemoveDirectoryW(name.c_str())!=FALSE);
    crash_child(fixture.root);
    require(!NativeUpdateDirectoryLockTestAccess::acquire_disposable(fixture.root));
    require(GetFileAttributesW(name.c_str())!=INVALID_FILE_ATTRIBUTES);
    require(RemoveDirectoryW(name.c_str())!=FALSE);
    // Root ACL must be protected and EXACT, even for a disposable folder.
    PSECURITY_DESCRIPTOR weak=nullptr;
    require(ConvertStringSecurityDescriptorToSecurityDescriptorW(
        L"O:BAG:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;OICI;GR;;;WD)",
        SDDL_REVISION_1,&weak,nullptr)!=FALSE);
    const bool changed=SetFileSecurityW(fixture.root.c_str(),
        DACL_SECURITY_INFORMATION|PROTECTED_DACL_SECURITY_INFORMATION,weak)!=FALSE;
    LocalFree(weak);
    require(changed);
    require(!NativeUpdateDirectoryLockTestAccess::acquire_disposable(fixture.root));
    require(GetFileAttributesW(name.c_str())==INVALID_FILE_ATTRIBUTES);
    std::cout<<"NATIVE_EXCLUSIVE_LOCK_CONTENTION_RELEASE_CRASH=PASS\n";
    return 0;
  } catch(const std::exception& error) {
    std::cerr<<error.what()<<"\n";
    std::cerr<<"NATIVE_EXCLUSIVE_LOCK_CONTENTION_RELEASE_CRASH=FAIL\n";
    return 1;
  }
}
