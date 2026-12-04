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
// interpretation or launch. Requires a connected FILE_FLAG_OVERLAPPED byte
// pipe from create_owner_pipe/open_owner_pipe and one in-flight operation
// per handle. Caller owns the handle and must close it after any error that
// may have read or written bytes; a partial frame must never be treated as
// the next message. These legacy functions retain their 64 KiB limit, not
// the owner-session protocol cap, and do not close caller handles.
void write_owner_frame(HANDLE pipe, std::span<const std::uint8_t> payload,
                       DWORD timeout_ms, HANDLE stop_event = nullptr);
std::vector<std::uint8_t> read_owner_frame(
    HANDLE pipe, DWORD timeout_ms, HANDLE stop_event = nullptr);

// Framing only for KMJ_NATIVE_OWNER_SESSION_V2: fixed 4096-byte cap from
// native_owner_session_protocol.hpp, checked at the length header before
// allocating or reading a payload. Bytes returned here are unauthenticated;
// no parsing, dispatch, admission, process custody or launch authority.
//
// The caller transfers sole ownership on constructor entry, including if
// validation throws. The pipe must already be connected and be an overlapped
// byte pipe opened by create_owner_pipe/open_owner_pipe. Pipe-kind validation
// cannot establish those opening flags, peer identity or custody. Anonymous
// pipes, IOCP association and concurrent use are unsupported. Do not perform
// read/write, cancellation, close, reconnect or duplication through another
// handle alias. The borrowed handle is for independent peer/process checks
// only, and is invalid after close or a failed operation.
//
// A frame uses one finite 1..30000 ms monotonic I/O deadline. An optional
// caller-owned stop event may be signalled by another thread, but must remain
// valid for the call. Cancellation joins its outstanding OVERLAPPED operation
// before releasing memory; driver completion is not a hard wall-clock bound.
// Every frame exception closes and permanently poisons this transport, even
// invalid local arguments before I/O. No partial bytes are returned. A caller
// rejecting a complete frame's codec/peer/transcript must also close(), abort
// its pending request and keep admission closed. No session-host wiring here.
class NativeOwnerSessionFrameTransport final {
 public:
  explicit NativeOwnerSessionFrameTransport(HANDLE owned_pipe);
  ~NativeOwnerSessionFrameTransport();
  NativeOwnerSessionFrameTransport(
      const NativeOwnerSessionFrameTransport&) = delete;
  NativeOwnerSessionFrameTransport& operator=(
      const NativeOwnerSessionFrameTransport&) = delete;
  NativeOwnerSessionFrameTransport(NativeOwnerSessionFrameTransport&&) = delete;
  NativeOwnerSessionFrameTransport& operator=(
      NativeOwnerSessionFrameTransport&&) = delete;

  std::vector<std::uint8_t> read_frame(
      DWORD timeout_ms, HANDLE stop_event = nullptr);
  void write_frame(std::span<const std::uint8_t> payload,
                   DWORD timeout_ms, HANDLE stop_event = nullptr);
  void close() noexcept;
  bool is_open() const noexcept;
  HANDLE borrowed_pipe() const noexcept;

 private:
  HANDLE pipe_ = INVALID_HANDLE_VALUE;
};

// Server calls after a complete client frame has been read. The Windows
// pipe client token, not a claimed SID or PID in a message, must match
// independently admitted owner and session. This does not authenticate
// the message or attest the client executable or gateway connection.
void require_owner_pipe_peer(HANDLE pipe, std::wstring_view owner_sid,
                             DWORD expected_session);
}  // namespace kmj::supervisor
#endif
