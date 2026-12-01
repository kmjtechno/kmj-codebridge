#include "owner_pipe_security.hpp"
#include "owner_pipe_transport.hpp"
#include <sddl.h>
#include <iostream>
#include <stdexcept>
#include <vector>
#include <cstdio>

using namespace kmj::supervisor;

namespace {
void require(bool condition) {
  if (!condition) throw std::runtime_error("PIPE_SECURITY_TEST_FAILED");
}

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

std::wstring current_owner() {
  HANDLE raw = nullptr;
  require(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw) != FALSE);
  Handle token(raw);
  DWORD bytes = 0;
  GetTokenInformation(token.get(), TokenUser, nullptr, 0, &bytes);
  require(bytes > 0 && bytes <= 65536);
  std::vector<BYTE> data(bytes);
  require(GetTokenInformation(token.get(), TokenUser, data.data(), bytes,
                              &bytes) != FALSE);
  LPWSTR sid = nullptr;
  require(ConvertSidToStringSidW(
      reinterpret_cast<TOKEN_USER*>(data.data())->User.Sid, &sid) != FALSE);
  std::wstring result(sid);
  LocalFree(sid);
  return result;
}

void verify_real_pipe() {
  const auto owner = current_owner();
  // CI uses a disposable ordinary Windows account. Never create an
  // enrollment pipe for a machine/service identity.
  require(owner.starts_with(L"S-1-5-21-") ||
          owner.starts_with(L"S-1-12-1-"));
  wchar_t name[33]{};
  require(swprintf_s(name, 33, L"%016llx%016llx",
                      static_cast<unsigned long long>(GetCurrentProcessId()),
                      static_cast<unsigned long long>(GetTickCount64())) == 32);
  Handle server(create_owner_pipe(name, owner));
  Handle event(CreateEventW(nullptr, TRUE, FALSE, nullptr));
  require(event.get() != nullptr);
  OVERLAPPED connection{};
  connection.hEvent = event.get();
  const BOOL connected = ConnectNamedPipe(server.get(), &connection);
  const DWORD error = connected ? ERROR_SUCCESS : GetLastError();
  require(connected || error == ERROR_IO_PENDING);
  try {
    Handle client(open_owner_pipe(name));
    if (!connected) {
      require(WaitForSingleObject(event.get(), 3000) == WAIT_OBJECT_0);
      DWORD transferred = 0;
      require(GetOverlappedResult(server.get(), &connection, &transferred,
                                  FALSE) != FALSE);
    }
    ULONG client_pid = 0, server_pid = 0;
    require(GetNamedPipeClientProcessId(server.get(), &client_pid) != FALSE);
    require(GetNamedPipeServerProcessId(client.get(), &server_pid) != FALSE);
    require(client_pid == GetCurrentProcessId() &&
            server_pid == GetCurrentProcessId());
    const std::vector<std::uint8_t> request{1, 2, 3, 4};
    write_owner_frame(client.get(), request, 3000);
    require(read_owner_frame(server.get(), 3000) == request);
    DWORD session = 0;
    require(ProcessIdToSessionId(GetCurrentProcessId(), &session) != FALSE);
    // Windows hosted CI can run in session 0. Test the pipe framing there
    // without treating a service session as an admitted interactive owner.
    if (session != 0) {
      require_owner_pipe_peer(server.get(), owner, session);
      bool wrong_owner_rejected = false;
      try {
        require_owner_pipe_peer(server.get(), L"S-1-5-21-1-2-3-4", session);
      } catch (const std::runtime_error&) { wrong_owner_rejected = true; }
      require(wrong_owner_rejected);
      HANDLE impersonated = nullptr;
      require(!OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, TRUE, &impersonated));
      require(GetLastError() == ERROR_NO_TOKEN);
    }
    const std::vector<std::uint8_t> response{5, 6, 7};
    write_owner_frame(server.get(), response, 3000);
    require(read_owner_frame(client.get(), 3000) == response);
    Handle stop(CreateEventW(nullptr, TRUE, TRUE, nullptr));
    require(stop.get() != nullptr);
    bool stopped = false;
    try { read_owner_frame(server.get(), 3000, stop.get()); }
    catch (const std::runtime_error&) { stopped = true; }
    require(stopped);
    bool timed_out = false;
    try { read_owner_frame(server.get(), 50); }
    catch (const std::runtime_error&) { timed_out = true; }
    require(timed_out);
    bool duplicate_rejected = false;
    try { Handle duplicate(create_owner_pipe(name, owner)); }
    catch (const std::runtime_error&) { duplicate_rejected = true; }
    require(duplicate_rejected);
  } catch (...) {
    if (!connected) {
      CancelIoEx(server.get(), &connection);
      DWORD transferred = 0;
      GetOverlappedResult(server.get(), &connection, &transferred, TRUE);
    }
    throw;
  }
}

