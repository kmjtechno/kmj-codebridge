#include "supervisor_core.hpp"
#include "owner_control.hpp"
#include "native_broker_context.hpp"
#include "scm_startup_policy.hpp"
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <winsvc.h>
#include <atomic>
#include <mutex>
#include <thread>

namespace kmj::supervisor {
namespace {
std::atomic<UpdateLoop*> active_loop{nullptr};
std::atomic<bool> dispatcher_active{false};
SERVICE_STATUS_HANDLE status_handle = nullptr;
SERVICE_STATUS service_status{};
std::mutex status_mutex;
bool stop_pending = false;

void report(DWORD state, DWORD error = NO_ERROR, DWORD hint = 0) {
  std::lock_guard lock(status_mutex);
  // A STOP received during startup must never be overwritten by RUNNING.
  if (stop_pending && state == SERVICE_RUNNING) return;
  if (state == SERVICE_STOP_PENDING) stop_pending = true;
  service_status.dwServiceType = SERVICE_WIN32_OWN_PROCESS;
  service_status.dwCurrentState = state;
  service_status.dwControlsAccepted =
      state == SERVICE_RUNNING ? SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN : 0;
  service_status.dwWin32ExitCode = error;
  service_status.dwServiceSpecificExitCode = 0;
  service_status.dwWaitHint = hint;
  if (state == SERVICE_START_PENDING || state == SERVICE_STOP_PENDING)
    ++service_status.dwCheckPoint;
  else
    service_status.dwCheckPoint = 0;
  if (status_handle) SetServiceStatus(status_handle, &service_status);
}

DWORD WINAPI control(DWORD code, DWORD, void*, void*) {
  auto* loop = active_loop.load(std::memory_order_acquire);
  if (!loop) return ERROR_SERVICE_NOT_ACTIVE;
  switch (code) {
    case SERVICE_CONTROL_STOP:
    case SERVICE_CONTROL_SHUTDOWN:
      report(SERVICE_STOP_PENDING, NO_ERROR, 10000);
      loop->request_stop();
      return NO_ERROR;
    case SERVICE_CONTROL_INTERROGATE: {
      std::lock_guard lock(status_mutex);
      if (status_handle) SetServiceStatus(status_handle, &service_status);
      return NO_ERROR;
    }
    case kManualUpdate: {
      const auto result = loop->request_update();
      if (result == Request::stopping) return ERROR_SERVICE_CANNOT_ACCEPT_CTRL;
      if (result == Request::recovery_required) return ERROR_BUSY;
      return NO_ERROR;
    }
    default:
      return ERROR_CALL_NOT_IMPLEMENTED;
  }
}

void WINAPI service_main(DWORD argc, wchar_t**) {
  status_handle = RegisterServiceCtrlHandlerExW(kServiceName, control, nullptr);
  if (!status_handle) return;
  auto* loop = active_loop.load(std::memory_order_acquire);
  if (!loop) {
    report(SERVICE_STOPPED, ERROR_SERVICE_NOT_ACTIVE);
    return;
  }
  if (!observe_native_broker_context()) {
    report(SERVICE_STOPPED, ERROR_ACCESS_DENIED);
    return;
  }
  report(SERVICE_START_PENDING, NO_ERROR, 10000);
  // No service startup arguments beyond the SCM-provided service name.
  if (argc != 1) {
    report(SERVICE_STOPPED, ERROR_INVALID_PARAMETER);
    return;
  }

  std::atomic<bool> done{false};
  std::atomic<bool> failed{false};
  try {
    std::thread worker([&] {
      try {
        loop->run();
      } catch (...) {
        // E.g. stop received before worker started; never start a second loop.
        if (loop->state() != State::stopped) failed = true;
      }
      done = true;
    });
    // A worker/thread handle is not a live-health signal. The first fixed
    // signed transaction must complete successfully before SCM says RUNNING.
    // An unbound/failed adapter remains START_PENDING then fails closed.
    bool startup_accepted = false;
    bool startup_expired = false;
    unsigned pending_polls = 0;
    const auto admission_begin = std::chrono::steady_clock::now();
    while (!done.load()) {
      const auto elapsed = std::chrono::steady_clock::now() - admission_begin;
      const auto decision =
          scm_startup_decision(loop->startup_result(), loop->state(),
                               done.load(), elapsed);
      if (decision == ScmStartupDecision::accept) {
        startup_accepted = true;
        break;
      }
      if (decision == ScmStartupDecision::stop) {
        startup_expired = elapsed >= kScmStartupAdmissionLimit;
        break;
      }
      Sleep(100);
      if (++pending_polls % 20 == 0)
        report(SERVICE_START_PENDING, NO_ERROR, 10000);
    }
    bool recovery_required = !startup_accepted;
    if (startup_accepted) {
      report(SERVICE_RUNNING);
    } else {
      // A stalled first transaction remains fail-closed. No forced thread
      // termination: the trusted native transaction owns its journal fence.
      report(SERVICE_STOP_PENDING,
             startup_expired ? ERROR_TIMEOUT : ERROR_INVALID_DATA, 10000);
      loop->request_stop();
    }
    while (!done.load()) {
      Sleep(250);
      // The unbound signed adapter must never remain RUNNING indefinitely.
      // A recovery-required outcome is terminal for this SCM instance;
      // request_stop also releases UpdateLoop's faulted wait state.
      if (scm_recovery_stop_transition(recovery_required, loop->state())) {
        recovery_required = true;
        report(SERVICE_STOP_PENDING, ERROR_INVALID_DATA, 10000);
        loop->request_stop();
      }
      // A blocked transaction cannot invent cleanup progress: STOP_PENDING
      // checkpoints are not incremented just because this loop woke up.
      // If the journal transaction remains hung, the SCM must be allowed to
      // detect that no independently verified progress has occurred.
    }
    worker.join();
    report(SERVICE_STOPPED,
           recovery_required
               ? (startup_expired ? ERROR_TIMEOUT : ERROR_INVALID_DATA)
               : (failed ? ERROR_GEN_FAILURE : NO_ERROR));
  } catch (...) {
    loop->request_stop();
    report(SERVICE_STOPPED, ERROR_GEN_FAILURE);
  }
}
}  // namespace

int run_windows_service(UpdateLoop& loop) {
  if (dispatcher_active.exchange(true)) return ERROR_ALREADY_EXISTS;
  active_loop.store(&loop, std::memory_order_release);
  // SCM is the only entry point; no interactive arbitrary command launcher.
  SERVICE_TABLE_ENTRYW table[] = {
      {const_cast<wchar_t*>(kServiceName), service_main}, {nullptr, nullptr}};
  const BOOL ok = StartServiceCtrlDispatcherW(table);
  const DWORD result = ok ? NO_ERROR : GetLastError();
  active_loop.store(nullptr, std::memory_order_release);
  // A native host process admits exactly one SCM lifetime.
  return static_cast<int>(result);
}
}  // namespace kmj::supervisor
