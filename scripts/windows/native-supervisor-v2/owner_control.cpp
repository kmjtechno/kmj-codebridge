#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <winsvc.h>
#include <iostream>
#include "owner_control.hpp"
#include "native_process_identity.hpp"
#include "native_service_install.hpp"

namespace {
using namespace kmj::supervisor;
class ServiceHandle {
 public:
  explicit ServiceHandle(SC_HANDLE value) : value_(value) {}
  ~ServiceHandle() { if (value_) CloseServiceHandle(value_); }
  ServiceHandle(const ServiceHandle&) = delete;
  ServiceHandle& operator=(const ServiceHandle&) = delete;
  SC_HANDLE get() const { return value_; }
 private:
  SC_HANDLE value_;
};

bool is_elevated_owner() {
  // Do not auto-elevate or change the service DACL. An elevated local
  // administrator is necessary, not sufficient: SCM must also grant the
  // exact requested access under its independently installed service ACL.
  SID_IDENTIFIER_AUTHORITY authority = SECURITY_NT_AUTHORITY;
  PSID administrators = nullptr;
  if (!AllocateAndInitializeSid(&authority, 2, SECURITY_BUILTIN_DOMAIN_RID,
                                DOMAIN_ALIAS_RID_ADMINS, 0, 0, 0, 0, 0, 0,
                                &administrators)) return false;
  BOOL member = FALSE;
  const BOOL checked = CheckTokenMembership(nullptr, administrators, &member);
  FreeSid(administrators);
  return checked && member;
}

const char* state_name(DWORD value) {
  switch (value) {
    case SERVICE_STOPPED: return "STOPPED";
    case SERVICE_START_PENDING: return "START_PENDING";
    case SERVICE_STOP_PENDING: return "STOP_PENDING";
    case SERVICE_RUNNING: return "RUNNING";
    case SERVICE_CONTINUE_PENDING: return "CONTINUE_PENDING";
    case SERVICE_PAUSE_PENDING: return "PAUSE_PENDING";
    case SERVICE_PAUSED: return "PAUSED";
    default: return "UNKNOWN";
  }
}

int blocked(const char* reason) {
  std::cout << "SUPERVISOR_V2_CONTROL=BLOCKED\n"
            << "REASON=" << reason << "\n"
            << "ACTIVATION_VERIFIED=NO\n";
  return 2;
}
}  // namespace

int wmain(int argc, wchar_t** argv) {
  if (argc != 2) return blocked("FIXED_COMMAND_REQUIRED");
  const auto command = parse_owner_command(argv[1]);
  if (command == OwnerCommand::invalid) return blocked("FIXED_COMMAND_REQUIRED");
  if (command == OwnerCommand::update && !is_elevated_owner())
    return blocked("ELEVATED_LOCAL_OWNER_REQUIRED");

  ServiceHandle manager(OpenSCManagerW(nullptr, nullptr, SC_MANAGER_CONNECT));
  if (!manager.get()) return blocked("SCM_ACCESS_UNAVAILABLE");
  const DWORD access = SERVICE_QUERY_STATUS |
      (command == OwnerCommand::update ? SERVICE_USER_DEFINED_CONTROL : 0);
  ServiceHandle service(OpenServiceW(manager.get(), kServiceName, access));
  if (!service.get()) return blocked("FIXED_SERVICE_UNAVAILABLE_OR_DENIED");

  SERVICE_STATUS_PROCESS status{};
  DWORD bytes = 0;
  if (!QueryServiceStatusEx(service.get(), SC_STATUS_PROCESS_INFO,
                            reinterpret_cast<BYTE*>(&status), sizeof(status),
                            &bytes))
    return blocked("SERVICE_STATUS_UNVERIFIED");
  if (status.dwServiceType != SERVICE_WIN32_OWN_PROCESS)
    return blocked("SERVICE_TYPE_MISMATCH");

  if (command == OwnerCommand::status) {
    // Independent read-only PID/path observation; do not conflate a
    // matching executable name with the signed process, token, release,
    // immutable file identity or update/rollback health.
    const std::wstring expected_image = fixed_native_service_image_path();
    const NativeImageReadback observed = expected_image.empty()
        ? NativeImageReadback{}
        : observe_native_supervisor_scm_image(expected_image);
    const bool path_only = status.dwCurrentState == SERVICE_RUNNING &&
        observed.state == NativeImageObservation::path_correlated_only &&
        observed.correlated_pid != 0 &&
        observed.correlated_pid == status.dwProcessId;
    std::cout << "SUPERVISOR_V2_SCM_STATE=" << state_name(status.dwCurrentState)
              << "\nSUPERVISOR_V2_PATH_CORRELATED_READ_ONLY="
              << (path_only ? "YES" : "NO")
              << "\nSUPERVISOR_V2_PID_CORRELATED="
              << (path_only ? observed.correlated_pid : 0)
              << "\nACTIVATION_VERIFIED=NO\n";
    return 0;
  }

  if (status.dwCurrentState != SERVICE_RUNNING)
    return blocked("SUPERVISOR_NOT_RUNNING");
  SERVICE_STATUS receipt{};
  if (!ControlService(service.get(), kManualUpdate, &receipt))
    return blocked("UPDATE_CONTROL_REJECTED");
  // Success means SCM delivered the request to the fixed service. A signed
  // transaction and authenticated device health receipt are still required.
  std::cout << "SUPERVISOR_V2_UPDATE_REQUEST=ACCEPTED\n"
            << "ACTIVATION_VERIFIED=NO\n";
  return 0;
}
