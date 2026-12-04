#include "owner_pipe_transport.hpp"
#include "native_owner_session_protocol.hpp"
#include <sddl.h>
#include <bcrypt.h>
#include <array>
#include <atomic>
#include <exception>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

using namespace kmj::supervisor;

namespace {
constexpr DWORD kIoTimeout = 3000;

void require(bool condition, const char* reason) {
  if (!condition) throw std::runtime_error(reason);
}

template <typename F>
void expect_code(F&& action, std::string_view expected,
                  std::string_view alternate = {}) {
  try {
    action();
  } catch (const std::exception& error) {
    if (error.what() == expected ||
        (!alternate.empty() && error.what() == alternate)) return;
    throw std::runtime_error("EXPECTED_" + std::string(expected) +
                             (alternate.empty() ? "" :
                              "_OR_" + std::string(alternate)) +
                             "_GOT_" + error.what());
  }
  throw std::runtime_error("MISSING_" + std::string(expected));
}

class Handle final {
 public:
  explicit Handle(HANDLE value = INVALID_HANDLE_VALUE) : value_(value) {}
  ~Handle() { reset(); }
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
  HANDLE get() const { return value_; }
  HANDLE release() { return std::exchange(value_, INVALID_HANDLE_VALUE); }
  void reset(HANDLE value = INVALID_HANDLE_VALUE) {
    if (value_ && value_ != INVALID_HANDLE_VALUE) CloseHandle(value_);
    value_ = value;
  }
 private:
  HANDLE value_;
};

// Exceptions in a peer thread are observed after joining, including when the
// test under observation throws. No detached thread can retain test handles.
class Worker final {
 public:
  template <typename F>
  explicit Worker(F&& action)
      : thread_([this, action = std::forward<F>(action)]() mutable {
          try { action(); }
          catch (...) { error_ = std::current_exception(); }
        }) {}
  ~Worker() { if (thread_.joinable()) thread_.join(); }
  Worker(const Worker&) = delete;
  Worker& operator=(const Worker&) = delete;
  void join() {
    if (thread_.joinable()) thread_.join();
    if (error_) std::rethrow_exception(error_);
  }
 private:
  std::exception_ptr error_;
  std::thread thread_;
};

std::wstring current_owner() {
  HANDLE raw = nullptr;
  require(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw) != FALSE,
          "TEST_OWNER_TOKEN");
  Handle token(raw);
  DWORD size = 0;
  GetTokenInformation(token.get(), TokenUser, nullptr, 0, &size);
  require(size > 0 && size <= 65536, "TEST_OWNER_TOKEN_SIZE");
  std::vector<BYTE> data(size);
  require(GetTokenInformation(token.get(), TokenUser, data.data(), size,
                               &size) != FALSE, "TEST_OWNER_TOKEN_USER");
  LPWSTR sid = nullptr;
  require(ConvertSidToStringSidW(
      reinterpret_cast<TOKEN_USER*>(data.data())->User.Sid, &sid) != FALSE,
      "TEST_OWNER_SID");
  const std::wstring owner(sid);
  LocalFree(sid);
  // Disposable ordinary-account pipes only, never an enrollment, SCM service,
  // protected session host or production agent. CI session 0 grants no owner
  // admission; these tests exercise byte transport, not peer authentication.
  require(owner.starts_with(L"S-1-5-21-") ||
          owner.starts_with(L"S-1-12-1-"), "TEST_ORDINARY_OWNER_REQUIRED");
  return owner;
}

