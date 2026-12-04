#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <winsvc.h>
#include <iostream>
#include <sddl.h>
#include <string>
#include <vector>
#include "owner_control.hpp"
#include "native_process_identity.hpp"
#include "native_service_install.hpp"
#include "native_update_directory_lock.hpp"
#include "native_owner_provision_input.hpp"
#include "native_msi_bootstrap_verify.hpp"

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

// A fresh Elite-signed grant's ownerSid is supplied by the locally pinned
// Node admission code. This native readback independently authenticates the
// actual elevated interactive Windows TokenUser; it neither starts a service
// nor validates the grant's signature and therefore cannot act alone.
bool exact_enrolled_owner_token(std::wstring_view expected_sid) {
  if(expected_sid.size()<20 || expected_sid.size()>184 ||
     !(expected_sid.starts_with(L"S-1-5-21-") ||
       expected_sid.starts_with(L"S-1-12-1-")) ||
     expected_sid.find(L'\\0')!=std::wstring_view::npos ||
     !is_elevated_owner())return false;
  for(const wchar_t ch:expected_sid)
    if(!((ch>=L'0' && ch<=L'9') || ch==L'-' || ch==L'S'))
      return false;
  DWORD session=0xffffffff;
  if(!ProcessIdToSessionId(GetCurrentProcessId(),&session) ||
     session==0 || session==0xffffffff)return false;
  HANDLE raw=nullptr;
  if(!OpenProcessToken(GetCurrentProcess(),TOKEN_QUERY,&raw))return false;
  struct TokenHandle final{
    HANDLE h;
    ~TokenHandle(){if(h)CloseHandle(h);}
  } token{raw};
  TOKEN_ELEVATION elevation{};
  DWORD returned=0;
  if(!GetTokenInformation(token.h,TokenElevation,&elevation,
       sizeof(elevation),&returned) ||
     returned!=sizeof(elevation) || !elevation.TokenIsElevated)
    return false;
  DWORD token_session=0xffffffff;
  if(!GetTokenInformation(token.h,TokenSessionId,&token_session,
        sizeof(token_session),&returned) ||
     returned!=sizeof(token_session) || token_session!=session)return false;
  DWORD needed=0;
  GetTokenInformation(token.h,TokenUser,nullptr,0,&needed);
  if(GetLastError()!=ERROR_INSUFFICIENT_BUFFER ||
     needed<sizeof(TOKEN_USER) || needed>65536)return false;
  std::vector<BYTE> bytes(needed);
  if(!GetTokenInformation(token.h,TokenUser,bytes.data(),needed,&needed) ||
     needed<sizeof(TOKEN_USER))return false;
  auto* user=reinterpret_cast<TOKEN_USER*>(bytes.data());
  if(!IsValidSid(user->User.Sid))return false;
  LPWSTR observed=nullptr;
  if(!ConvertSidToStringSidW(user->User.Sid,&observed))return false;
  const std::wstring_view actual(observed);
  const bool accepted=actual==expected_sid;
  LocalFree(observed);
  return accepted;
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
// This command only provisions a dormant service from held, pinned signed
// files and an Elite-enrolled elevated owner. No starting, replacing an
// existing service, creating a baseline, granting privileges or rollback.
// True first install is separate from legacy-journal upgrade and cannot
// invent a preexisting READY. It accepts only the fixed signed candidate
// tuple and an independently Elite-signed owner grant on local stdin.
int provision_first_dormant(int argc,wchar_t** argv) {
  if(argc!=11 || !is_elevated_owner())
    return blocked("FIRST_INSTALL_REQUIRES_ELEVATED_OWNER");
  std::array<std::wstring_view,9> args{};
  for(std::size_t i=0;i<args.size();++i)args[i]=argv[i+2];
  DormantProvisionInput input{};
  if(!parse_dormant_provision_input(args,input))
    return blocked("FIRST_INSTALL_CANDIDATE_INVALID");
  std::string grant,signature;
  if(!read_dormant_owner_grant(std::cin,grant,signature))
    return blocked("FIRST_INSTALL_OWNER_GRANT_REQUIRED");
  NativeOwnerEnrollmentGrant expected{};
  if(!parse_canonical_native_owner_enrollment(
        {reinterpret_cast<const std::uint8_t*>(grant.data()),grant.size()},
        expected))
    return blocked("FIRST_INSTALL_OWNER_GRANT_NONCANONICAL");
  auto lock=NativeUpdateDirectoryLock::acquire();
  if(!lock)return blocked("FIRST_INSTALL_PROTECTED_LOCK_UNAVAILABLE");
  const NativeJournalReservationCandidate candidate{
      input.sequence,input.revision,input.archive_sha256,input.manifest_sha256,
      input.pair_sha256,input.pair_slot,input.runtime_slot,input.archive_bytes};
  const auto result=lock->provision_first_signed_dormant_service(
      expected.device,expected.project,candidate,input.public_key,
      grant,signature);
  using R=NativeServiceProvisionResult;
  if(result==R::rollback_required || result==R::registration_failed) {
    lock->retain_for_recovery();
    return blocked("FIRST_INSTALL_RECOVERY_REQUIRED");
  }
  if(!lock->release())return blocked("FIRST_INSTALL_FENCE_RETAINED");
  if(result!=R::registration_verified_not_started)
    return blocked("FIRST_INSTALL_SIGNED_ADMISSION_UNVERIFIED");
  std::cout<<"SUPERVISOR_V2_FIRST_DORMANT_REGISTRATION=VERIFIED\n"
           <<"ACTIVATION_VERIFIED=NO\n"
           <<"AGENT_HEALTH_VERIFIED=NO\n";
  return 0;
}
int provision_dormant(int argc,wchar_t** argv,bool stage_grant) {
  if(argc!=11 || !is_elevated_owner())
    return blocked("ELEVATED_LOCAL_OWNER_AND_EXACT_CANDIDATE_REQUIRED");
  std::array<std::wstring_view,9> args{};
  for(std::size_t i=0;i<args.size();++i)args[i]=argv[i+2];
  DormantProvisionInput input{};
  if(!parse_dormant_provision_input(args,input))
    return blocked("NATIVE_CANDIDATE_ARGUMENTS_INVALID");
  std::string grant,signature;
  if(stage_grant && !read_dormant_owner_grant(std::cin,grant,signature))
    return blocked("OWNER_GRANT_INPUT_INVALID");
  auto lock=NativeUpdateDirectoryLock::acquire();
  if(!lock)return blocked("PROTECTED_UPDATE_LOCK_UNAVAILABLE");
  std::string before;
  NativeJournalLedgerObservation ledger{};
  if(!lock->read_protected_ready_journal(before,ledger)) {
    // No mutation occurred. A missing baseline must not strand a fresh
    // installation behind a recovery lock. Never fabricate a READY row.
    if(!lock->release())return blocked("PROTECTED_UPDATE_LOCK_RELEASE_FAILED");
    return blocked("PROTECTED_READY_BASELINE_REQUIRED");
  }
  const NativeJournalReservationCandidate candidate{
      input.sequence,input.revision,input.archive_sha256,input.manifest_sha256,
      input.pair_sha256,input.pair_slot,input.runtime_slot,input.archive_bytes};
  if(stage_grant && !lock->stage_owner_signed_reservation(
      before,ledger.device,ledger.project,candidate,input.public_key,
      grant,signature)) {
    // The staging implementation retains a fence on any ambiguous write.
    // release() only closes handles if that fence has already been retained.
    lock->release();
    return blocked("OWNER_GRANT_STAGE_NOT_ADMITTED");
  }
  const auto result=lock->provision_owner_admitted_dormant_service(
      before,ledger.device,ledger.project,candidate,input.public_key);
  using R=NativeServiceProvisionResult;
  if(result==R::rollback_required || result==R::registration_failed) {
    lock->retain_for_recovery();
    return blocked("DORMANT_INSTALL_RECOVERY_REQUIRED");
  }
  if(!lock->release())return blocked("DORMANT_INSTALL_FENCE_RETAINED");
  if(result!=R::registration_verified_not_started)
    return blocked("DORMANT_INSTALL_NOT_ADMITTED");
  std::cout<<"SUPERVISOR_V2_DORMANT_REGISTRATION=VERIFIED\n"
           <<"ACTIVATION_VERIFIED=NO\n"
           <<"LEGACY_SUPERVISOR_REMOVED=NO\n";
  return 0;
}
}  // namespace

