#pragma once
#ifdef _WIN32
#include "owner_pipe_security.hpp"
#include <cstddef>
#include <cstdint>
#include <span>
#include <vector>

namespace kmj::supervisor {
inline constexpr std::size_t kNativePipeFrameMax = 65536;

// Native V2 pipe only, not the legacy Node JSON-line listener. Each frame
// has a four-byte little-endian length and exact payload. Both operations
// share one monotonic deadline for the entire frame. No remote command
// interpretation or launch. One in-flight I/O operation per handle.
void write_owner_frame(HANDLE pipe, std::span<const std::uint8_t> payload,
                       DWORD timeout_ms, HANDLE stop_event = nullptr);
std::vector<std::uint8_t> read_owner_frame(
    HANDLE pipe, DWORD timeout_ms, HANDLE stop_event = nullptr);

// Server calls after a complete client frame has been read. The Windows
// pipe client token, not a claimed SID or PID in a message, must match
// independently admitted owner and session. This does not authenticate
// the message or attest the client executable or gateway connection.
void require_owner_pipe_peer(HANDLE pipe, std::wstring_view owner_sid,
                             DWORD expected_session);
}  // namespace kmj::supervisor
#endif
