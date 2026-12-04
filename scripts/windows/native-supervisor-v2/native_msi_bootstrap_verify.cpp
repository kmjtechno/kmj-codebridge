#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include "native_msi_bootstrap_verify.hpp"
#include "native_update_root_acl.hpp"
#include <windows.h>
#include <msi.h>
#include <msiquery.h>
#include <shlobj.h>
#include <array>
#include <string>
#include <string_view>

namespace kmj::supervisor {
namespace {
class MsiHandle final {
 public:
  explicit MsiHandle(MSIHANDLE handle=0) : handle_(handle) {}
  ~MsiHandle() { if(handle_) MsiCloseHandle(handle_); }
  MsiHandle(const MsiHandle&)=delete;
  MsiHandle& operator=(const MsiHandle&)=delete;
  MSIHANDLE get() const noexcept { return handle_; }
 private:
  MSIHANDLE handle_;
};
class FileHandle final {
 public:
  explicit FileHandle(HANDLE handle) : handle_(handle) {}
  ~FileHandle() {
    if(handle_ && handle_!=INVALID_HANDLE_VALUE) CloseHandle(handle_);
  }
  FileHandle(const FileHandle&)=delete;
  FileHandle& operator=(const FileHandle&)=delete;
 private:
  HANDLE handle_;
 public:
  HANDLE get() const noexcept {return handle_;}
};
std::wstring fixed_msi_path() {
  PWSTR raw=nullptr;
  if(FAILED(SHGetKnownFolderPath(FOLDERID_ProgramFiles,0,nullptr,&raw)) || !raw)
    return {};
  const std::wstring root(raw);
  CoTaskMemFree(raw);
  if(root.size()<4 || root.size()>220 || root[1]!=L':' ||
     root[2]!=L'\\' || root.find(L"..")!=std::wstring::npos ||
     root.find(L'/')!=std::wstring::npos || root.back()==L'\\')return {};
  return root+L"\\KMJ-CodeBridge-SignedUpdate\\downloads\\native-service-activation\\first-start.msi";
}
bool same_fixed_path(HANDLE held,std::wstring_view expected) {
  BY_HANDLE_FILE_INFORMATION info{};
  if(held==INVALID_HANDLE_VALUE ||
     GetFileType(held)!=FILE_TYPE_DISK ||
     !GetFileInformationByHandle(held,&info) ||
     (info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY|FILE_ATTRIBUTE_REPARSE_POINT)) ||
     info.nNumberOfLinks!=1 ||
     (static_cast<unsigned long long>(info.nFileSizeHigh)<<32 |
        info.nFileSizeLow)<1024 ||
     (static_cast<unsigned long long>(info.nFileSizeHigh)<<32 |
        info.nFileSizeLow)>32ULL*1024*1024)
    return false;
  std::array<wchar_t,32768> buffer{};
  const DWORD used=GetFinalPathNameByHandleW(held,buffer.data(),
      static_cast<DWORD>(buffer.size()),FILE_NAME_NORMALIZED);
  if(!used || used>=buffer.size())return false;
  std::wstring_view name(buffer.data(),used);
  if(name.starts_with(L"\\\\?\\"))name.remove_prefix(4);
  return name.size()==expected.size() &&
    CompareStringOrdinal(name.data(),static_cast<int>(name.size()),
        expected.data(),static_cast<int>(expected.size()),TRUE)==CSTR_EQUAL;
}
bool read_text(MSIHANDLE record,UINT field,std::wstring& out) {
  std::array<wchar_t,512> buffer{};
  DWORD size=static_cast<DWORD>(buffer.size()-1);
  if(MsiRecordGetStringW(record,field,buffer.data(),&size)!=ERROR_SUCCESS)
    return false;
  out.assign(buffer.data(),size);
  return true;
}
// -1 means a corrupted/ambiguous database. Missing tables count as zero;
// unexpected tables with any effectful rows reject the package.
int bounded_table_count(MSIHANDLE database,std::wstring_view name,int maximum) {
  const std::wstring table(name);
  const auto state=MsiDatabaseIsTablePersistentW(database,table.c_str());
  // Windows Installer returns NONE for an absent table; FALSE means a
  // temporary table, which is never valid in this committed MSI package.
  if(state==MSICONDITION_NONE)return 0;
  if(state!=MSICONDITION_TRUE)return -1;
  const auto statement=L"SELECT * FROM `"+table+L"`";
  MSIHANDLE raw=0;
  if(MsiDatabaseOpenViewW(database,statement.c_str(),&raw)!=ERROR_SUCCESS)
    return -1;
  MsiHandle view(raw);
  if(MsiViewExecute(view.get(),0)!=ERROR_SUCCESS)return -1;
  int total=0;
  for(;;) {
    MSIHANDLE item=0;
    const UINT result=MsiViewFetch(view.get(),&item);
    if(result==ERROR_NO_MORE_ITEMS)return total;
    if(result!=ERROR_SUCCESS || !item)return -1;
    MsiHandle rec(item);
    if(++total>maximum)return -1;
  }
}
bool inspect_service_control(MSIHANDLE database) {
  if(MsiDatabaseIsTablePersistentW(database,L"ServiceControl")!=MSICONDITION_TRUE)
    return false;
  MSIHANDLE raw=0;
  if(MsiDatabaseOpenViewW(database,
      L"SELECT `ServiceControl`,`Name`,`Event`,`Arguments`,`Wait`,"
      L"`Component_` FROM `ServiceControl`",
      &raw)!=ERROR_SUCCESS)return false;
  MsiHandle view(raw);
  if(MsiViewExecute(view.get(),0)!=ERROR_SUCCESS)return false;
  MSIHANDLE item=0;
  if(MsiViewFetch(view.get(),&item)!=ERROR_SUCCESS || !item)return false;
  MsiHandle rec(item);
  std::wstring action_id,service,arguments,component;
  if(!read_text(rec.get(),1,action_id) ||
     !read_text(rec.get(),2,service) ||
     !read_text(rec.get(),4,arguments) ||
     !read_text(rec.get(),6,component) ||
     action_id!=L"KMJNativeSupervisorStartOnly" ||
     !arguments.empty() ||
     !native_bootstrap_start_policy(service,
          MsiRecordGetInteger(rec.get(),3),
          MsiRecordGetInteger(rec.get(),5),component))
    return false;
  MSIHANDLE extra=0;
  const UINT second=MsiViewFetch(view.get(),&extra);
  if(extra)MsiCloseHandle(extra);
  return second==ERROR_NO_MORE_ITEMS;
}
bool inspect_registry_anchor(MSIHANDLE database) {
  if(MsiDatabaseIsTablePersistentW(database,L"Registry")!=MSICONDITION_TRUE)
    return false;
  MSIHANDLE raw=0;
  if(MsiDatabaseOpenViewW(database,
      L"SELECT `Registry`,`Root`,`Key`,`Name`,`Value`,"
      L"`Component_` FROM `Registry`",
      &raw)!=ERROR_SUCCESS)return false;
  MsiHandle view(raw);
  if(MsiViewExecute(view.get(),0)!=ERROR_SUCCESS)return false;
  MSIHANDLE item=0;
  if(MsiViewFetch(view.get(),&item)!=ERROR_SUCCESS || !item)return false;
  MsiHandle rec(item);
  std::wstring record_id,key,name,value,component;
  if(!read_text(rec.get(),1,record_id) ||
     MsiRecordGetInteger(rec.get(),2)!=2 ||
     !read_text(rec.get(),3,key) ||
     !read_text(rec.get(),4,name) ||
     !read_text(rec.get(),5,value) ||
     !read_text(rec.get(),6,component) ||
     record_id!=L"KMJNativeActivationRegistry" ||
     key!=L"Software\\KMJ TECHNO\\CodeBridge\\NativeSupervisorV2" ||
     name!=L"ActivationBootstrapVersion" ||
     value!=L"#1" ||
     component!=L"KMJNativeActivationAnchor")
    return false;
  MSIHANDLE extra=0;
  const UINT second=MsiViewFetch(view.get(),&extra);
  if(extra)MsiCloseHandle(extra);
  return second==ERROR_NO_MORE_ITEMS;
}

struct ExpectedAction {
  std::wstring_view name;
  int sequence;
};
bool exact_fixed_start_sequence(MSIHANDLE db) {
  constexpr std::array<ExpectedAction,12> actions{{
      {L"CostInitialize",800},{L"FileCost",900},
      {L"CostFinalize",1000},{L"InstallValidate",1400},
      {L"InstallInitialize",1500},{L"ProcessComponents",1600},
      {L"WriteRegistryValues",5000},{L"StartServices",5900},
      {L"RegisterProduct",6100},{L"PublishFeatures",6300},
      {L"PublishProduct",6400},{L"InstallFinalize",6600}}};
  if(MsiDatabaseIsTablePersistentW(db,L"InstallExecuteSequence")!=
     MSICONDITION_TRUE)return false;
  MSIHANDLE raw=0;
  if(MsiDatabaseOpenViewW(db,
      L"SELECT `Action`,`Condition`,`Sequence` FROM `InstallExecuteSequence`",
      &raw)!=ERROR_SUCCESS)return false;
  MsiHandle view(raw);
  if(MsiViewExecute(view.get(),0)!=ERROR_SUCCESS)return false;
  std::array<bool,actions.size()> seen{};
  std::size_t count=0;
  for(;;) {
    MSIHANDLE item=0;
    const UINT code=MsiViewFetch(view.get(),&item);
    if(code==ERROR_NO_MORE_ITEMS)break;
    if(code!=ERROR_SUCCESS || !item || ++count>actions.size()) {
      if(item)MsiCloseHandle(item);
      return false;
    }
    MsiHandle record(item);
    std::wstring name,condition;
    if(!read_text(record.get(),1,name) ||
       !read_text(record.get(),2,condition) ||
       !condition.empty())return false;
    bool found=false;
    for(std::size_t i=0;i<actions.size();++i)
      if(name==actions[i].name &&
         MsiRecordGetInteger(record.get(),3)==actions[i].sequence &&
         !seen[i]){
        seen[i]=true;
        found=true;
        break;
      }
    if(!found)return false;
  }
  if(count!=actions.size())return false;
  for(const bool flag:seen)if(!flag)return false;
  return true;
}

bool no_other_effects(MSIHANDLE database) {
  // Microsoft Installer has many action tables; every executable/script,
  // service configuration and filesystem mutation channel is forbidden.
  constexpr std::array<std::wstring_view,20> forbidden{
      L"CustomAction",L"Binary",L"ServiceInstall",L"File",
      L"MoveFile",L"RemoveFile",L"DuplicateFile",L"Environment",
      L"LockPermissions",L"MsiLockPermissionsEx",L"MsiServiceConfig",
      L"MsiServiceConfigFailureActions",L"IniFile",L"RemoveIniFile",
      L"ODBCDriver",L"ODBCDataSource",L"SelfReg",L"TypeLib",
      L"Class",L"AppId"};
  for(const auto table:forbidden)
    if(bounded_table_count(database,table,0)!=0)return false;
  return bounded_table_count(database,L"Component",1)==1 &&
         bounded_table_count(database,L"Feature",1)==1 &&
         bounded_table_count(database,L"FeatureComponents",1)==1 &&
         bounded_table_count(database,L"Directory",3)==3 &&
         bounded_table_count(database,L"Property",10)==10 &&
         exact_fixed_start_sequence(database);
}
}  // namespace