int wmain(int argc, wchar_t** argv) {
  // Read-only owner TokenUser admission for exact fresh signed activation.
  // Neither this result nor admin privilege alone authorizes MSI execution.
  if(argc==3 && std::wstring_view(argv[1])==L"attest-activation-owner") {
    if(!exact_enrolled_owner_token(argv[2]))
      return blocked("ELEVATED_ENROLLED_OWNER_TOKEN_MISMATCH");
    std::cout<<"SUPERVISOR_V2_ACTIVATION_OWNER_TOKEN=VERIFIED\\n"
             <<"ACTIVATION_VERIFIED=NO\\n";
    return 0;
  }
  // Exact fixed read-only Windows Installer database check. This does NOT
  // start SCM, authorize a package or permit an arbitrary MSI path.
  if(argc==2 && std::wstring_view(argv[1])==L"inspect-bootstrap") {
    if(!is_elevated_owner())return blocked("ELEVATED_LOCAL_OWNER_REQUIRED");
    if(!observe_fixed_native_activation_msi())
      return blocked("SIGNED_NATIVE_BOOTSTRAP_MSI_TABLES_UNVERIFIED");
    std::cout<<"SUPERVISOR_V2_FIXED_MSI_TABLES=VERIFIED\n"
             <<"ACTIVATION_VERIFIED=NO\n";
    return 0;
  }
  if(argc>=2 && std::wstring_view(argv[1])==L"provision-first-with-grant")
    return provision_first_dormant(argc,argv);
  if(argc>=2 && std::wstring_view(argv[1])==L"provision-dormant")
    return provision_dormant(argc,argv,false);
  if(argc>=2 && std::wstring_view(argv[1])==L"provision-dormant-with-grant")
    return provision_dormant(argc,argv,true);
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
                            &bytes) || bytes < sizeof(status))
    return blocked("SERVICE_STATUS_UNVERIFIED");
  if (status.dwServiceType != SERVICE_WIN32_OWN_PROCESS)
    return blocked("SERVICE_TYPE_MISMATCH");

  // Read-only PID/path correlation is a necessary control-delivery gate,
  // never sufficient authorization for a signed transaction or activation.
  // Recheck after opening the exact fixed SCM service, before a manual tick.
  const std::wstring expected_image = fixed_native_service_image_path();
  const NativeImageReadback observed = expected_image.empty()
      ? NativeImageReadback{}
      : observe_native_supervisor_scm_image(expected_image);
  const bool path_only = native_scm_update_path_gate(
      status.dwCurrentState, status.dwProcessId, observed);

  if (command == OwnerCommand::status) {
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
  if (!path_only)
    return blocked("NATIVE_SCM_PID_PATH_NOT_CORRELATED");
  // Re-observe the fixed service after the initial cross-check so a
  // transitioned/replaced SCM process cannot inherit stale PID evidence.
  SERVICE_STATUS_PROCESS latest{};
  DWORD latest_bytes = 0;
  if (!QueryServiceStatusEx(service.get(), SC_STATUS_PROCESS_INFO,
                            reinterpret_cast<BYTE*>(&latest), sizeof(latest),
                            &latest_bytes) || latest_bytes < sizeof(latest) ||
      latest.dwServiceType != SERVICE_WIN32_OWN_PROCESS ||
      latest.dwCurrentState != SERVICE_RUNNING ||
      latest.dwProcessId != status.dwProcessId)
    return blocked("NATIVE_SCM_PROCESS_CHANGED");
  const auto latest_observation =
      observe_native_supervisor_scm_image(expected_image);
  if (!native_scm_update_path_gate(
          latest.dwCurrentState, latest.dwProcessId, latest_observation) ||
      !same_native_scm_instance(observed,latest_observation))
    return blocked("NATIVE_SCM_PID_PATH_NOT_CORRELATED");
  SERVICE_STATUS receipt{};
  if (!ControlService(service.get(), kManualUpdate, &receipt))
    return blocked("UPDATE_CONTROL_REJECTED");
  // Success means SCM delivered the request to the fixed service. A signed
  // transaction and authenticated device health receipt are still required.
  std::cout << "SUPERVISOR_V2_UPDATE_REQUEST=ACCEPTED\n"
            << "ACTIVATION_VERIFIED=NO\n";
  return 0;
}
