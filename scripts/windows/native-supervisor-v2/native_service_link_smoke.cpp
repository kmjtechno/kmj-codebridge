#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <chrono>
#include "supervisor_core.hpp"

// Offline SCM linkage fixture only. This program is NOT a signed native
// release artifact and must never be given the production image filename.
// A missing reviewed machine-local adapter must fail closed; a fabricated
// activated/current outcome would incorrectly greenlight a deployment.
namespace {
kmj::supervisor::Outcome refuse_unbound_transaction() noexcept {
  return kmj::supervisor::Outcome::recovery_required;
}
}  // namespace

int wmain(int argc, wchar_t** argv) {
  if (argc != 1 || argv == nullptr || argv[0] == nullptr)
    return ERROR_INVALID_PARAMETER;
  try {
    kmj::supervisor::UpdateLoop loop(
        refuse_unbound_transaction, std::chrono::hours(24));
    // The host only starts under the fixed Windows Service Control Manager.
    // Running this test binary as an ordinary console process cannot start
    // or change any service or enrolled agent.
    return kmj::supervisor::run_windows_service(loop);
  } catch (...) {
    return ERROR_GEN_FAILURE;
  }
}
