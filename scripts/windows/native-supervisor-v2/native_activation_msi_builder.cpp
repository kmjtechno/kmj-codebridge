#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <msi.h>
#include <msiquery.h>
#include <propidl.h>
#include <shlobj.h>
#include <objbase.h>
#include <array>
#include <string>
#include <string_view>
#include <iostream>

// Unsigned review packaging ONLY, not an SCM action, owner authorization or
// production installer. Uses Windows SDK msi.dll (no WiX, download or fee).
namespace {
struct MsiHandle {
  MSIHANDLE value=0;
  explicit MsiHandle(MSIHANDLE h=0):value(h){}
  ~MsiHandle(){if(value)MsiCloseHandle(value);}
  MsiHandle(const MsiHandle&)=delete;
  MsiHandle& operator=(const MsiHandle&)=delete;
};
bool query(MSIHANDLE db,const wchar_t* sql){
  MSIHANDLE h=0;
  if(MsiDatabaseOpenViewW(db,sql,&h)!=ERROR_SUCCESS)return false;
  MsiHandle view(h);
  return MsiViewExecute(view.value,0)==ERROR_SUCCESS &&
         MsiViewClose(view.value)==ERROR_SUCCESS;
}
template<std::size_t N>
bool queries(MSIHANDLE db,const std::array<const wchar_t*,N>& lines){
  for(const auto* sql:lines)if(!query(db,sql))return false;
  return true;
}
bool summary(MSIHANDLE db){
  MSIHANDLE raw=0;
  if(MsiGetSummaryInformationW(db,nullptr,12,&raw)!=ERROR_SUCCESS)return false;
  MsiHandle info(raw);
  const auto string=[&](UINT id,LPCWSTR v){
    return MsiSummaryInfoSetPropertyW(info.value,id,VT_LPSTR,0,nullptr,v)==ERROR_SUCCESS;
  };
  const auto number=[&](UINT id,INT v){
    return MsiSummaryInfoSetPropertyW(info.value,id,VT_I4,v,nullptr,nullptr)==ERROR_SUCCESS;
  };
  return string(PIDSI_TITLE,L"Installation Database") &&
         string(PIDSI_SUBJECT,L"KMJ CodeBridge native V2 fixed SCM start") &&
         string(PIDSI_AUTHOR,L"KMJ TECHNO") &&
         string(PIDSI_TEMPLATE,L"x64;1033") &&
         string(PIDSI_REVNUMBER,L"{8C0361A0-727E-4583-BE03-7C1430155402}") &&
         number(PIDSI_PAGECOUNT,500) &&
         number(PIDSI_WORDCOUNT,0) &&
         MsiSummaryInfoPersist(info.value)==ERROR_SUCCESS;
}
bool create(const std::wstring& output){
  MSIHANDLE raw=0;
  if(MsiOpenDatabaseW(output.c_str(),
       reinterpret_cast<LPCWSTR>(static_cast<UINT_PTR>(3)),
       &raw)!=ERROR_SUCCESS)return false;
  MsiHandle db(raw);
  constexpr std::array schema{
    L"CREATE TABLE `Property` (`Property` CHAR(72) NOT NULL, `Value` CHAR(0) LOCALIZABLE PRIMARY KEY `Property`)",
    L"CREATE TABLE `Directory` (`Directory` CHAR(72) NOT NULL, `Directory_Parent` CHAR(72), `DefaultDir` CHAR(255) NOT NULL LOCALIZABLE PRIMARY KEY `Directory`)",
    L"CREATE TABLE `Component` (`Component` CHAR(72) NOT NULL, `ComponentId` CHAR(38), `Directory_` CHAR(72) NOT NULL, `Attributes` SHORT NOT NULL, `Condition` CHAR(255), `KeyPath` CHAR(72) PRIMARY KEY `Component`)",
    L"CREATE TABLE `Feature` (`Feature` CHAR(38) NOT NULL, `Feature_Parent` CHAR(38), `Title` CHAR(64) LOCALIZABLE, `Description` CHAR(255) LOCALIZABLE, `Display` SHORT, `Level` SHORT NOT NULL, `Directory_` CHAR(72), `Attributes` SHORT NOT NULL PRIMARY KEY `Feature`)",
    L"CREATE TABLE `FeatureComponents` (`Feature_` CHAR(38) NOT NULL, `Component_` CHAR(72) NOT NULL PRIMARY KEY `Feature_`, `Component_`)",
    L"CREATE TABLE `Registry` (`Registry` CHAR(72) NOT NULL, `Root` SHORT NOT NULL, `Key` CHAR(255) NOT NULL LOCALIZABLE, `Name` CHAR(255) LOCALIZABLE, `Value` CHAR(0) LOCALIZABLE, `Component_` CHAR(72) NOT NULL PRIMARY KEY `Registry`)",
    L"CREATE TABLE `ServiceControl` (`ServiceControl` CHAR(72) NOT NULL, `Name` CHAR(255) NOT NULL LOCALIZABLE, `Event` SHORT NOT NULL, `Arguments` CHAR(255) LOCALIZABLE, `Wait` SHORT, `Component_` CHAR(72) NOT NULL PRIMARY KEY `ServiceControl`)",
    L"CREATE TABLE `InstallExecuteSequence` (`Action` CHAR(72) NOT NULL, `Condition` CHAR(255), `Sequence` SHORT PRIMARY KEY `Action`)"
  };
  if(!queries(db.value,schema))return false;
  constexpr std::array rows{
    L"INSERT INTO `Property` (`Property`,`Value`) VALUES ('ProductCode','{69075EA9-5023-482A-AF99-FD30A92944E0}')",
    L"INSERT INTO `Property` (`Property`,`Value`) VALUES ('UpgradeCode','{B3C3B94F-A9EF-4938-BB00-5EB0A4CB32C1}')",
    L"INSERT INTO `Property` (`Property`,`Value`) VALUES ('ProductName','KMJ CodeBridge Native Supervisor V2 Activation')",
    L"INSERT INTO `Property` (`Property`,`Value`) VALUES ('Manufacturer','KMJ TECHNO')",
    L"INSERT INTO `Property` (`Property`,`Value`) VALUES ('ProductVersion','1.0.0')",
    L"INSERT INTO `Property` (`Property`,`Value`) VALUES ('ProductLanguage','1033')",
    L"INSERT INTO `Property` (`Property`,`Value`) VALUES ('ALLUSERS','1')",
    L"INSERT INTO `Property` (`Property`,`Value`) VALUES ('ARPNOREPAIR','1')",
    L"INSERT INTO `Property` (`Property`,`Value`) VALUES ('ARPNOMODIFY','1')",
    L"INSERT INTO `Property` (`Property`,`Value`) VALUES ('ARPNOREMOVE','1')",
    L"INSERT INTO `Directory` (`Directory`,`DefaultDir`) VALUES ('TARGETDIR','SourceDir')",
    L"INSERT INTO `Directory` (`Directory`,`Directory_Parent`,`DefaultDir`) VALUES ('ProgramFiles64Folder','TARGETDIR','.')",
    L"INSERT INTO `Directory` (`Directory`,`Directory_Parent`,`DefaultDir`) VALUES ('KMJActivationAnchorDirectory','ProgramFiles64Folder','KMJ')",
    L"INSERT INTO `Component` (`Component`,`ComponentId`,`Directory_`,`Attributes`,`KeyPath`) VALUES ('KMJNativeActivationAnchor','{D7182F45-B74A-4B33-AADB-01262A7525AE}','KMJActivationAnchorDirectory',260,'KMJNativeActivationRegistry')",
    L"INSERT INTO `Feature` (`Feature`,`Title`,`Display`,`Level`,`Attributes`) VALUES ('KMJNativeActivationOnly','KMJ Native Supervisor Activation',1,1,0)",
    L"INSERT INTO `FeatureComponents` (`Feature_`,`Component_`) VALUES ('KMJNativeActivationOnly','KMJNativeActivationAnchor')",
    L"INSERT INTO `Registry` (`Registry`,`Root`,`Key`,`Name`,`Value`,`Component_`) VALUES ('KMJNativeActivationRegistry',2,'Software\\KMJ TECHNO\\CodeBridge\\NativeSupervisorV2','ActivationBootstrapVersion','#1','KMJNativeActivationAnchor')",
    L"INSERT INTO `ServiceControl` (`ServiceControl`,`Name`,`Event`,`Wait`,`Component_`) VALUES ('KMJNativeSupervisorStartOnly','KMJ-CodeBridge-SupervisorV2',1,1,'KMJNativeActivationAnchor')",
    L"INSERT INTO `InstallExecuteSequence` (`Action`,`Sequence`) VALUES ('CostInitialize',800)",
    L"INSERT INTO `InstallExecuteSequence` (`Action`,`Sequence`) VALUES ('FileCost',900)",
    L"INSERT INTO `InstallExecuteSequence` (`Action`,`Sequence`) VALUES ('CostFinalize',1000)",
    L"INSERT INTO `InstallExecuteSequence` (`Action`,`Sequence`) VALUES ('InstallValidate',1400)",
    L"INSERT INTO `InstallExecuteSequence` (`Action`,`Sequence`) VALUES ('InstallInitialize',1500)",
    L"INSERT INTO `InstallExecuteSequence` (`Action`,`Sequence`) VALUES ('ProcessComponents',1600)",
    L"INSERT INTO `InstallExecuteSequence` (`Action`,`Sequence`) VALUES ('WriteRegistryValues',5000)",
    L"INSERT INTO `InstallExecuteSequence` (`Action`,`Sequence`) VALUES ('StartServices',5900)",
    L"INSERT INTO `InstallExecuteSequence` (`Action`,`Sequence`) VALUES ('RegisterProduct',6100)",
    L"INSERT INTO `InstallExecuteSequence` (`Action`,`Sequence`) VALUES ('PublishFeatures',6300)",
    L"INSERT INTO `InstallExecuteSequence` (`Action`,`Sequence`) VALUES ('PublishProduct',6400)",
    L"INSERT INTO `InstallExecuteSequence` (`Action`,`Sequence`) VALUES ('InstallFinalize',6600)"
  };
  return queries(db.value,rows) && summary(db.value) &&
         MsiDatabaseCommit(db.value)==ERROR_SUCCESS;
}
bool allowed(std::wstring_view file) {
  constexpr std::wstring_view suffix=L"\\kmj-native-v2-first-start-unsigned-review.msi";
  if(!file.ends_with(suffix) || file.find(L"..")!=std::wstring_view::npos ||
     file.find(L'/')!=std::wstring_view::npos || file.size()>32760)return false;
  wchar_t root[32768]{};
  const DWORD n=GetEnvironmentVariableW(L"RUNNER_TEMP",root,32768);
  if(n==0 || n>=32768)return false;
  std::wstring temp(root,n);
  if(temp.ends_with(L"\\"))temp.pop_back();
  return file.size()==temp.size()+suffix.size() &&
      CompareStringOrdinal(file.data(),static_cast<int>(temp.size()),
      temp.data(),static_cast<int>(temp.size()),TRUE)==CSTR_EQUAL &&
      GetFileAttributesW(std::wstring(file).c_str())==INVALID_FILE_ATTRIBUTES;
}
}
int wmain(int argc,wchar_t** argv) {
  if(argc!=3 || std::wstring_view(argv[1])!=
     L"--ci-unsigned-review-only" ||
     GetEnvironmentVariableW(L"GITHUB_ACTIONS",nullptr,0)==0 ||
     !allowed(argv[2])) {
    std::cout<<"NATIVE_ACTIVATION_MSI_BUILD=BLOCKED\n";return 2;
  }
  if(!create(argv[2])){
    std::cout<<"NATIVE_ACTIVATION_MSI_BUILD=FAILED\n";return 2;
  }
  std::cout<<"NATIVE_ACTIVATION_MSI=UNSIGNED_REVIEW_ONLY\n"
           <<"ELITE_SIGNATURE=NOT_ISSUED\n"
           <<"ACTIVATION=NOT_ATTEMPTED\n";
  return 0;
}
