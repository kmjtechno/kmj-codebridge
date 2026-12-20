#pragma once
#ifdef _WIN32
#include <windows.h>
#include <winsvc.h>

namespace kmj::supervisor {
namespace detail {
// QueryServiceStatusEx's pcbBytesNeeded is defined for
// ERROR_INSUFFICIENT_BUFFER, not as a success byte count. See:
// https://learn.microsoft.com/windows/win32/api/winsvc/nf-winsvc-queryservicestatusex
// Pass a full, zero-initialized fixed-size structure and trust it only on
// a successful API return. Preserve the caller's independent type, state,
// PID, token, signed bytes, process-instance and ACL checks.
// The injected query is an internal unit-test seam, not an RPC/CLI input.
template <typename Query>
bool read_native_service_status_with(
    Query query, SC_HANDLE service, SERVICE_STATUS_PROCESS& out) noexcept {
  out = {};
  if (!service) return false;
  SERVICE_STATUS_PROCESS observed{};
  DWORD bytes_needed = 0;
  if (!query(service, SC_STATUS_PROCESS_INFO,
             reinterpret_cast<LPBYTE>(&observed),
             static_cast<DWORD>(sizeof(observed)), &bytes_needed))
    return false;
  out = observed;
  return true;
}
}  // namespace detail

inline bool read_native_service_status(
    SC_HANDLE service, SERVICE_STATUS_PROCESS& out) noexcept {
  return detail::read_native_service_status_with(
      &::QueryServiceStatusEx, service, out);
}
}  // namespace kmj::supervisor
#endif
