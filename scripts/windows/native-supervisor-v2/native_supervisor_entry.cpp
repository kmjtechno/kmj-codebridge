// Native SCM service: the read-only signed-current probe is installed.
// Activation, rollback and independent agent health remain separate gates.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include "supervisor_core.hpp"
#include "native_current_observer.hpp"
#include <chrono>

int wmain(int argc, wchar_t**) {
  // StartServiceCtrlDispatcherW permits no CLI-selected update action.
  // The separate owner-only kmj-supervisorctl implements fixed status/update.
  if (argc != 1) return ERROR_INVALID_PARAMETER;
  kmj::supervisor::UpdateLoop loop(
      []() noexcept { return kmj::supervisor::inspect_native_signed_current(); },
      std::chrono::minutes(15));
  return kmj::supervisor::run_windows_service(loop);
}
