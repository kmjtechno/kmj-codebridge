#include "owner_pipe_security.hpp"
#include <sddl.h>
#include <iostream>
#include <stdexcept>

using namespace kmj::supervisor;

namespace {
void require(bool condition) {
  if (!condition) throw std::runtime_error("PIPE_SECURITY_TEST_FAILED");
}

void verify_acl() {
  constexpr auto owner = L"S-1-5-21-123-456-789-1001";
  OwnerPipeSecurity security(owner);
  auto* attributes = security.attributes();
  require(attributes->bInheritHandle == FALSE);
  BOOL present = FALSE, defaulted = TRUE;
  PACL acl = nullptr;
  require(GetSecurityDescriptorDacl(attributes->lpSecurityDescriptor,
                                    &present, &acl, &defaulted) != FALSE);
  require(present && acl && !defaulted && acl->AceCount == 3);
  SECURITY_DESCRIPTOR_CONTROL control{};
  DWORD revision = 0;
  require(GetSecurityDescriptorControl(attributes->lpSecurityDescriptor,
                                       &control, &revision) != FALSE);
  require((control & SE_DACL_PROTECTED) != 0);
  const wchar_t* expected[] = {L"S-1-5-18", L"S-1-5-32-544", owner};
  for (DWORD index = 0; index < 3; ++index) {
    void* raw = nullptr;
    require(GetAce(acl, index, &raw) != FALSE);
    const auto* ace = static_cast<ACCESS_ALLOWED_ACE*>(raw);
    require(ace->Header.AceType == ACCESS_ALLOWED_ACE_TYPE);
    PSID sid = nullptr;
    require(ConvertStringSidToSidW(expected[index], &sid) != FALSE);
    const bool matches = EqualSid(sid, const_cast<DWORD*>(&ace->SidStart));
    LocalFree(sid);
    require(matches);
    if (index == 2) {
      require(ace->Mask == kOwnerPipeClientAccess);
      require((ace->Mask & FILE_CREATE_PIPE_INSTANCE) == 0);
      require((ace->Mask & (WRITE_DAC | WRITE_OWNER | GENERIC_WRITE)) == 0);
    } else {
      require(ace->Mask == GENERIC_ALL);
    }
  }
}
}  // namespace

int main() {
  try {
    verify_acl();
    OwnerPipeSecurity entra(L"S-1-12-1-111-222-333-444");
    require(entra.attributes()->lpSecurityDescriptor != nullptr);
    for (const auto* bad : {L"S-1-1-0", L"S-1-5-18", L"S-1-5-32-544",
                            L"S-1-5-21-1-2-3-4)(A;;GA;;;WD", L""}) {
      bool rejected = false;
      try { OwnerPipeSecurity security(bad); }
      catch (const std::invalid_argument&) { rejected = true; }
      require(rejected);
    }
    bool rejected = false;
    try {
      const auto pipe = create_owner_pipe(L"../foreign", L"S-1-5-21-1-2-3-4");
      CloseHandle(pipe);
    } catch (const std::invalid_argument&) { rejected = true; }
    require(rejected);
    std::cout << "OWNER_PIPE_DACL_TEST=PASS\n";
    return 0;
  } catch (...) {
    return 1;
  }
}