class PipePair final {
 public:
  PipePair() {
    std::array<UCHAR, 16> random{};
    require(BCryptGenRandom(nullptr, random.data(),
                            static_cast<ULONG>(random.size()),
                            BCRYPT_USE_SYSTEM_PREFERRED_RNG) == 0,
            "TEST_PIPE_NAME_RANDOM");
    std::wstring name;
    constexpr wchar_t hex[] = L"0123456789abcdef";
    for (const auto byte : random) {
      name += hex[byte >> 4];
      name += hex[byte & 15];
    }
    server_.reset(create_owner_pipe(name, current_owner()));
    Handle event(CreateEventW(nullptr, TRUE, FALSE, nullptr));
    require(event.get() != nullptr, "TEST_CONNECT_EVENT");
    OVERLAPPED connection{};
    connection.hEvent = event.get();
    const BOOL connected = ConnectNamedPipe(server_.get(), &connection);
    bool pending = !connected && GetLastError() == ERROR_IO_PENDING;
    require(connected || pending, "TEST_CONNECT_START");
    try {
      // Exercise the existing exact, least-privilege client access mask.
      client_.reset(open_owner_pipe(name));
      if (pending) {
        require(WaitForSingleObject(event.get(), kIoTimeout) == WAIT_OBJECT_0,
                "TEST_CONNECT_WAIT");
        DWORD count = 0;
        require(GetOverlappedResult(server_.get(), &connection, &count,
                                    FALSE) != FALSE, "TEST_CONNECT_FINISH");
        pending = false;
      }
    } catch (...) {
      if (pending) {
        CancelIoEx(server_.get(), &connection);
        DWORD count = 0;
        GetOverlappedResult(server_.get(), &connection, &count, TRUE);
      }
      throw;
    }
  }
  HANDLE server() const { return server_.get(); }
  HANDLE client() const { return client_.get(); }
  HANDLE take_server() { return server_.release(); }
  HANDLE take_client() { return client_.release(); }
  void close_client() { client_.reset(); }
  void close_server() { server_.reset(); }
 private:
  Handle server_;
  Handle client_;
};

// Deliberately send raw bytes to test malformed/incomplete wire frames; do not
// route these through the encoder or through the frame function under test.
void send_raw(HANDLE pipe, std::span<const std::uint8_t> bytes) {
  require(!bytes.empty() && bytes.size() <= 65536, "TEST_RAW_SIZE");
  Handle event(CreateEventW(nullptr, TRUE, FALSE, nullptr));
  require(event.get() != nullptr, "TEST_RAW_EVENT");
  OVERLAPPED operation{};
  operation.hEvent = event.get();
  DWORD count = 0;
  if (!WriteFile(pipe, bytes.data(), static_cast<DWORD>(bytes.size()),
                  &count, &operation)) {
    require(GetLastError() == ERROR_IO_PENDING, "TEST_RAW_WRITE");
    if (WaitForSingleObject(event.get(), kIoTimeout) != WAIT_OBJECT_0) {
      CancelIoEx(pipe, &operation);
      GetOverlappedResult(pipe, &operation, &count, TRUE);
      throw std::runtime_error("TEST_RAW_WAIT");
    }
    require(GetOverlappedResult(pipe, &operation, &count, FALSE) != FALSE,
            "TEST_RAW_FINISH");
  }
  require(count == bytes.size(), "TEST_RAW_SHORT_WRITE");
}

std::array<std::uint8_t, 4> header(std::uint32_t size) {
  return {static_cast<std::uint8_t>(size),
          static_cast<std::uint8_t>(size >> 8),
          static_cast<std::uint8_t>(size >> 16),
          static_cast<std::uint8_t>(size >> 24)};
}

std::vector<std::uint8_t> payload(std::size_t size) {
  std::vector<std::uint8_t> bytes(size);
  for (std::size_t i = 0; i < size; ++i)
    bytes[i] = static_cast<std::uint8_t>(i * 37);
  return bytes;
}

void require_closed(NativeOwnerSessionFrameTransport& transport) {
  require(!transport.is_open() &&
          transport.borrowed_pipe() == INVALID_HANDLE_VALUE,
          "TEST_FAILED_TRANSPORT_RETAINED_HANDLE");
  const std::array<std::uint8_t, 1> byte{1};
  expect_code([&] { transport.read_frame(kIoTimeout); },
              "WINDOWS_OWNER_SESSION_TRANSPORT_CLOSED");
  expect_code([&] { transport.write_frame(byte, kIoTimeout); },
              "WINDOWS_OWNER_SESSION_TRANSPORT_CLOSED");
  transport.close();  // Explicit close is idempotent after failure.
}

void verify_exact_boundary_and_consecutive_frames() {
  PipePair pipes;
  NativeOwnerSessionFrameTransport server(pipes.take_server());
  NativeOwnerSessionFrameTransport client(pipes.take_client());
  require(server.is_open() && client.is_open(), "TEST_TRANSPORT_NOT_OPEN");
  const auto boundary = payload(kNativeOwnerSessionFrameMax);
  const std::array<std::uint8_t, 1> next{0xff};
  client.write_frame(boundary, kIoTimeout);
  client.write_frame(next, kIoTimeout);
  require(server.read_frame(kIoTimeout) == boundary, "TEST_BOUNDARY_REQUEST");
  require(server.read_frame(kIoTimeout) == std::vector<std::uint8_t>{0xff},
          "TEST_CONSECUTIVE_FRAME");
  server.write_frame(boundary, kIoTimeout);
  require(client.read_frame(kIoTimeout) == boundary, "TEST_BOUNDARY_RESPONSE");
  // Binary/NUL payload acceptance is intentional: a complete frame is not
  // canonical protocol or authenticated evidence until separate checks pass.
  server.close();
  require_closed(server);
}

