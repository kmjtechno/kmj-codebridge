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
void verify_dormant_service_state() {
  SERVICE_STATUS_PROCESS status{};
  status.dwServiceType = SERVICE_WIN32_OWN_PROCESS;
  status.dwCurrentState = SERVICE_STOPPED;
  status.dwProcessId = 0;
  require(valid_dormant_service_status(status));
  status.dwCurrentState = SERVICE_RUNNING;
  require(!valid_dormant_service_status(status));
  status.dwCurrentState = SERVICE_STOP_PENDING;
  require(!valid_dormant_service_status(status));
  status.dwCurrentState = SERVICE_START_PENDING;
  require(!valid_dormant_service_status(status));
  status.dwCurrentState = SERVICE_PAUSED;
  require(!valid_dormant_service_status(status));
  status.dwCurrentState = SERVICE_STOPPED;
  status.dwProcessId = 1234;
  require(!valid_dormant_service_status(status));
  status.dwProcessId = 0;
  status.dwWin32ExitCode = ERROR_SERVICE_SPECIFIC_ERROR;
  require(!valid_dormant_service_status(status));
  status.dwWin32ExitCode = NO_ERROR;
  status.dwServiceSpecificExitCode = 7;
  require(!valid_dormant_service_status(status));
  status.dwServiceSpecificExitCode = 0;
  require(valid_dormant_service_status(status));
  status.dwServiceType = SERVICE_WIN32_SHARE_PROCESS;
  require(!valid_dormant_service_status(status));
}
void verify_service_config() {
  wchar_t image[] = L"C:\\Program Files\\KMJ\\kmj-supervisor-v2.exe";
  wchar_t command[] = L"\"C:\\Program Files\\KMJ\\kmj-supervisor-v2.exe\"";
  wchar_t account[] = L"LocalSystem";
  QUERY_SERVICE_CONFIGW config{};
  config.dwServiceType = SERVICE_WIN32_OWN_PROCESS;
  config.dwStartType = SERVICE_AUTO_START;
  config.dwErrorControl = SERVICE_ERROR_NORMAL;
  config.lpBinaryPathName = command;
  config.lpServiceStartName = account;
  require(valid_supervisor_service_config(config, image, account));
  require(!valid_supervisor_service_config(config, image, account,
      static_cast<NativeServiceStartExpectation>(255)));
  config.dwServiceType |= SERVICE_INTERACTIVE_PROCESS;
  require(!valid_supervisor_service_config(config, image, account));
  config.dwServiceType = SERVICE_WIN32_OWN_PROCESS;
  config.dwStartType = SERVICE_DEMAND_START;
  require(!valid_supervisor_service_config(config, image, account));
  require(valid_supervisor_service_config(
      config, image, account,
      NativeServiceStartExpectation::provisioned_dormant));
  config.dwStartType = SERVICE_AUTO_START;
  require(!valid_supervisor_service_config(
      config, image, account,
      NativeServiceStartExpectation::provisioned_dormant));
  config.dwStartType = SERVICE_DISABLED;
  require(!valid_supervisor_service_config(config, image, account));
  require(!valid_supervisor_service_config(
      config, image, account,
      NativeServiceStartExpectation::provisioned_dormant));
  config.dwStartType = SERVICE_AUTO_START;
  wchar_t arguments[] =
      L"\"C:\\Program Files\\KMJ\\kmj-supervisor-v2.exe\" --unexpected";
  config.lpBinaryPathName = arguments;
  require(!valid_supervisor_service_config(config, image, account));
  config.lpBinaryPathName = command;
  require(!valid_supervisor_service_config(
      config, image, L"NT SERVICE\\KMJ-CodeBridge-SupervisorV2"));
  require(!valid_supervisor_service_config(config,
      L"C:\\Program Files\\..\\KMJ\\kmj-supervisor-v2.exe", account));
  require(!valid_supervisor_service_config(config,
      L"\\\\remote\\KMJ\\kmj-supervisor-v2.exe", account));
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
    verify_service_config();
    verify_dormant_service_state();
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
