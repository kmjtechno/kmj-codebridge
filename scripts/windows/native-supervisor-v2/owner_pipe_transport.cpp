#include "owner_pipe_transport.hpp"
#include "native_owner_session_protocol.hpp"
#include <sddl.h>
#include <array>
#include <stdexcept>
#include <string>

namespace kmj::supervisor {
namespace {
class Handle final {
 public:
  explicit Handle(HANDLE value) : value_(value) {}
  ~Handle() { if (value_ && value_ != INVALID_HANDLE_VALUE) CloseHandle(value_); }
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
  HANDLE get() const { return value_; }
 private:
  HANDLE value_;
};

class Deadline final {
 public:
  Deadline(DWORD timeout, HANDLE stop) : stop_(stop) {
    if (timeout == 0 || timeout > 30000)
      throw std::invalid_argument("WINDOWS_PIPE_TIMEOUT_INVALID");
    end_ = GetTickCount64() + timeout;
  }
  DWORD remaining() const {
    if (stop_ && WaitForSingleObject(stop_, 0) != WAIT_TIMEOUT)
      throw std::runtime_error("WINDOWS_PIPE_STOP_REQUESTED");
    const ULONGLONG now = GetTickCount64();
    if (now >= end_) throw std::runtime_error("WINDOWS_PIPE_TIMEOUT");
    return static_cast<DWORD>(end_ - now);
  }
  DWORD wait(HANDLE event, DWORD timeout) const {
    if (!stop_) return WaitForSingleObject(event, timeout);
    const HANDLE events[] = {stop_, event};
    const DWORD result = WaitForMultipleObjects(2, events, FALSE, timeout);
    return result == WAIT_OBJECT_0 + 1 ? WAIT_OBJECT_0 : WAIT_FAILED;
  }
 private:
  HANDLE stop_;
  ULONGLONG end_{};
};

void exact(HANDLE pipe, std::uint8_t* bytes, std::size_t size,
           bool writing, const Deadline& deadline) {
  while (size) {
    const DWORD left = deadline.remaining();
    Handle event(CreateEventW(nullptr, TRUE, FALSE, nullptr));
    if (!event.get()) throw std::runtime_error("WINDOWS_PIPE_EVENT_FAILED");
    OVERLAPPED op{};
    op.hEvent = event.get();
    DWORD count = 0;
    const BOOL complete =
        writing ? WriteFile(pipe, bytes, static_cast<DWORD>(size), &count, &op)
                : ReadFile(pipe, bytes, static_cast<DWORD>(size), &count, &op);
    if (!complete) {
      if (GetLastError() != ERROR_IO_PENDING)
        throw std::runtime_error("WINDOWS_PIPE_IO_FAILED");
      // Cancel and join the exact outstanding operation before destroying
      // its OVERLAPPED or caller buffer, including on shutdown. A failed
      // operation must be disconnected by the caller; never reuse a
      // partially consumed frame as a new message.
      if (deadline.wait(event.get(), left) != WAIT_OBJECT_0) {
        CancelIoEx(pipe, &op);
        GetOverlappedResult(pipe, &op, &count, TRUE);
        throw std::runtime_error("WINDOWS_PIPE_IO_CANCELLED_OR_TIMED_OUT");
      }
      if (!GetOverlappedResult(pipe, &op, &count, FALSE))
        throw std::runtime_error("WINDOWS_PIPE_IO_FAILED");
    }
    if (count == 0 || count > size)
      throw std::runtime_error("WINDOWS_PIPE_IO_INCOMPLETE");
    bytes += count;
    size -= count;
  }
  static_cast<void>(deadline.remaining());
}

void write_bounded_frame(HANDLE pipe, std::span<const std::uint8_t> payload,
                         std::size_t max_payload, DWORD timeout_ms,
                         HANDLE stop_event) {
  if (payload.empty() || payload.size() > max_payload)
    throw std::invalid_argument("WINDOWS_PIPE_FRAME_SIZE");
  Deadline deadline(timeout_ms, stop_event);
  const auto size = static_cast<std::uint32_t>(payload.size());
  std::array<std::uint8_t, 4> header{
      static_cast<std::uint8_t>(size),
      static_cast<std::uint8_t>(size >> 8),
      static_cast<std::uint8_t>(size >> 16),
      static_cast<std::uint8_t>(size >> 24)};
  // Use a private buffer so the caller cannot change the bytes mid-write.
  std::vector<std::uint8_t> copy(payload.begin(), payload.end());
  exact(pipe, header.data(), header.size(), true, deadline);
  exact(pipe, copy.data(), copy.size(), true, deadline);
}

std::vector<std::uint8_t> read_bounded_frame(
    HANDLE pipe, std::size_t max_payload, DWORD timeout_ms, HANDLE stop_event) {
  Deadline deadline(timeout_ms, stop_event);
  std::array<std::uint8_t, 4> header{};
  exact(pipe, header.data(), header.size(), false, deadline);
  const auto size = static_cast<std::uint32_t>(header[0]) |
                    (static_cast<std::uint32_t>(header[1]) << 8) |
                    (static_cast<std::uint32_t>(header[2]) << 16) |
                    (static_cast<std::uint32_t>(header[3]) << 24);
  // Reject the header before allocating any payload or waiting for its bytes.
  if (size == 0 || size > max_payload)
    throw std::runtime_error("WINDOWS_PIPE_FRAME_SIZE");
  std::vector<std::uint8_t> payload(size);
  exact(pipe, payload.data(), payload.size(), false, deadline);
  return payload;
}

class Impersonation final {
 public:
  explicit Impersonation(HANDLE pipe) {
    HANDLE prior = nullptr;
    if (OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, TRUE, &prior)) {
      CloseHandle(prior);
      throw std::runtime_error("WINDOWS_PIPE_THREAD_ALREADY_IMPERSONATING");
    }
    if (GetLastError() != ERROR_NO_TOKEN || !ImpersonateNamedPipeClient(pipe))
      throw std::runtime_error("WINDOWS_PIPE_PEER_TOKEN_UNAVAILABLE");
  }
  ~Impersonation() {
    // A privileged server must never continue processing while still
    // impersonating a client. No exceptions from this destructor.
    if (!RevertToSelf()) {
      TerminateProcess(GetCurrentProcess(), ERROR_ACCESS_DENIED);
      std::terminate();
    }
  }
  Impersonation(const Impersonation&) = delete;
  Impersonation& operator=(const Impersonation&) = delete;
};
}  // namespace