void verify_header_rejected_without_payload() {
  for (const std::uint32_t size : {0u, 4097u, 65536u, 0xffffffffu}) {
    PipePair pipes;
    NativeOwnerSessionFrameTransport server(pipes.take_server());
    send_raw(pipes.client(), header(size));
    // Peer remains connected and deliberately never supplies any payload.
    // A timeout is a failure here: rejection must follow the header itself.
    expect_code([&] { server.read_frame(kIoTimeout); },
                "WINDOWS_PIPE_FRAME_SIZE");
    require_closed(server);
  }
}

void verify_write_cap_before_header() {
  for (const std::size_t size : {std::size_t{0},
                                kNativeOwnerSessionFrameMax + 1}) {
    PipePair pipes;
    NativeOwnerSessionFrameTransport client(pipes.take_client());
    const auto bytes = payload(size);
    expect_code([&] { client.write_frame(bytes, kIoTimeout); },
                "WINDOWS_PIPE_FRAME_SIZE");
    require_closed(client);
    DWORD available = 0;
    // If even a header escaped, the peer would have readable buffered data
    // instead of a closed, empty pipe.
    const BOOL peeked = PeekNamedPipe(pipes.server(), nullptr, 0, nullptr,
                                      &available, nullptr);
    require(!peeked && GetLastError() == ERROR_BROKEN_PIPE,
            "TEST_REJECTED_WRITE_EMITTED_BYTES");
  }
}

void verify_partial_disconnect() {
  const std::vector<std::vector<std::uint8_t>> fragments{
      {4, 0}, {4, 0, 0, 0, 7, 8}};
  for (const auto& fragment : fragments) {
    PipePair pipes;
    NativeOwnerSessionFrameTransport server(pipes.take_server());
    send_raw(pipes.client(), fragment);
    pipes.close_client();
    std::vector<std::uint8_t> result{0x7e};
    expect_code([&] { result = server.read_frame(kIoTimeout); },
                "WINDOWS_PIPE_IO_FAILED");
    require(result == std::vector<std::uint8_t>{0x7e},
            "TEST_PARTIAL_PAYLOAD_RETURNED");
    require_closed(server);
  }
}

void verify_partial_and_empty_timeout() {
  const std::vector<std::vector<std::uint8_t>> fragments{
      {}, {4, 0}, {4, 0, 0, 0, 7, 8}};
  for (const auto& fragment : fragments) {
    PipePair pipes;
    NativeOwnerSessionFrameTransport server(pipes.take_server());
    if (!fragment.empty()) send_raw(pipes.client(), fragment);
    // Scheduling may expire the deadline after immediate partial completion,
    // before the next ReadFile, or while waiting for that pending operation.
    expect_code([&] { server.read_frame(100); },
                "WINDOWS_PIPE_IO_CANCELLED_OR_TIMED_OUT", "WINDOWS_PIPE_TIMEOUT");
    require_closed(server);
  }
}

