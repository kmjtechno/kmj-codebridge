#include "native_update_directory_lock.hpp"
#include <sddl.h>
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
    root=std::wstring(temp)+L"kmj-native-lock-"+std::to_wstring(GetCurrentProcessId())
         +L"-"+std::to_wstring(GetTickCount64());
    PSECURITY_DESCRIPTOR sd=nullptr;
    require(ConvertStringSecurityDescriptorToSecurityDescriptorW(
        L"O:BAG:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)",
        SDDL_REVISION_1,&sd,nullptr)!=FALSE);
    SECURITY_ATTRIBUTES sa{sizeof(sa),sd,FALSE};
    const bool created=CreateDirectoryW(root.c_str(),&sa)!=FALSE;
    LocalFree(sd);
    require(created);
  }
  ~Fixture() {
    // Only our freshly created, empty fixture paths; no recursive cleanup.
    RemoveDirectoryW((root+L"\\update-transaction.lock").c_str());
    RemoveDirectoryW(root.c_str());
  }
};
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