void write_owner_frame(HANDLE pipe, std::span<const std::uint8_t> payload,
                       DWORD timeout_ms, HANDLE stop_event) {
  write_bounded_frame(pipe, payload, kNativePipeFrameMax, timeout_ms, stop_event);
}

std::vector<std::uint8_t> read_owner_frame(HANDLE pipe, DWORD timeout_ms,
                                          HANDLE stop_event) {
  return read_bounded_frame(pipe, kNativePipeFrameMax, timeout_ms, stop_event);
}

NativeOwnerSessionFrameTransport::NativeOwnerSessionFrameTransport(
    HANDLE owned_pipe) : pipe_(owned_pipe) {
  DWORD flags = 0, mode = 0;
  if (!is_open() || GetFileType(pipe_) != FILE_TYPE_PIPE ||
      !GetNamedPipeInfo(pipe_, &flags, nullptr, nullptr, nullptr) ||
      !GetNamedPipeHandleStateW(pipe_, &mode, nullptr, nullptr, nullptr,
                                nullptr, 0) ||
      (flags & PIPE_TYPE_MESSAGE) != 0 ||
      (mode & (PIPE_READMODE_MESSAGE | PIPE_NOWAIT)) != 0) {
    close();
    throw std::invalid_argument("WINDOWS_OWNER_SESSION_PIPE_INVALID");
  }
}

