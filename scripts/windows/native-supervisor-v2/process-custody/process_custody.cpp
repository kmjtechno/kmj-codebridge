#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <sddl.h>
#include <vector>
#include <cstddef>
#include "process_custody.hpp"

namespace kmj::supervisor {
namespace {
struct Handle {
  HANDLE value;
  ~Handle() { if (value) CloseHandle(value); }
};
std::uint64_t ticks(FILETIME value) {
  return (static_cast<std::uint64_t>(value.dwHighDateTime) << 32) |
         value.dwLowDateTime;
}
std::optional<ProcessIdentity> inspect(HANDLE process) {
  if (WaitForSingleObject(process, 0) != WAIT_TIMEOUT) return std::nullopt;
  DWORD pid = GetProcessId(process);
  FILETIME created{}, exited{}, kernel{}, user{};
  if (pid <= 4 || !GetProcessTimes(process, &created, &exited, &kernel, &user))
    return std::nullopt;
  std::wstring image(32768, L'\0');
  DWORD length = static_cast<DWORD>(image.size());
  if (!QueryFullProcessImageNameW(process, 0, image.data(), &length) ||
      length == 0 || length >= image.size()) return std::nullopt;
  image.resize(length);

  HANDLE raw_token = nullptr;
  if (!OpenProcessToken(process, TOKEN_QUERY, &raw_token)) return std::nullopt;
  Handle token{raw_token};
  DWORD bytes = 0;
  if (GetTokenInformation(token.value, TokenUser, nullptr, 0, &bytes) ||
      GetLastError() != ERROR_INSUFFICIENT_BUFFER || bytes == 0 || bytes > 65536)
    return std::nullopt;
  std::vector<std::byte> token_user(bytes);
  if (!GetTokenInformation(token.value, TokenUser, token_user.data(), bytes,
                           &bytes)) return std::nullopt;
  const auto* identity = reinterpret_cast<const TOKEN_USER*>(token_user.data());
  if (!IsValidSid(identity->User.Sid)) return std::nullopt;
  LPWSTR sid = nullptr;
  if (!ConvertSidToStringSidW(identity->User.Sid, &sid)) return std::nullopt;
  struct SidCleanup {
    LPWSTR value;
    ~SidCleanup() { LocalFree(value); }
  } cleanup{sid};
  std::wstring owner(sid);
  DWORD session = 0;
  bytes = sizeof(session);
  if (!GetTokenInformation(token.value, TokenSessionId, &session,
                           sizeof(session), &bytes) ||
      bytes != sizeof(session)) return std::nullopt;

  // No PID reopen between checks. A process that exited during the
  // observation cannot be credited as the live expected process.
  if (WaitForSingleObject(process, 0) != WAIT_TIMEOUT ||
      GetProcessId(process) != pid) return std::nullopt;
  return ProcessIdentity{pid, ticks(created), session, image, owner};
}
bool same(const ProcessIdentity& a, const ProcessIdentity& b) {
  return a.pid == b.pid && a.creation_time == b.creation_time &&
         a.creation_time != 0 && a.session == b.session &&
         !a.image.empty() && !b.image.empty() && !a.owner_sid.empty() &&
         a.owner_sid == b.owner_sid && a.image.size() == b.image.size() &&
         a.image.size() <= 32768 &&
         b.image.find(L'\0') == std::wstring::npos &&
         CompareStringOrdinal(a.image.c_str(), static_cast<int>(a.image.size()),
                              b.image.c_str(), static_cast<int>(b.image.size()),
                              TRUE) == CSTR_EQUAL;
}
}  // namespace

ProcessCustody::ProcessCustody(void* handle) : handle_(handle) {}
ProcessCustody::~ProcessCustody() { if (handle_) CloseHandle(handle_); }

std::unique_ptr<ProcessCustody> ProcessCustody::bind(
    const ProcessIdentity& expected) {
  if (expected.pid <= 4 || expected.creation_time == 0 ||
      expected.image.empty() || expected.owner_sid.empty() ||
      expected.image.find(L'\0') != std::wstring::npos ||
      expected.owner_sid.find(L'\0') != std::wstring::npos) return nullptr;
  Handle process{OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE,
                             FALSE, expected.pid)};
  if (!process.value) return nullptr;
  auto actual = inspect(process.value);
  if (!actual || !same(*actual, expected)) return nullptr;
  auto result = std::unique_ptr<ProcessCustody>(new ProcessCustody(process.value));
  process.value = nullptr;
  return result;
}

bool ProcessCustody::still_matches(const ProcessIdentity& expected) const {
  const auto actual = inspect(handle_);
  return actual && same(*actual, expected);
}

ExitObservation ProcessCustody::wait_for_exit(std::uint32_t timeout_ms) const {
  if (timeout_ms > 30000) return ExitObservation::unverified;
  const auto result = WaitForSingleObject(handle_, timeout_ms);
  if (result == WAIT_OBJECT_0) return ExitObservation::exited;
  if (result == WAIT_TIMEOUT) return ExitObservation::still_running;
  return ExitObservation::unverified;
}

std::optional<ProcessIdentity> observe_process(std::uint32_t pid) {
  if (pid <= 4) return std::nullopt;
  Handle process{OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE,
                             FALSE, pid)};
  return process.value ? inspect(process.value) : std::nullopt;
}
}  // namespace kmj::supervisor
