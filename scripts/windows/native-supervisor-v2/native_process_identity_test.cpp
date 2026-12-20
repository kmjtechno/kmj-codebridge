#include "native_process_identity.hpp"
#include "native_service_status_readback.hpp"
#include <stdexcept>
#include <iostream>

using namespace kmj::supervisor;
namespace {
void require(bool value) {
  if (!value) throw std::runtime_error("SCM_PROCESS_IDENTITY_TEST_FAILED");
}
}  // namespace

int main() {
  try {
    // A successful fixed-buffer SCM query need not set pcbBytesNeeded.
    // Exercise the exact shared helper used by all production readbacks.
    const auto fake_service = reinterpret_cast<SC_HANDLE>(
        static_cast<ULONG_PTR>(1));
    SERVICE_STATUS_PROCESS status{};
    const auto successful = [&](SC_HANDLE service, SC_STATUS_TYPE level,
                                LPBYTE bytes, DWORD capacity, LPDWORD needed) {
      if (service != fake_service || level != SC_STATUS_PROCESS_INFO ||
          !bytes || !needed || capacity != sizeof(SERVICE_STATUS_PROCESS))
        return FALSE;
      auto* observed = reinterpret_cast<SERVICE_STATUS_PROCESS*>(bytes);
      observed->dwServiceType = SERVICE_WIN32_OWN_PROCESS;
      observed->dwCurrentState = SERVICE_RUNNING;
      observed->dwProcessId = 4321;
      // Do not write *needed: it has no success-result contract.
      return TRUE;
    };
    require(detail::read_native_service_status_with(
        successful, fake_service, status));
    require(status.dwServiceType == SERVICE_WIN32_OWN_PROCESS &&
            status.dwCurrentState == SERVICE_RUNNING &&
            status.dwProcessId == 4321);
    const auto failed = [&](SC_HANDLE service, SC_STATUS_TYPE level,
                            LPBYTE bytes, DWORD capacity, LPDWORD needed) {
      static_cast<void>(successful(service, level, bytes, capacity, needed));
      *needed = sizeof(SERVICE_STATUS_PROCESS);
      return FALSE;  // A written buffer cannot override failure.
    };
    require(!detail::read_native_service_status_with(
        failed, fake_service, status));
    require(status.dwCurrentState == 0 && status.dwProcessId == 0);
    require(!detail::read_native_service_status_with(
        successful, nullptr, status));
    require(status.dwCurrentState == 0 && status.dwProcessId == 0);
    constexpr auto trusted =
        L"C:\\Program Files\\KMJ\\kmj-supervisor-v2.exe";
    require(valid_expected_native_image_path(trusted));
    for (const auto* invalid : {
      L"",
      L"kmj-supervisor-v2.exe",
      L"\\\\machine\\KMJ\\kmj-supervisor-v2.exe",
      L"C:\\KMJ\\..\\kmj-supervisor-v2.exe",
      L"C:\\KMJ\\.\\kmj-supervisor-v2.exe",
      L"C:\\KMJ\\kmj-supervisor-v2.exe --update",
      L"C:\\KMJ\\kmj-supervisor-v2.exe:stream",
      L"C:\\KMJ\\kmj-supervisor-v2.exe\\other",
      L"C:/KMJ/kmj-supervisor-v2.exe",
      L"C:\\KMJ\\ kmj-supervisor-v2.exe",
    })
      require(!valid_expected_native_image_path(invalid));
    // Service account is LocalSystem; NT SERVICE is an enabled group SID.
    // Neither component is interchangeable or sufficient by itself.
    require(native_local_system_service_token_gate(true,true,true,true));
    for(int mask=0;mask<15;++mask) {
      require(!native_local_system_service_token_gate(
          (mask&1)!=0,(mask&2)!=0,(mask&4)!=0,(mask&8)!=0));
    }
    // During the SCM startup transition a service can only attest its
    // own START_PENDING process, never somebody else's or a RUNNING service.
    using Purpose = NativeScmIdentityPurpose;
    require(native_scm_identity_state_gate(
        SERVICE_START_PENDING,4321,4321,Purpose::own_start_pending));
    for(const DWORD state : {
      SERVICE_STOPPED,SERVICE_START_PENDING,SERVICE_STOP_PENDING,
      SERVICE_RUNNING,SERVICE_PAUSED}) {
      if(state!=SERVICE_START_PENDING)require(
          !native_scm_identity_state_gate(
              state,4321,4321,Purpose::own_start_pending));
    }
    require(!native_scm_identity_state_gate(
        SERVICE_START_PENDING,4321,4322,Purpose::own_start_pending));
    require(!native_scm_identity_state_gate(
        SERVICE_START_PENDING,0,0,Purpose::own_start_pending));
    require(!native_scm_identity_state_gate(
        SERVICE_START_PENDING,4,4,Purpose::own_start_pending));
    require(!native_scm_identity_state_gate(
        SERVICE_RUNNING,4321,4321,Purpose::own_start_pending));
    require(!native_scm_identity_state_gate(
        SERVICE_START_PENDING,4321,4321,Purpose::running_only));
    require(native_scm_identity_state_gate(
        SERVICE_RUNNING,4321,0,Purpose::running_only));
    // A future/invalid purpose may never inherit the START_PENDING exception.
    require(!native_scm_identity_state_gate(
        SERVICE_START_PENDING,4321,4321,static_cast<Purpose>(255)));
    require(!native_scm_identity_state_gate(
        SERVICE_RUNNING,4321,4321,static_cast<Purpose>(255)));
    // Owner manual update remains RUNNING-only despite the startup exception.
    // Only exact SCM RUNNING + nonzero PID + read-only image path correlation
    // may deliver a manual update tick. None of these grants signed install.
    constexpr NativeImageReadback correlated{
        NativeImageObservation::path_correlated_only, 4321, 123456};
    require(native_scm_update_path_gate(SERVICE_RUNNING, 4321, correlated));
    // PID 0-4 are not acceptable service instances, even if a forged
    // path-correlated observation echoes the same reserved PID.
    require(!native_scm_update_path_gate(SERVICE_RUNNING,1,
        {NativeImageObservation::path_correlated_only,1,123456}));
    require(!native_scm_update_path_gate(SERVICE_RUNNING,4,
        {NativeImageObservation::path_correlated_only,4,123456}));
    require(same_native_scm_instance(correlated,correlated));
    require(!same_native_scm_instance(correlated,
        {NativeImageObservation::path_correlated_only,4321,123457}));
    require(!same_native_scm_instance(correlated,
        {NativeImageObservation::path_correlated_only,4321,0}));
    require(!native_scm_update_path_gate(SERVICE_RUNNING,4321,
        {NativeImageObservation::path_correlated_only,4321,0}));
    require(!same_native_scm_instance(correlated,
        {NativeImageObservation::path_correlated_only,4322,123456}));
    require(!native_scm_update_path_gate(SERVICE_RUNNING, 0, correlated));
    require(!native_scm_update_path_gate(SERVICE_RUNNING, 9999, correlated));
    require(!native_scm_update_path_gate(SERVICE_STOPPED, 4321, correlated));
    require(!native_scm_update_path_gate(SERVICE_START_PENDING, 4321, correlated));
    require(!native_scm_update_path_gate(SERVICE_STOP_PENDING, 4321, correlated));
    require(!native_scm_update_path_gate(SERVICE_RUNNING, 4321,
        {NativeImageObservation::unavailable, 0}));
    require(!native_scm_update_path_gate(SERVICE_RUNNING, 4321,
        {NativeImageObservation::path_mismatch, 4321}));
    require(!native_scm_update_path_gate(SERVICE_RUNNING, 4321,
        {NativeImageObservation::process_unavailable, 4321}));
    require(!native_scm_update_path_gate(SERVICE_RUNNING, 4321,
        {NativeImageObservation::path_correlated_only, 0}));

    const auto invalid = observe_native_supervisor_scm_image(L"unsafe");
    require(invalid.state == NativeImageObservation::invalid_expected_path);
    require(invalid.correlated_pid == 0);
    // No test may create, start, stop or reconfigure an actual SCM service.
    // A valid-but-absent immutable image must never attest a running process.
    const auto missing = observe_native_supervisor_scm_image(
        L"C:\\No-Such-KMJ-Installation-839177\\kmj-supervisor-v2.exe");
    require(missing.state != NativeImageObservation::path_correlated_only);
    require(missing.correlated_pid == 0);
    std::cout << "SCM_PROCESS_PATH_NEGATIVE_TEST=PASS\n";
    return 0;
  } catch (...) {
    return 1;
  }
}