NativeOwnerSessionFrameTransport::~NativeOwnerSessionFrameTransport() {
  close();
}

bool NativeOwnerSessionFrameTransport::is_open() const noexcept {
  return pipe_ && pipe_ != INVALID_HANDLE_VALUE;
}

HANDLE NativeOwnerSessionFrameTransport::borrowed_pipe() const noexcept {
  return pipe_;
}

void NativeOwnerSessionFrameTransport::close() noexcept {
  if (is_open()) CloseHandle(pipe_);
  pipe_ = INVALID_HANDLE_VALUE;
}

std::vector<std::uint8_t> NativeOwnerSessionFrameTransport::read_frame(
    DWORD timeout_ms, HANDLE stop_event) {
  if (!is_open())
    throw std::runtime_error("WINDOWS_OWNER_SESSION_TRANSPORT_CLOSED");
  try {
    return read_bounded_frame(pipe_, kNativeOwnerSessionFrameMax,
                              timeout_ms, stop_event);
  } catch (...) {
    close();
    throw;
  }
}

void NativeOwnerSessionFrameTransport::write_frame(
    std::span<const std::uint8_t> payload, DWORD timeout_ms, HANDLE stop_event) {
  if (!is_open())
    throw std::runtime_error("WINDOWS_OWNER_SESSION_TRANSPORT_CLOSED");
  try {
    write_bounded_frame(pipe_, payload, kNativeOwnerSessionFrameMax,
                        timeout_ms, stop_event);
  } catch (...) {
    close();
    throw;
  }
}

void require_owner_pipe_peer(HANDLE pipe, std::wstring_view owner_sid,
                             DWORD expected_session) {
  if (owner_sid.empty() || owner_sid.size() > 184 ||
      owner_sid.find(L'\0') != std::wstring_view::npos ||
      expected_session == 0 || expected_session == 0xffffffff)
    throw std::invalid_argument("WINDOWS_PIPE_PEER_SCOPE_INVALID");
  ULONG pipe_session = 0;
  if (!GetNamedPipeClientSessionId(pipe, &pipe_session) ||
      pipe_session != expected_session)
    throw std::runtime_error("WINDOWS_PIPE_PEER_SESSION_MISMATCH");
  Impersonation impersonation(pipe);
  HANDLE raw = nullptr;
  if (!OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, TRUE, &raw))
    throw std::runtime_error("WINDOWS_PIPE_PEER_TOKEN_UNAVAILABLE");
  Handle token(raw);
  DWORD session = 0, size = 0;
  if (!GetTokenInformation(token.get(), TokenSessionId, &session,
                           sizeof(session), &size) ||
      session != expected_session)
    throw std::runtime_error("WINDOWS_PIPE_PEER_SESSION_MISMATCH");
  size = 0;
  GetTokenInformation(token.get(), TokenUser, nullptr, 0, &size);
  if (size == 0 || size > 65536)
    throw std::runtime_error("WINDOWS_PIPE_PEER_TOKEN_UNAVAILABLE");
  std::vector<BYTE> data(size);
  if (!GetTokenInformation(token.get(), TokenUser, data.data(), size, &size))
    throw std::runtime_error("WINDOWS_PIPE_PEER_TOKEN_UNAVAILABLE");
  LPWSTR sid = nullptr;
  if (!ConvertSidToStringSidW(
          reinterpret_cast<TOKEN_USER*>(data.data())->User.Sid, &sid))
    throw std::runtime_error("WINDOWS_PIPE_PEER_TOKEN_UNAVAILABLE");
  const bool matches = owner_sid == sid;
  LocalFree(sid);
  if (!matches) throw std::runtime_error("WINDOWS_PIPE_PEER_OWNER_MISMATCH");
}
}  // namespace kmj::supervisor
