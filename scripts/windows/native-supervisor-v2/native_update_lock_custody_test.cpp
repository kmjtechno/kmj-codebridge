#include "native_update_lock_custody.hpp"
#include <aclapi.h>
#include <array>
#include <iostream>
#include <stdexcept>

using namespace kmj::supervisor;
namespace {
void require(bool ok) {
  if(!ok)throw std::runtime_error("NATIVE_UPDATE_LOCK_CUSTODY_TEST_FAILED");
}
bool fixture(bool extra_world=false,bool weaker=false,
             bool wrong_owner=false,bool deny=false) {
  BYTE admins[SECURITY_MAX_SID_SIZE]{},system[SECURITY_MAX_SID_SIZE]{},
       world[SECURITY_MAX_SID_SIZE]{};
  DWORD a=sizeof(admins),s=sizeof(system),w=sizeof(world);
  require(CreateWellKnownSid(WinBuiltinAdministratorsSid,nullptr,admins,&a));
  require(CreateWellKnownSid(WinLocalSystemSid,nullptr,system,&s));
  require(CreateWellKnownSid(WinWorldSid,nullptr,world,&w));
  alignas(ACL) std::array<BYTE,1024> buf{};
  PACL acl=reinterpret_cast<PACL>(buf.data());
  require(InitializeAcl(acl,static_cast<DWORD>(buf.size()),ACL_REVISION));
  require(AddAccessAllowedAceEx(acl,ACL_REVISION,
      OBJECT_INHERIT_ACE|CONTAINER_INHERIT_ACE,
      weaker?FILE_GENERIC_READ:FILE_ALL_ACCESS,admins));
  if(deny)
    require(AddAccessDeniedAceEx(acl,ACL_REVISION,0,
        FILE_ALL_ACCESS,system));
  else
    require(AddAccessAllowedAceEx(acl,ACL_REVISION,INHERITED_ACE,
        FILE_ALL_ACCESS,system));
  if(extra_world)
    require(AddAccessAllowedAceEx(acl,ACL_REVISION,0,
        FILE_ALL_ACCESS,world));
  SECURITY_DESCRIPTOR sd{};
  require(InitializeSecurityDescriptor(&sd,SECURITY_DESCRIPTOR_REVISION));
  require(SetSecurityDescriptorOwner(&sd,
      wrong_owner?world:admins,FALSE));
  require(SetSecurityDescriptorDacl(&sd,TRUE,acl,FALSE));
  return valid_native_update_lock_directory_acl(&sd);
}

// A disposable local fixture proves the actual Windows sharing contract.
// Never open the production updater root or install a service in CI.
void exclusive_handle_fixture() {
  wchar_t dir[MAX_PATH]{}, path[MAX_PATH]{};
  DWORD n=GetTempPathW(MAX_PATH,dir);
  require(n>0 && n<MAX_PATH);
  require(GetTempFileNameW(dir,L"kmj",0,path)!=0);
  struct Fixture {
    wchar_t* path;
    HANDLE first=INVALID_HANDLE_VALUE, second=INVALID_HANDLE_VALUE;
    ~Fixture() {
      if(first!=INVALID_HANDLE_VALUE)CloseHandle(first);
      if(second!=INVALID_HANDLE_VALUE)CloseHandle(second);
      DeleteFileW(path);
    }
  } fixture{path};
  auto open=[&]() {
    return CreateFileW(path,kNativeLeaseAccess,kNativeLeaseShare,nullptr,
        OPEN_EXISTING,FILE_FLAG_OPEN_REPARSE_POINT,nullptr);
  };
  fixture.first=open();
  require(fixture.first!=INVALID_HANDLE_VALUE);
  fixture.second=open();
  const DWORD conflict=GetLastError();
  require(fixture.second==INVALID_HANDLE_VALUE &&
      conflict==ERROR_SHARING_VIOLATION);
  require(CloseHandle(fixture.first));
  fixture.first=INVALID_HANDLE_VALUE;
  fixture.second=open();
  require(fixture.second!=INVALID_HANDLE_VALUE);
}
}  // namespace
int main() {
  try {
    BY_HANDLE_FILE_INFORMATION info{};
    info.dwFileAttributes=FILE_ATTRIBUTE_DIRECTORY;
    info.nNumberOfLinks=1;
    info.dwVolumeSerialNumber=31;
    info.nFileIndexLow=219;
    require(valid_native_update_lock_metadata(info));
    require(unchanged_native_update_lock_metadata(info,info));
    auto changed=info;
    changed.nFileIndexLow++;
    require(!unchanged_native_update_lock_metadata(info,changed));
    changed=info;
    changed.dwFileAttributes|=FILE_ATTRIBUTE_REPARSE_POINT;
    require(!valid_native_update_lock_metadata(changed));
    require(!unchanged_native_update_lock_metadata(info,changed));
    changed=info;
    changed.dwFileAttributes=FILE_ATTRIBUTE_NORMAL;
    require(!valid_native_update_lock_metadata(changed));
    changed=info;
    changed.nNumberOfLinks=2;
    require(!valid_native_update_lock_metadata(changed));
    changed=info;
    changed.ftLastWriteTime.dwLowDateTime=1;
    require(!unchanged_native_update_lock_metadata(info,changed));
    require(!valid_native_update_lock_directory_acl(nullptr));
    require(fixture());
    require(!fixture(true));
    require(!fixture(false,true));
    require(!fixture(false,false,true));
    require(!fixture(false,false,false,true));
    exclusive_handle_fixture();
    // No production lock, updater root or SCM is touched.
    std::cout<<"NATIVE_UPDATE_LOCK_READ_ONLY_CUSTODY_NEGATIVES=PASS\n";
    return 0;
  } catch (...) {
    std::cerr<<"NATIVE_UPDATE_LOCK_READ_ONLY_CUSTODY_NEGATIVES=FAIL\n";
    return 1;
  }
}
