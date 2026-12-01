#include "owner_service_security.hpp"
#include <sddl.h>
#include <iostream>
#include <stdexcept>

using namespace kmj::supervisor;
namespace {
constexpr auto owner = L"S-1-5-21-123-456-789-1001";
void require(bool value) {
  if (!value) throw std::runtime_error("SERVICE_DACL_TEST_FAILED");
}
void reject(const wchar_t* sddl) {
  PSECURITY_DESCRIPTOR descriptor = nullptr;
  require(ConvertStringSecurityDescriptorToSecurityDescriptorW(
      sddl, SDDL_REVISION_1, &descriptor, nullptr) != FALSE);
  const bool accepted = verify_owner_service_dacl(descriptor, owner);
  LocalFree(descriptor);
  require(!accepted);
}
}  // namespace

int main() {
  try {
    OwnerServiceSecurity security(owner);
    require(verify_owner_service_dacl(security.descriptor(), owner));
    require(!verify_owner_service_dacl(security.descriptor(),
                                     L"S-1-5-21-123-456-789-1002"));
    require(!verify_owner_service_dacl(nullptr, owner));
    OwnerServiceSecurity entra(L"S-1-12-1-11-22-33-44");
    require(verify_owner_service_dacl(entra.descriptor(),
                                     L"S-1-12-1-11-22-33-44"));
    for (const auto* bad : {L"", L"S-1-1-0", L"S-1-5-18", L"S-1-5-32-544",
                            L"S-1-5-21-1-2-3-4)(A;;GA;;;WD"}) {
      bool rejected = false;
      try { OwnerServiceSecurity forbidden(bad); }
      catch (const std::invalid_argument&) { rejected = true; }
      require(rejected);
    }
    reject(L"D:NO_ACCESS_CONTROL");
    reject(L"D:(A;;0x000f01ff;;;SY)(A;;0x00020005;;;BA)"
           L"(A;;0x00020104;;;S-1-5-21-123-456-789-1001)");
    reject(L"D:P(A;;0x000f01ff;;;SY)(A;;0x00020105;;;BA)"
           L"(A;;0x00020104;;;S-1-5-21-123-456-789-1001)");
    reject(L"D:P(A;;0x000f01ff;;;SY)(A;;0x00020005;;;BA)"
           L"(A;;0x00020106;;;S-1-5-21-123-456-789-1001)");
    reject(L"D:P(A;;0x000f01ff;;;SY)(A;;0x00020005;;;BA)"
           L"(A;;0x00020104;;;S-1-5-21-123-456-789-1001)(A;;GR;;;WD)");
    std::cout << "OWNER_SERVICE_DACL_TEST=PASS\n";
    return 0;
  } catch (...) {
    return 1;
  }
}
