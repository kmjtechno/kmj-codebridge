#include "owner_pipe_security.hpp"
#include <sddl.h>
#include <stdexcept>

namespace kmj::supervisor {
namespace {
class LocalAllocation final {
 public:
  explicit LocalAllocation(HLOCAL p) : p_(p) {}
  ~LocalAllocation() { if (p_) LocalFree(p_); }
  LocalAllocation(const LocalAllocation&) = delete;
  LocalAllocation& operator=(const LocalAllocation&) = delete;
 private:
  HLOCAL p_;
};

std::wstring canonical_account_sid(std::wstring_view value) {
  if (value.empty() || value.size() > 184 ||
      value.find(L'\0') != std::wstring_view::npos)
    throw std::invalid_argument("WINDOWS_OWNER_SID_INVALID");
  const std::wstring input(value);
  PSID sid = nullptr;
  if (!ConvertStringSidToSidW(input.c_str(), &sid))
    throw std::invalid_argument("WINDOWS_OWNER_SID_INVALID");
  LocalAllocation free_sid(sid);
  if (!IsValidSid(sid) || *GetSidSubAuthorityCount(sid) != 5)
    throw std::invalid_argument("WINDOWS_OWNER_SID_INVALID");
  LPWSTR canonical = nullptr;
  if (!ConvertSidToStringSidW(sid, &canonical))
    throw std::invalid_argument("WINDOWS_OWNER_SID_INVALID");
  LocalAllocation free_string(canonical);
  const std::wstring result(canonical);
  // Local/domain account and Entra account SID shapes only. The caller
  // must still prove this is the enrolled TokenUser, not merely a group.
  if (input != result ||
      !(result.starts_with(L"S-1-5-21-") ||
        result.starts_with(L"S-1-12-1-")))
    throw std::invalid_argument("WINDOWS_OWNER_SID_INVALID");
  return result;
}
std::wstring owner_pipe_name(std::wstring_view enrollment_id) {
  if (enrollment_id.size() != 32)
    throw std::invalid_argument("WINDOWS_OWNER_PIPE_ID_INVALID");
  for (const wchar_t c : enrollment_id)
    if (!((c >= L'0' && c <= L'9') || (c >= L'a' && c <= L'f')))
      throw std::invalid_argument("WINDOWS_OWNER_PIPE_ID_INVALID");
  return L"\\\\.\\pipe\\kmj-codebridge-v2-owner-" + std::wstring(enrollment_id);
}
}  // namespace

OwnerPipeSecurity::OwnerPipeSecurity(std::wstring_view owner_sid) {
  const auto owner = canonical_account_sid(owner_sid);
  // Protected DACL: SYSTEM and local administrators administer the service.
  // The owner receives individual duplex client rights, NOT generic write
  // (FILE_APPEND_DATA aliases FILE_CREATE_PIPE_INSTANCE for named pipes).
  static_assert(kOwnerPipeClientAccess == 0x00120083);
  const std::wstring sddl =
      L"D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;0x00120083;;;" + owner + L")";
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(
          sddl.c_str(), SDDL_REVISION_1, &descriptor_, nullptr))
    throw std::runtime_error("WINDOWS_OWNER_PIPE_DACL_FAILED");
  attributes_.nLength = sizeof(attributes_);
  attributes_.lpSecurityDescriptor = descriptor_;
  attributes_.bInheritHandle = FALSE;
}

OwnerPipeSecurity::~OwnerPipeSecurity() {
  if (descriptor_) LocalFree(descriptor_);
}

HANDLE create_owner_pipe(std::wstring_view enrollment_id,
                         std::wstring_view owner_sid) {
  const auto name = owner_pipe_name(enrollment_id);
  OwnerPipeSecurity security(owner_sid);
  const HANDLE pipe = CreateNamedPipeW(
      name.c_str(),
      PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE | FILE_FLAG_OVERLAPPED,
      PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
      1, 65536, 65536, 3000, security.attributes());
  if (pipe == INVALID_HANDLE_VALUE)
    throw std::runtime_error("WINDOWS_OWNER_PIPE_CREATE_FAILED");
  return pipe;
}
HANDLE open_owner_pipe(std::wstring_view enrollment_id) {
  const auto name = owner_pipe_name(enrollment_id);
  const HANDLE client = CreateFileW(
      name.c_str(), kOwnerPipeClientAccess, 0, nullptr, OPEN_EXISTING,
      FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION,
      nullptr);
  if (client == INVALID_HANDLE_VALUE)
    throw std::runtime_error("WINDOWS_OWNER_PIPE_CONNECT_FAILED");
  return client;
}
}  // namespace kmj::supervisor
