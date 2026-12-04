#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <msi.h>
#include <msiquery.h>
#include "native_msi_bootstrap_verify.hpp"
#include <iostream>
#include <string>
#include <string_view>

// CI review test ONLY: open disposable generated MSI read-only and check the
// exact same service/table allowlist as the production fixed-path inspector.
// Never call MsiInstallProduct, StartService or modify the SCM/journal.
int wmain(int argc,wchar_t** argv) {
  if(argc!=2 || GetEnvironmentVariableW(L"GITHUB_ACTIONS",nullptr,0)==0 ||
     std::wstring_view(argv[1]).find(
       L"kmj-native-v2-first-start-unsigned-review.msi")==
       std::wstring_view::npos) return 2;
  MSIHANDLE db=0;
  if(MsiOpenDatabaseW(argv[1],nullptr,&db)!=ERROR_SUCCESS)return 2;
  const bool admitted=kmj::supervisor::verify_native_bootstrap_msi_database(db);
  MsiCloseHandle(db);
  if(!admitted)return 2;
  std::cout<<"NATIVE_MSI_TABLES_EXACT=PASS\n"
           <<"MSI_INSTALLED=NO\n"
           <<"SERVICE_START=NOT_ATTEMPTED\n";
  return 0;
}
