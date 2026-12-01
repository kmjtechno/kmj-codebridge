#include "supervisor_core.hpp"
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <winsvc.h>
#include <atomic>
#include <mutex>
#include <thread>

namespace kmj::supervisor {
namespace {
constexpr wchar_t kServiceName[] = L"KMJ-CodeBridge-SupervisorV2";
constexpr DWORD kManualUpdate = 128;
UpdateLoop* active_loop = nullptr;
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
  switch (code) {
    case SERVICE_CONTROL_STOP:
    case SERVICE_CONTROL_SHUTDOWN:
      report(SERVICE_STOP_PENDING, NO_ERROR, 10000);
      active_loop->request_stop();
      return NO_ERROR;
    case SERVICE_CONTROL_INTERROGATE: {
      std::lock_guard lock(status_mutex);
      if (status_handle) SetServiceStatus(status_handle, &service_status);
      return NO_ERROR;
    }
    case kManualUpdate: {
      const auto result = active_loop->request_update();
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
        active_loop->run();
      } catch (...) {
        // E.g. stop received before worker started; never start a second loop.
        if (active_loop->state() != State::stopped) failed = true;
      }
      done = true;
    });
    report(SERVICE_RUNNING);
    while (!done.load()) {
      Sleep(250);
      bool pending;
      {
        std::lock_guard lock(status_mutex);
        pending = stop_pending;
      }
      if (pending) report(SERVICE_STOP_PENDING, NO_ERROR, 10000);
    }
    worker.join();
    report(SERVICE_STOPPED, failed ? ERROR_GEN_FAILURE : NO_ERROR);
  } catch (...) {
    active_loop->request_stop();
    report(SERVICE_STOPPED, ERROR_GEN_FAILURE);
  }
}
}  // namespace

int run_windows_service(UpdateLoop& loop) {
  if (dispatcher_active.exchange(true)) return ERROR_ALREADY_EXISTS;
  active_loop = &loop;
  // SCM is the only entry point; no interactive arbitrary command launcher.
  SERVICE_TABLE_ENTRYW table[] = {
      {const_cast<wchar_t*>(kServiceName), service_main}, {nullptr, nullptr}};
  const BOOL ok = StartServiceCtrlDispatcherW(table);
  const DWORD result = ok ? NO_ERROR : GetLastError();
  active_loop = nullptr;
  // A native host process admits exactly one SCM lifetime.
  return static_cast<int>(result);
}
}  // namespace kmj::supervisor