std::wstring fixed_native_activation_msi_path() {
  return fixed_msi_path();
}

bool verify_native_bootstrap_msi_database(MSIHANDLE database) noexcept {
  try {
    if(!database)return false;
    return inspect_service_control(database) &&
           inspect_registry_anchor(database) &&
           no_other_effects(database);
  } catch (...) {return false;}
}

bool observe_fixed_native_activation_msi() noexcept {
  try {
    // This read-only test cannot be elevated into executable authority by
    // an RPC caller. Complete activation must independently attest exact
    // Elite-signed MSI bytes and owner approval before Windows Installer.
    if(observe_native_update_root_acl() !=
       NativeUpdateRootAclObservation::existing_protected_acl_only)
      return false;
    const auto filename=fixed_msi_path();
    if(filename.empty())return false;
    FileHandle file(CreateFileW(filename.c_str(),GENERIC_READ|READ_CONTROL,
        FILE_SHARE_READ,nullptr,OPEN_EXISTING,
        FILE_FLAG_OPEN_REPARSE_POINT,nullptr));
    if(!same_fixed_path(file.get(),filename))return false;
    MSIHANDLE raw=0;
    if(MsiOpenDatabaseW(filename.c_str(),nullptr,&raw)!=ERROR_SUCCESS)
      return false;
    MsiHandle database(raw);
    return verify_native_bootstrap_msi_database(database.get()) &&
           same_fixed_path(file.get(),filename);
  } catch (...) {return false;}
}
} // namespace kmj::supervisor
