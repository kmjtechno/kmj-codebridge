#include "native_service_install.hpp"
#include "native_broker_context.hpp"
#include <iostream>
#include <stdexcept>
#include <type_traits>
#include <sddl.h>

using namespace kmj::supervisor;
namespace {
void require(bool ok) {
  if (!ok) throw std::runtime_error("NATIVE_SERVICE_INSTALL_TEST_FAILED");
}
void acl_case(const wchar_t* text,bool directory,bool expected) {
  PSECURITY_DESCRIPTOR descriptor=nullptr;
  require(ConvertStringSecurityDescriptorToSecurityDescriptorW(
      text,SDDL_REVISION_1,&descriptor,nullptr)!=FALSE);
  const bool actual=valid_native_service_image_acl(descriptor,directory);
  LocalFree(descriptor);
  require(actual==expected);
}
}  // namespace

int main() {
  try {
    // All five independent broker gates must pass, including the exact
    // enabled NT SERVICE SID. LocalSystem + Session 0 + image alone is not
    // evidence that the process belongs to our registered SCM service.
    static_assert(valid_native_broker_context({true,true,true,true,true}));
    static_assert(!valid_native_broker_context({false,true,true,true,true}));
    static_assert(!valid_native_broker_context({true,false,true,true,true}));
    static_assert(!valid_native_broker_context({true,true,false,true,true}));
    static_assert(!valid_native_broker_context({true,true,true,false,true}));
    static_assert(!valid_native_broker_context({true,true,true,true,false}));
    // Legacy four-field call sites must fail closed with the new fifth
    // attestation defaulting to false; no source caller can mint it.
    static_assert(!valid_native_broker_context({true,true,true,true}));
    // A CLI, RPC request or test cannot construct the authority.
    static_assert(!std::is_default_constructible_v<TrustedNativeInstallAuthority>);
    static_assert(!std::is_copy_constructible_v<TrustedNativeInstallAuthority>);
    static_assert(!std::is_move_constructible_v<TrustedNativeInstallAuthority>);
    static_assert(!std::is_constructible_v<TrustedNativeInstallAuthority,
                  NativePairComponent, NativePairComponent, std::wstring>);
    // Prevent a later refactor from accidentally adding SERVICE_START or
    // registering as AUTO_START before the signed transaction has committed.
    static_assert((kNativeServiceProvisionAccess & WRITE_DAC) != 0);
    static_assert((kNativeServiceProvisionAccess & DELETE) != 0);
    static_assert((kNativeServiceProvisionAccess & SERVICE_START) == 0);
    static_assert(kNativeServiceProvisionStartType == SERVICE_DEMAND_START);
    static_assert(valid_native_install_session(1, 1));
    static_assert(valid_native_install_session(42, 42));
    static_assert(!valid_native_install_session(0, 0));
    static_assert(!valid_native_install_session(0xffffffff, 0xffffffff));
    static_assert(!valid_native_install_session(1, 2));
    static_assert(!valid_native_install_session(1, 0));
    // Deletion is asynchronous. A successful DeleteService call must never
    // be confused with an independently observed missing SCM object.
    static_assert(classify_native_service_lookup(
        true, ERROR_SUCCESS) == NativeServiceRemovalState::still_present);
    static_assert(classify_native_service_lookup(
        false, ERROR_SERVICE_MARKED_FOR_DELETE) ==
        NativeServiceRemovalState::deletion_pending);
    static_assert(classify_native_service_lookup(
        false, ERROR_SERVICE_DOES_NOT_EXIST) ==
        NativeServiceRemovalState::absent_read_only);
    static_assert(classify_native_service_lookup(
        false, ERROR_ACCESS_DENIED) == NativeServiceRemovalState::unavailable);
    static_assert(classify_native_service_lookup(
        false, ERROR_SUCCESS) == NativeServiceRemovalState::unavailable);

    // The executable's authenticated users can read/execute but cannot
    // replace it or modify its directory; no real ACL or SCM mutation in CI.
    acl_case(L"O:BAG:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;OICI;0x1200a9;;;AU)",true,true);
    acl_case(L"O:SYG:BAD:P(A;;FA;;;BA)(A;;FA;;;SY)(A;;0x1200a9;;;AU)",false,true);
    acl_case(L"O:BAG:BAD:(A;ID;FA;;;BA)(A;ID;FA;;;SY)(A;ID;0x1200a9;;;AU)",false,true);
    acl_case(L"O:BAG:BAD:(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;OICI;0x1200a9;;;AU)",true,false);
    acl_case(L"O:BAG:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;OICI;FA;;;AU)",true,false);
    acl_case(L"O:BAG:BAD:P(A;;FA;;;BA)(A;;FA;;;SY)(A;;0x1200ab;;;AU)",false,false);
    acl_case(L"O:AUG:BAD:P(A;;FA;;;BA)(A;;FA;;;SY)(A;;0x1200a9;;;AU)",false,false);
    acl_case(L"O:BAG:BAD:P(A;;FA;;;BA)(A;;FA;;;SY)(A;;0x1200a9;;;AU)(A;;FA;;;WD)",false,false);
    require(!valid_native_service_image_acl(nullptr,false));

    // Windows commonly returns "C:\Program Files" without a trailing
    // separator. Both OS-valid formats must resolve to the SAME fixed image.
    const std::wstring canonical = L"C:\\Program Files\\KMJ\\kmj-supervisor-v2.exe";
    require(native_image_path_from_known_program_files(L"C:\\Program Files") == canonical);
    require(native_image_path_from_known_program_files(L"C:\\Program Files\\") == canonical);
    require(native_image_path_from_known_program_files(L"D:\\Programs") ==
            L"D:\\Programs\\KMJ\\kmj-supervisor-v2.exe");
    require(native_image_path_from_known_program_files(L"C:\\").empty());
    require(native_image_path_from_known_program_files(L"\\\\server\\share").empty());
    require(native_image_path_from_known_program_files(L"C:\\Program Files\\\\").empty());
    require(native_image_path_from_known_program_files(L"C:\\Program Files\\..\\Temp").empty());
    require(native_image_path_from_known_program_files(L"C:\\Program Files.").empty());
    require(native_image_path_from_known_program_files(L"C:\\Program Files:alt").empty());
    require(native_image_path_from_known_program_files(L"C:\\Program Files\"").empty());
    require(native_image_path_from_known_program_files(L"C:/Program Files").empty());

    // Pure Win32 known-folder path observation only. The installer itself
    // is never called by CI: no SCM object may be created, started or
    // modified as a side effect of these regression tests.
    const auto image = fixed_native_service_image_path();
    require(!image.empty());
    require(image.size() < 1024);
    require(image.ends_with(L"\\KMJ\\kmj-supervisor-v2.exe"));
    require(image.find(L'"') == std::wstring::npos);
    require(image.find(L"\\..\\") == std::wstring::npos);
    std::cout << "NATIVE_SERVICE_OWNER_ADMISSION_TEST=PASS\n";
    return 0;
  } catch (...) {
    return 1;
  }
}