void verify_acl() {
  constexpr auto owner = L"S-1-5-21-123-456-789-1001";
  OwnerPipeSecurity security(owner);
  auto* attributes = security.attributes();
  require(attributes->bInheritHandle == FALSE);
  BOOL present = FALSE, defaulted = TRUE;
  PACL acl = nullptr;
  require(GetSecurityDescriptorDacl(attributes->lpSecurityDescriptor,
                                    &present, &acl, &defaulted) != FALSE);
  require(present && acl && !defaulted && acl->AceCount == 3);
  SECURITY_DESCRIPTOR_CONTROL control{};
  DWORD revision = 0;
  require(GetSecurityDescriptorControl(attributes->lpSecurityDescriptor,
                                       &control, &revision) != FALSE);
  require((control & SE_DACL_PROTECTED) != 0);
  const wchar_t* expected[] = {L"S-1-5-18", L"S-1-5-32-544", owner};
  for (DWORD index = 0; index < 3; ++index) {
    void* raw = nullptr;
    require(GetAce(acl, index, &raw) != FALSE);
    const auto* ace = static_cast<ACCESS_ALLOWED_ACE*>(raw);
    require(ace->Header.AceType == ACCESS_ALLOWED_ACE_TYPE);
    PSID sid = nullptr;
    require(ConvertStringSidToSidW(expected[index], &sid) != FALSE);
    const bool matches = EqualSid(sid, const_cast<DWORD*>(&ace->SidStart));
    LocalFree(sid);
    require(matches);
    if (index == 2) {
      require(ace->Mask == kOwnerPipeClientAccess);
      require((ace->Mask & FILE_CREATE_PIPE_INSTANCE) == 0);
      require((ace->Mask & (WRITE_DAC | WRITE_OWNER | GENERIC_WRITE)) == 0);
    } else {
      require(ace->Mask == GENERIC_ALL);
    }
  }
}
}  // namespace

int main() {
  try {
    verify_acl();
    verify_real_pipe();
    OwnerPipeSecurity entra(L"S-1-12-1-111-222-333-444");
    require(entra.attributes()->lpSecurityDescriptor != nullptr);
    for (const auto* bad : {L"S-1-1-0", L"S-1-5-18", L"S-1-5-32-544",
                            L"S-1-5-21-1-2-3-4)(A;;GA;;;WD", L""}) {
      bool rejected = false;
      try { OwnerPipeSecurity security(bad); }
      catch (const std::invalid_argument&) { rejected = true; }
      require(rejected);
    }
    bool rejected = false;
    try {
      const auto pipe = create_owner_pipe(L"../foreign", L"S-1-5-21-1-2-3-4");
      CloseHandle(pipe);
    } catch (const std::invalid_argument&) { rejected = true; }
    require(rejected);
    std::cout << "OWNER_PIPE_DACL_TEST=PASS\n";
    return 0;
  } catch (...) {
    return 1;
  }
}