void verify_one_deadline_for_header_and_payload() {
  PipePair pipes;
  NativeOwnerSessionFrameTransport server(pipes.take_server());
  Handle start(CreateEventW(nullptr, TRUE, FALSE, nullptr));
  Handle finished(CreateEventW(nullptr, TRUE, FALSE, nullptr));
  require(start.get() && finished.get(), "TEST_DEADLINE_EVENTS");
  std::atomic<bool> header_sent{false};
  Worker writer([&] {
    require(WaitForSingleObject(start.get(), kIoTimeout) == WAIT_OBJECT_0,
            "TEST_DEADLINE_START");
    Sleep(600);
    send_raw(pipes.client(), header(1));
    header_sent.store(true);
    Sleep(600);
    // Each delay fits 1000 ms separately; together they exceed one frame's
    // budget. Resetting the budget after the header would incorrectly pass.
    if (WaitForSingleObject(finished.get(), 0) == WAIT_OBJECT_0) return;
    try {
      const std::array<std::uint8_t, 1> byte{1};
      send_raw(pipes.client(), byte);
    } catch (...) {
      // The reader may close between the finished-event check and WriteFile.
      if (WaitForSingleObject(finished.get(), 500) != WAIT_OBJECT_0) throw;
    }
  });
  require(SetEvent(start.get()) != FALSE, "TEST_DEADLINE_SIGNAL");
  std::string error;
  try { static_cast<void>(server.read_frame(1000)); }
  catch (const std::exception& failure) { error = failure.what(); }
  require(SetEvent(finished.get()) != FALSE, "TEST_DEADLINE_FINISH");
  writer.join();
  require(header_sent.load(), "TEST_HEADER_WAS_NOT_SENT");
  require(error == "WINDOWS_PIPE_IO_CANCELLED_OR_TIMED_OUT" ||
          error == "WINDOWS_PIPE_TIMEOUT",
          "TEST_FRAME_DEADLINE_WAS_RESET");
  require_closed(server);
}

void verify_stop_before_and_during_read() {
  {
    PipePair pipes;
    NativeOwnerSessionFrameTransport server(pipes.take_server());
    Handle stop(CreateEventW(nullptr, TRUE, TRUE, nullptr));
    require(stop.get() != nullptr, "TEST_ALREADY_STOP_EVENT");
    expect_code([&] { server.read_frame(kIoTimeout, stop.get()); },
                "WINDOWS_PIPE_STOP_REQUESTED");
    require_closed(server);
  }
  bool pending_cancel_observed = false;
  // Retry only on fresh pipes when scheduling cannot demonstrate the pending
  // path. An early STOP_REQUESTED alone must not pass this coverage check.
  for (unsigned attempt = 0; attempt < 3 && !pending_cancel_observed; ++attempt) {
    PipePair pipes;
    NativeOwnerSessionFrameTransport server(pipes.take_server());
    // Start an incomplete payload, then signal stop while read_frame waits.
    send_raw(pipes.client(), std::array<std::uint8_t, 5>{4, 0, 0, 0, 7});
    Handle stop(CreateEventW(nullptr, TRUE, FALSE, nullptr));
    Handle start(CreateEventW(nullptr, TRUE, FALSE, nullptr));
    require(stop.get() && start.get(), "TEST_PENDING_STOP_EVENTS");
    Worker stopper([&] {
      require(WaitForSingleObject(start.get(), kIoTimeout) == WAIT_OBJECT_0,
              "TEST_PENDING_STOP_START");
      Sleep(200);
      require(SetEvent(stop.get()) != FALSE, "TEST_PENDING_STOP_SIGNAL");
    });
    const ULONGLONG started = GetTickCount64();
    require(SetEvent(start.get()) != FALSE, "TEST_PENDING_READ_SIGNAL");
    std::string error;
    try { static_cast<void>(server.read_frame(kIoTimeout, stop.get())); }
    catch (const std::exception& failure) { error = failure.what(); }
    const ULONGLONG elapsed = GetTickCount64() - started;
    stopper.join();
    require_closed(server);
    require(error == "WINDOWS_PIPE_IO_CANCELLED_OR_TIMED_OUT" ||
            error == "WINDOWS_PIPE_STOP_REQUESTED", "TEST_PENDING_STOP_RESULT");
    require(WaitForSingleObject(stop.get(), 0) == WAIT_OBJECT_0,
            "TEST_PENDING_STOP_NOT_SIGNALLED");
    // A pending I/O cancellation, not an early stop or the full read timeout,
    // must actually have occurred. The 2 s margin tolerates CI scheduling; it
    // is a disposable-pipe test expectation, not a driver completion promise.
    pending_cancel_observed =
        error == "WINDOWS_PIPE_IO_CANCELLED_OR_TIMED_OUT" && elapsed < 2000;
  }
  require(pending_cancel_observed, "TEST_PENDING_CANCELLATION_NOT_OBSERVED");
}

void verify_invalid_timeout_poison() {
  for (const DWORD timeout : {0u, 30001u}) {
    for (const bool writing : {false, true}) {
      PipePair pipes;
      NativeOwnerSessionFrameTransport transport(pipes.take_server());
      const std::array<std::uint8_t, 1> byte{1};
      expect_code([&] {
        if (writing) transport.write_frame(byte, timeout);
        else static_cast<void>(transport.read_frame(timeout));
      }, "WINDOWS_PIPE_TIMEOUT_INVALID");
      require_closed(transport);
    }
  }
}

