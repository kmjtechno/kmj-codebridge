#pragma once
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <string>
#include <string_view>

namespace kmj::supervisor {
// The enrolled owner SID must be obtained independently from an admitted
// local TokenUser. Never accept an owner SID or pipe identity from RPC.
inline constexpr DWORD kOwnerPipeClientAccess =
    FILE_READ_DATA | FILE_WRITE_DATA | FILE_READ_ATTRIBUTES |
    READ_CONTROL | SYNCHRONIZE;
static_assert((kOwnerPipeClientAccess & FILE_CREATE_PIPE_INSTANCE) == 0);

class OwnerPipeSecurity final {
 public:
  explicit OwnerPipeSecurity(std::wstring_view owner_sid);
  ~OwnerPipeSecurity();
  OwnerPipeSecurity(const OwnerPipeSecurity&) = delete;
  OwnerPipeSecurity& operator=(const OwnerPipeSecurity&) = delete;
  SECURITY_ATTRIBUTES* attributes() noexcept { return &attributes_; }

 private:
  PSECURITY_DESCRIPTOR descriptor_ = nullptr;
  SECURITY_ATTRIBUTES attributes_{};
};

// Local protected enrollment identifier: exactly 32 lowercase hex characters.
// This allocates the FIRST overlapped byte-mode server instance, rejecting
// remote clients and namespace collisions. No fallback to an insecure DACL.
// The caller owns the returned handle and must implement authenticated,
// bounded, cancellable protocol I/O before admitting any command.
HANDLE create_owner_pipe(std::wstring_view enrollment_id,
                         std::wstring_view owner_sid);
// Client uses the same fixed enrollment name and exact individual access
// rights. Identification-only SQOS prevents server impersonation beyond
// identity inspection. No generic read/write or remote path fallback.
// Caller owns the handle; peer authentication is a separate requirement.
HANDLE open_owner_pipe(std::wstring_view enrollment_id);
}  // namespace kmj::supervisor
#endif
