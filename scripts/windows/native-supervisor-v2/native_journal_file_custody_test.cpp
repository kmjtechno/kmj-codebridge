#include "native_journal_file_custody.hpp"
#include <aclapi.h>
#include <array>
#include <iostream>
#include <stdexcept>

using namespace kmj::supervisor;
namespace {
void require(bool ok) {
  if(!ok)throw std::runtime_error("NATIVE_JOURNAL_FILE_ACL_TEST_FAILED");
}
enum class Variant {
  valid, inherited_valid, duplicate_admin, extra_world,
  missing_system, wrong_mask, owner_world, deny, inherit_only,
  truncated_sid, oversized_sid_count
};
bool fixture(Variant v) {
  BYTE admins[SECURITY_MAX_SID_SIZE]{},system[SECURITY_MAX_SID_SIZE]{};
  BYTE world[SECURITY_MAX_SID_SIZE]{};
  DWORD al=sizeof(admins),sl=sizeof(system),wl=sizeof(world);
  require(CreateWellKnownSid(WinBuiltinAdministratorsSid,nullptr,admins,&al));
  require(CreateWellKnownSid(WinLocalSystemSid,nullptr,system,&sl));
  require(CreateWellKnownSid(WinWorldSid,nullptr,world,&wl));
  alignas(ACL) std::array<BYTE,1024> buffer{};
  PACL acl=reinterpret_cast<PACL>(buffer.data());
  require(InitializeAcl(acl,static_cast<DWORD>(buffer.size()),ACL_REVISION));
  const DWORD flags=v==Variant::inherited_valid ? INHERITED_ACE :
                    v==Variant::inherit_only ? INHERIT_ONLY_ACE : 0;
  const DWORD rights=v==Variant::wrong_mask ?
      FILE_GENERIC_READ : FILE_ALL_ACCESS;
  require(AddAccessAllowedAceEx(acl,ACL_REVISION,flags,rights,admins));
  PSID second=(v==Variant::duplicate_admin ||
      v==Variant::missing_system) ? admins : system;
  if(v==Variant::deny) {
    require(AddAccessDeniedAceEx(acl,ACL_REVISION,0,FILE_ALL_ACCESS,second));
  } else {
    require(AddAccessAllowedAceEx(acl,ACL_REVISION,0,FILE_ALL_ACCESS,second));
  }
  if(v==Variant::extra_world)
    require(AddAccessAllowedAceEx(acl,ACL_REVISION,0,FILE_ALL_ACCESS,world));
  // Simulate corruption of the FIRST ordinary ACE after constructing
  // the descriptor. The second ACE and descriptor remain disposable
  // in-memory fixtures; never touch the actual machine DACL.
  if(v==Variant::truncated_sid ||
     v==Variant::oversized_sid_count) {
    void* raw=nullptr;
    require(GetAce(acl,0,&raw) && raw);
    auto* ace=static_cast<ACCESS_ALLOWED_ACE*>(raw);
    if(v==Variant::truncated_sid)
      ace->Header.AceSize=static_cast<WORD>(
          offsetof(ACCESS_ALLOWED_ACE,SidStart)+8);
    else {
      auto* sid=reinterpret_cast<BYTE*>(&ace->SidStart);
      sid[1]=SID_MAX_SUB_AUTHORITIES;
    }
  }
  SECURITY_DESCRIPTOR sd{};
  require(InitializeSecurityDescriptor(&sd,SECURITY_DESCRIPTOR_REVISION));
  require(SetSecurityDescriptorOwner(&sd,v==Variant::owner_world ?
      world:admins,FALSE));
  require(SetSecurityDescriptorDacl(&sd,TRUE,acl,FALSE));
  return valid_native_journal_file_acl(&sd);
}
} // namespace
int main() {
  try {
    require(!valid_native_journal_file_acl(nullptr));
    require(fixture(Variant::valid));
    require(fixture(Variant::inherited_valid));
    for(const Variant v: {Variant::duplicate_admin,Variant::extra_world,
        Variant::missing_system,Variant::wrong_mask,
        Variant::owner_world,Variant::deny,Variant::inherit_only,
        Variant::truncated_sid,Variant::oversized_sid_count})
      require(!fixture(v));
    // Test constructs memory descriptors ONLY; it never reads/chmods
    // the real protected journal, opens SCM, or installs a release.
    std::cout<<"NATIVE_JOURNAL_FILE_ACL_NEGATIVES=PASS\n";
    return 0;
  } catch (...) {
    std::cerr<<"NATIVE_JOURNAL_FILE_ACL_NEGATIVES=FAIL\n";
    return 1;
  }
}
