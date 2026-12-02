#include "native_update_root_acl.hpp"
#include <aclapi.h>
#include <array>
#include <cstdint>
#include <iostream>
#include <stdexcept>

using namespace kmj::supervisor;
namespace {
void require(bool ok) {
  if (!ok) throw std::runtime_error("NATIVE_UPDATE_ROOT_ACL_TEST_FAILED");
}
enum class Variant {
  valid, unprotected, extra_world, duplicate_admin,
  missing_system, wrong_mask, wrong_flags, denied_ace, world_owner,
  truncated_sid, oversized_sid_count,
};
bool validate(Variant variant) {
  BYTE admins[SECURITY_MAX_SID_SIZE]{},system[SECURITY_MAX_SID_SIZE]{};
  BYTE world[SECURITY_MAX_SID_SIZE]{};
  DWORD a=sizeof(admins),s=sizeof(system),w=sizeof(world);
  require(CreateWellKnownSid(WinBuiltinAdministratorsSid,nullptr,admins,&a));
  require(CreateWellKnownSid(WinLocalSystemSid,nullptr,system,&s));
  require(CreateWellKnownSid(WinWorldSid,nullptr,world,&w));

  alignas(ACL) std::array<BYTE,1024> acl_bytes{};
  PACL acl=reinterpret_cast<PACL>(acl_bytes.data());
  require(InitializeAcl(acl,static_cast<DWORD>(acl_bytes.size()),ACL_REVISION));
  const DWORD inherited=CONTAINER_INHERIT_ACE|OBJECT_INHERIT_ACE;
  const DWORD flags=variant==Variant::wrong_flags ? 0 : inherited;
  const DWORD mask=variant==Variant::wrong_mask
      ? FILE_GENERIC_READ : FILE_ALL_ACCESS;
  require(AddAccessAllowedAceEx(acl,ACL_REVISION,flags,mask,admins));
  PSID second=variant==Variant::duplicate_admin ||
      variant==Variant::missing_system ? admins : system;
  if(variant==Variant::denied_ace)
    require(AddAccessDeniedAceEx(acl,ACL_REVISION,inherited,mask,second));
  else
    require(AddAccessAllowedAceEx(acl,ACL_REVISION,inherited,FILE_ALL_ACCESS,second));
  if(variant==Variant::extra_world)
    require(AddAccessAllowedAceEx(acl,ACL_REVISION,inherited,FILE_ALL_ACCESS,world));
  // Simulate corruption of the FIRST ordinary ACE after constructing
  // the descriptor. The second ACE and descriptor remain disposable
  // in-memory fixtures; never touch the actual machine DACL.
  if(variant==Variant::truncated_sid ||
     variant==Variant::oversized_sid_count) {
    void* raw=nullptr;
    require(GetAce(acl,0,&raw) && raw);
    auto* ace=static_cast<ACCESS_ALLOWED_ACE*>(raw);
    if(variant==Variant::truncated_sid)
      ace->Header.AceSize=static_cast<WORD>(
          offsetof(ACCESS_ALLOWED_ACE,SidStart)+8);
    else {
      auto* sid=reinterpret_cast<BYTE*>(&ace->SidStart);
      sid[1]=SID_MAX_SUB_AUTHORITIES;
    }
  }
  SECURITY_DESCRIPTOR descriptor{};
  require(InitializeSecurityDescriptor(&descriptor,SECURITY_DESCRIPTOR_REVISION));
  require(SetSecurityDescriptorOwner(&descriptor,
      variant==Variant::world_owner ? world : admins,FALSE));
  require(SetSecurityDescriptorDacl(&descriptor,TRUE,acl,FALSE));
  if(variant!=Variant::unprotected)
    require(SetSecurityDescriptorControl(&descriptor,
        SE_DACL_PROTECTED,SE_DACL_PROTECTED));
  return valid_native_update_root_acl(&descriptor);
}
}  // namespace

int main() {
  try {
    require(!valid_native_update_root_acl(nullptr));
    require(validate(Variant::valid));
    for (const auto variant : {
        Variant::unprotected, Variant::extra_world,
        Variant::duplicate_admin, Variant::missing_system,
        Variant::wrong_mask, Variant::wrong_flags,
        Variant::denied_ace, Variant::world_owner,
        Variant::truncated_sid,Variant::oversized_sid_count})
      require(!validate(variant));
    // No test may inspect, create, chmod or mutate the real Program Files
    // state root. Only in-memory WinAPI security descriptors are exercised.
    std::cout << "NATIVE_UPDATE_ROOT_ACL_NEGATIVE=PASS\n";
    return 0;
  } catch (...) {
    std::cerr << "NATIVE_UPDATE_ROOT_ACL_NEGATIVE=FAIL\n";
    return 1;
  }
}