void verify_peer_closed_write_poison() {
  PipePair pipes;
  NativeOwnerSessionFrameTransport client(pipes.take_client());
  pipes.close_server();
  const std::array<std::uint8_t, 1> byte{1};
  expect_code([&] { client.write_frame(byte, kIoTimeout); },
              "WINDOWS_PIPE_IO_FAILED");
  require_closed(client);
}

void verify_constructor_takes_ownership() {
  for (const HANDLE invalid : std::array<HANDLE, 2>{nullptr, INVALID_HANDLE_VALUE}) {
    expect_code([&] { NativeOwnerSessionFrameTransport transport(invalid); },
                "WINDOWS_OWNER_SESSION_PIPE_INVALID");
  }
  const HANDLE event = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  require(event != nullptr, "TEST_WRONG_KIND_EVENT");
  expect_code([&] { NativeOwnerSessionFrameTransport transport(event); },
              "WINDOWS_OWNER_SESSION_PIPE_INVALID");
  DWORD flags = 0;
  require(!GetHandleInformation(event, &flags) &&
          GetLastError() == ERROR_INVALID_HANDLE, "TEST_REJECTED_HANDLE_LEAKED");
}

void verify_legacy_64k_compatibility() {
  static_assert(kNativePipeFrameMax == 65536);
  static_assert(kNativeOwnerSessionFrameMax == 4096);
  for (const std::size_t size : {kNativeOwnerSessionFrameMax + 1,
                                kNativePipeFrameMax}) {
    PipePair pipes;
    const auto bytes = payload(size);
    // 64 KiB plus the header may exceed the pipe quota; real concurrent I/O
    // exercises the boundary without relying on implementation buffer size.
    Worker writer([&] { write_owner_frame(pipes.client(), bytes, kIoTimeout); });
    require(read_owner_frame(pipes.server(), kIoTimeout) == bytes,
            "TEST_LEGACY_BOUNDARY");
    writer.join();
  }
  {
    PipePair pipes;
    const auto too_large = payload(kNativePipeFrameMax + 1);
    expect_code([&] { write_owner_frame(pipes.client(), too_large, kIoTimeout); },
                "WINDOWS_PIPE_FRAME_SIZE");
    // Legacy helpers still borrow, rather than take or poison, caller handles.
    const std::array<std::uint8_t, 1> byte{1};
    write_owner_frame(pipes.client(), byte, kIoTimeout);
    require(read_owner_frame(pipes.server(), kIoTimeout) ==
              std::vector<std::uint8_t>{1}, "TEST_LEGACY_OWNERSHIP_CHANGED");
  }
  {
    PipePair pipes;
    send_raw(pipes.client(), header(65537));
    expect_code([&] { read_owner_frame(pipes.server(), kIoTimeout); },
                "WINDOWS_PIPE_FRAME_SIZE");
  }
}

template <typename F>
void run_case(const char* name, F&& action) {
  try { action(); }
  catch (const std::exception& error) {
    std::cerr << "FRAME_TRANSPORT_CASE=" << name << " FAILED="
              << error.what() << '\n';
    throw;
  }
  std::cout << "FRAME_TRANSPORT_CASE=" << name << " PASS\n";
}
}  // namespace

int main() {
  try {
    run_case("exact_boundary_and_frames", verify_exact_boundary_and_consecutive_frames);
    run_case("oversize_header_without_payload", verify_header_rejected_without_payload);
    run_case("write_cap_before_header", verify_write_cap_before_header);
    run_case("partial_disconnect", verify_partial_disconnect);
    run_case("partial_and_empty_timeout", verify_partial_and_empty_timeout);
    run_case("single_frame_deadline", verify_one_deadline_for_header_and_payload);
    run_case("stop_before_and_during_read", verify_stop_before_and_during_read);
    run_case("invalid_timeout_poison", verify_invalid_timeout_poison);
    run_case("peer_closed_write_poison", verify_peer_closed_write_poison);
    run_case("constructor_ownership", verify_constructor_takes_ownership);
    run_case("legacy_64k", verify_legacy_64k_compatibility);
    std::cout << "NATIVE_OWNER_SESSION_FRAME_TRANSPORT_TEST=PASS\n";
    return 0;
  } catch (...) {
    return 1;
  }
}
