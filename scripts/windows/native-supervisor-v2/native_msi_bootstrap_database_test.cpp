#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <msi.h>
#include <msiquery.h>
#include "native_msi_bootstrap_verify.hpp"
#include <array>
#include <iostream>
#include <string>
#include <string_view>

namespace {
struct Db {
  MSIHANDLE h=0;
  explicit Db(MSIHANDLE raw=0):h(raw){}
  ~Db(){if(h)MsiCloseHandle(h);}
  Db(const Db&)=delete;
  Db& operator=(const Db&)=delete;
};
struct DisposableCopy {
  std::wstring filename;
  ~DisposableCopy(){if(!filename.empty())DeleteFileW(filename.c_str());}
};

// Test-only mutation of a disposable copy, NEVER any production MSI.
// The package database observer must reject every changed service start
// argument, action, key, registry path or execution-sequence action.
bool rejects_mutation(const std::wstring& source,
                      const wchar_t* statement,
                      const std::size_t index) {
  const std::wstring copy=source+L".mutation-"+std::to_wstring(index)+L".msi";
  if(!CopyFileW(source.c_str(),copy.c_str(),TRUE))return false;
  DisposableCopy temp{copy};
  MSIHANDLE raw=0;
  if(MsiOpenDatabaseW(copy.c_str(),
      reinterpret_cast<LPCWSTR>(static_cast<UINT_PTR>(1)),
      &raw)!=ERROR_SUCCESS)return false;
  Db db(raw);
  MSIHANDLE view_handle=0;
  if(MsiDatabaseOpenViewW(db.h,statement,&view_handle)!=ERROR_SUCCESS)
    return false;
  Db view(view_handle);
  if(MsiViewExecute(view.h,0)!=ERROR_SUCCESS ||
     MsiViewClose(view.h)!=ERROR_SUCCESS)return false;
  // Do not commit: the test only checks the in-memory mutated view.
  return !kmj::supervisor::verify_native_bootstrap_msi_database(db.h);
}
}

int wmain(int argc,wchar_t** argv) {
  if(argc!=2 || GetEnvironmentVariableW(L"GITHUB_ACTIONS",nullptr,0)==0 ||
     std::wstring_view(argv[1]).find(
       L"kmj-native-v2-first-start-unsigned-review.msi")==
       std::wstring_view::npos)return 2;
  MSIHANDLE db_raw=0;
  if(MsiOpenDatabaseW(argv[1],nullptr,&db_raw)!=ERROR_SUCCESS)return 2;
  const bool admitted=kmj::supervisor::verify_native_bootstrap_msi_database(
      db_raw);
  MsiCloseHandle(db_raw);
  if(!admitted)return 2;

  constexpr std::array<const wchar_t*,6> tampering{{
      L"UPDATE `ServiceControl` SET `Arguments` = '--unsafe' "
      L"WHERE `ServiceControl` = 'KMJNativeSupervisorStartOnly'",
      L"UPDATE `ServiceControl` SET `Event` = 2 "
      L"WHERE `ServiceControl` = 'KMJNativeSupervisorStartOnly'",
      L"UPDATE `ServiceControl` SET `Wait` = 0 "
      L"WHERE `ServiceControl` = 'KMJNativeSupervisorStartOnly'",
      L"UPDATE `Registry` SET `Key` = 'Software\\OtherVendor\\Untrusted' "
      L"WHERE `Registry` = 'KMJNativeActivationRegistry'",
      L"UPDATE `Registry` SET `Name` = 'WrongBootstrapVersion' "
      L"WHERE `Registry` = 'KMJNativeActivationRegistry'",
      L"UPDATE `InstallExecuteSequence` SET `Sequence` = 5901 "
      L"WHERE `Action` = 'StartServices'",
  }};
  const std::wstring source(argv[1]);
  for(std::size_t i=0;i<tampering.size();++i) {
    if(!rejects_mutation(source,tampering[i],i)){
      std::cerr<<"NATIVE_MSI_TAMPER_NEGATIVE=FAIL_"<<i<<"\n";
      return 2;
    }
  }
  std::cout<<"NATIVE_MSI_TABLES_EXACT=PASS\n"
           <<"NATIVE_MSI_TAMPER_NEGATIVE=PASS\n"
           <<"MSI_INSTALLED=NO\n"
           <<"SERVICE_START=NOT_ATTEMPTED\n";
  return 0;
}
