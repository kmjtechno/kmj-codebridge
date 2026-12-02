// Fixed native SCM executable; never a script loader or arbitrary dispatcher.
// This build intentionally has NO signer, release selection, activation,
// rollback, or remote command surface. It cannot be a production release until
// a separately audited, pinned Elite-signed transaction adapter is bound.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include "supervisor_core.hpp"
#include <chrono>

int wmain(int argc, wchar_t**) {
  // StartServiceCtrlDispatcherW permits no CLI-selected update action.
  // The separate owner-only kmj-supervisorctl implements fixed status/update.
  if (argc != 1) return ERROR_INVALID_PARAMETER;
  kmj::supervisor::UpdateLoop loop(
      []() noexcept { return kmj::supervisor::Outcome::recovery_required; },
      std::chrono::minutes(15));
  return kmj::supervisor::run_windows_service(loop);
}
