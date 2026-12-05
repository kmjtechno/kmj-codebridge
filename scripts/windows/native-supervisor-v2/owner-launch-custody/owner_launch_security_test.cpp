#include "owner_launch_security.hpp"
#include <aclapi.h>
#include <sddl.h>
#include <array>
#include <cstddef>
#include <cstring>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

using namespace kmj::supervisor;
namespace {
void require(bool ok, const char* code) {
  if (!ok) throw std::runtime_error(code);
}
struct Handle final {
  HANDLE value = nullptr;
  ~Handle() { if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value); }
  Handle() = default;
  explicit Handle(HANDLE v) : value(v) {}
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
};
struct Local final {
  HLOCAL value = nullptr;
  ~Local() { if (value) LocalFree(value); }
};
struct Impersonation final {
  explicit Impersonation(HANDLE token) {
    require(ImpersonateLoggedOnUser(token), "ATTACKER_IMPERSONATION_FAILED");
  }
  ~Impersonation() {
    if (!RevertToSelf()) std::terminate();
  }
};
std::vector<std::byte> information(HANDLE token, TOKEN_INFORMATION_CLASS kind) {
  DWORD size = 0;
  GetTokenInformation(token, kind, nullptr, 0, &size);
  require(GetLastError() == ERROR_INSUFFICIENT_BUFFER && size > 0 &&
          size <= 65536, "TOKEN_SIZE_FAILED");
  std::vector<std::byte> result(size);
  require(GetTokenInformation(token, kind, result.data(), size, &size),
          "TOKEN_INFORMATION_FAILED");
  return result;
}
template <typename T> T scalar(HANDLE token, TOKEN_INFORMATION_CLASS kind) {
  T value{};
  DWORD size = 0;
  require(GetTokenInformation(token, kind, &value, sizeof(value), &size) &&
          size == sizeof(value), "TOKEN_SCALAR_FAILED");
  return value;
}
std::wstring sid_string(PSID sid) {
  LPWSTR raw = nullptr;
  require(IsValidSid(sid) && ConvertSidToStringSidW(sid, &raw), "SID_FAILED");
  Local memory{raw};
  return raw;
}
std::wstring token_user(HANDLE token) {
  const auto data = information(token, TokenUser);
  return sid_string(reinterpret_cast<const TOKEN_USER*>(data.data())->User.Sid);
}
std::wstring token_owner(HANDLE token) {
  const auto data = information(token, TokenOwner);
  return sid_string(reinterpret_cast<const TOKEN_OWNER*>(data.data())->Owner);
}
std::wstring object_security(HANDLE object) {
  PSECURITY_DESCRIPTOR raw = nullptr;
  require(GetSecurityInfo(object, SE_KERNEL_OBJECT,
      OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
      nullptr, nullptr, nullptr, nullptr, &raw) == ERROR_SUCCESS,
      "OBJECT_SECURITY_READ_FAILED");
  Local descriptor{raw};
  LPWSTR text = nullptr;
  require(ConvertSecurityDescriptorToStringSecurityDescriptorW(raw,
      SDDL_REVISION_1, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
      &text, nullptr), "SECURITY_TEXT_FAILED");
  Local cleanup{text};
  return text;
}
std::wstring object_owner(HANDLE object) {
  PSECURITY_DESCRIPTOR raw = nullptr;
  PSID owner = nullptr;
  require(GetSecurityInfo(object, SE_KERNEL_OBJECT, OWNER_SECURITY_INFORMATION,
      &owner, nullptr, nullptr, nullptr, &raw) == ERROR_SUCCESS,
      "OBJECT_OWNER_READ_FAILED");
  Local cleanup{raw};
  return sid_string(owner);
}
std::vector<std::byte> default_acl_bytes(HANDLE token) {
  const auto data = information(token, TokenDefaultDacl);
  const auto acl = reinterpret_cast<const TOKEN_DEFAULT_DACL*>(data.data())->DefaultDacl;
  require(acl && IsValidAcl(acl), "DEFAULT_DACL_FAILED");
  const auto* first = reinterpret_cast<const std::byte*>(acl);
  return {first, first + acl->AclSize};
}
struct Descriptor final {
  PSECURITY_DESCRIPTOR value = nullptr;
  explicit Descriptor(const std::wstring& sddl) {
    require(ConvertStringSecurityDescriptorToSecurityDescriptorW(
        sddl.c_str(), SDDL_REVISION_1, &value, nullptr), "TEST_SDDL_FAILED");
  }
  ~Descriptor() { if (value) LocalFree(value); }
  SECURITY_ATTRIBUTES attributes() const {
    return {sizeof(SECURITY_ATTRIBUTES), value, FALSE};
  }
  PACL acl() const {
    PACL value_acl = nullptr;
    BOOL present = FALSE, defaulted = FALSE;
    require(GetSecurityDescriptorDacl(value, &present, &value_acl, &defaulted) &&
        present && value_acl, "TEST_DACL_FAILED");
    return value_acl;
  }
};
void set_default(HANDLE token, PACL acl) {
  TOKEN_DEFAULT_DACL value{acl};
  require(SetTokenInformation(token, TokenDefaultDacl, &value, sizeof(value)),
          "TEST_SET_DEFAULT_FAILED");
}
void set_owner(HANDLE token, const std::wstring& sid) {
  PSID raw = nullptr;
  require(ConvertStringSidToSidW(sid.c_str(), &raw), "TEST_OWNER_SID_FAILED");
  Local cleanup{raw};
  TOKEN_OWNER owner{raw};
  require(SetTokenInformation(token, TokenOwner, &owner, sizeof(owner)),
          "TEST_SET_TOKEN_OWNER_FAILED");
}
bool same_luid(LUID a, LUID b) {
  return a.LowPart == b.LowPart && a.HighPart == b.HighPart;
}
void verify_attacker(HANDLE token, const NativeOwnerTokenBinding& binding) {
  require(token_user(token) == binding.owner_sid &&
      scalar<DWORD>(token, TokenSessionId) == binding.session &&
      token_owner(token) == binding.owner_sid, "ATTACKER_IDENTITY_INVALID");
  const auto data = information(token, TokenGroups);
  const auto* groups = reinterpret_cast<const TOKEN_GROUPS*>(data.data());
  for (DWORD i = 0; i < groups->GroupCount; ++i) {
    if (sid_string(groups->Groups[i].Sid) == L"S-1-5-32-544")
      require((groups->Groups[i].Attributes & SE_GROUP_USE_FOR_DENY_ONLY) &&
          !(groups->Groups[i].Attributes & SE_GROUP_ENABLED),
          "ATTACKER_ADMIN_STILL_ENABLED");
  }
  const auto privileges = information(token, TokenPrivileges);
  const auto* values = reinterpret_cast<const TOKEN_PRIVILEGES*>(privileges.data());
  LUID traverse{};
  require(LookupPrivilegeValueW(nullptr, L"SeChangeNotifyPrivilege", &traverse),
          "TRAVERSE_PRIVILEGE_LOOKUP_FAILED");
  for (DWORD i = 0; i < values->PrivilegeCount; ++i)
    require(!(values->Privileges[i].Attributes & SE_PRIVILEGE_ENABLED) ||
        same_luid(values->Privileges[i].Luid, traverse),
        "ATTACKER_PRIVILEGE_ENABLED");
}
void verify_effective_attacker(const NativeOwnerTokenBinding& binding) {
  HANDLE raw = nullptr;
  require(OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, TRUE, &raw),
          "EFFECTIVE_ATTACKER_TOKEN_MISSING");
  Handle token(raw);
  verify_attacker(token.value, binding);
  require(scalar<TOKEN_TYPE>(token.value, TokenType) == TokenImpersonation &&
      scalar<SECURITY_IMPERSONATION_LEVEL>(token.value, TokenImpersonationLevel)
          == SecurityImpersonation, "EFFECTIVE_ATTACKER_LEVEL_INVALID");
}

// Every requested right is probed separately. A combined denied mask could
// conceal one accidentally granted mutation right. No mutation is performed.
constexpr std::array<DWORD, 12> process_forbidden = {
    PROCESS_VM_READ, PROCESS_VM_WRITE, PROCESS_VM_OPERATION, PROCESS_CREATE_THREAD,
    PROCESS_DUP_HANDLE, PROCESS_CREATE_PROCESS, PROCESS_SET_INFORMATION,
    PROCESS_SET_QUOTA, PROCESS_SUSPEND_RESUME, PROCESS_TERMINATE,
    WRITE_DAC, WRITE_OWNER};
constexpr std::array<DWORD, 11> thread_forbidden = {
    THREAD_GET_CONTEXT, THREAD_TERMINATE, THREAD_SET_CONTEXT,
    THREAD_SET_INFORMATION, THREAD_SET_LIMITED_INFORMATION,
    THREAD_SET_THREAD_TOKEN, THREAD_IMPERSONATE, THREAD_DIRECT_IMPERSONATION,
    THREAD_SUSPEND_RESUME, WRITE_DAC, WRITE_OWNER};
constexpr std::array<DWORD, 9> token_forbidden = {
    TOKEN_ADJUST_DEFAULT, TOKEN_ADJUST_GROUPS, TOKEN_ADJUST_PRIVILEGES,
    TOKEN_ADJUST_SESSIONID,
    TOKEN_DUPLICATE, TOKEN_ASSIGN_PRIMARY, TOKEN_IMPERSONATE,
    WRITE_DAC, WRITE_OWNER};
template <std::size_t N, class Open>
void rights_probe(const std::array<DWORD, N>& rights, Open open, bool allowed,
                  const char* code) {
  for (DWORD right : rights) {
    SetLastError(ERROR_SUCCESS);
    Handle result(open(right));
    const DWORD error = GetLastError();
    require(allowed ? result.value != nullptr :
        result.value == nullptr && error == ERROR_ACCESS_DENIED, code);
  }
}
void probe_process(DWORD pid, bool allowed) {
  Handle query(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | READ_CONTROL,
                           FALSE, pid));
  require(query.value && GetProcessId(query.value) == pid,
          "PROCESS_POSITIVE_READ_CONTROL_FAILED");
  rights_probe(process_forbidden,
      [pid](DWORD access) { return OpenProcess(access, FALSE, pid); },
      allowed, "PROCESS_MUTATION_ACCESS_MISMATCH");
}
void probe_thread(DWORD tid, bool allowed, bool default_created) {
  Handle query(OpenThread(READ_CONTROL, FALSE, tid));
  require(query.value != nullptr, "THREAD_POSITIVE_READ_CONTROL_FAILED");
  if (!default_created) {
    Handle identity(OpenThread(THREAD_QUERY_LIMITED_INFORMATION, FALSE, tid));
    require(identity.value && GetThreadId(identity.value) == tid,
            "THREAD_POSITIVE_QUERY_FAILED");
  }
  rights_probe(thread_forbidden,
      [tid](DWORD access) { return OpenThread(access, FALSE, tid); },
      allowed, "THREAD_MUTATION_ACCESS_MISMATCH");
}
void probe_token(HANDLE process, bool allowed) {
  HANDLE raw = nullptr;
  require(OpenProcessToken(process, READ_CONTROL, &raw),
          "TOKEN_POSITIVE_READ_CONTROL_FAILED");
  Handle query(raw);
  {
    SetLastError(ERROR_SUCCESS);
    HANDLE token_query = nullptr;
    const BOOL ok = OpenProcessToken(process, TOKEN_QUERY, &token_query);
    const DWORD error = GetLastError();
    Handle cleanup(ok ? token_query : nullptr);
    require(allowed ? ok != FALSE : !ok && error == ERROR_ACCESS_DENIED,
            "TOKEN_QUERY_ACCESS_MISMATCH");
  }
  rights_probe(token_forbidden,
      [process](DWORD access) {
        HANDLE token = nullptr;
        return OpenProcessToken(process, access, &token) ? token : nullptr;
      }, allowed, "TOKEN_MUTATION_ACCESS_MISMATCH");
}
bool caller_has_enabled_admin(HANDLE token) {
  const auto data = information(token, TokenGroups);
  const auto* groups = reinterpret_cast<const TOKEN_GROUPS*>(data.data());
  for (DWORD i = 0; i < groups->GroupCount; ++i) {
    if (sid_string(groups->Groups[i].Sid) == L"S-1-5-32-544") {
      return (groups->Groups[i].Attributes & SE_GROUP_ENABLED) &&
          !(groups->Groups[i].Attributes & SE_GROUP_USE_FOR_DENY_ONLY);
    }
  }
  return false;
}
void implicit_owner_regression(HANDLE attacker, const NativeOwnerTokenBinding& binding) {
  Impersonation impersonation(attacker);
  verify_effective_attacker(binding);
  const auto& owner = binding.owner_sid;
  const auto suffix = std::to_wstring(GetCurrentProcessId()) + L"-" +
      std::to_wstring(GetTickCount64());
  for (bool protected_owner : {false, true}) {
    Descriptor descriptor(L"D:P(A;;GA;;;SY)(A;;GA;;;BA)" +
        std::wstring(protected_owner ? L"(A;;RC;;;OW)" : L"") +
        L"(A;;RC;;;" + owner + L")");
    auto attributes = descriptor.attributes();
    const auto name = L"Local\\KMJ-owner-rights-fixture-" + suffix +
        (protected_owner ? L"-protected" : L"-control");
    Handle event(CreateEventW(&attributes, TRUE, FALSE, name.c_str()));
    require(event.value && GetLastError() != ERROR_ALREADY_EXISTS,
            "OWNER_CONTROL_CREATE_FAILED");
    require(object_owner(event.value) == owner, "OWNER_CONTROL_NOT_SAME_OWNER");
    Handle read(OpenEventW(READ_CONTROL, FALSE, name.c_str()));
    require(read.value != nullptr, "OWNER_CONTROL_READ_FAILED");
    SetLastError(ERROR_SUCCESS);
    Handle write(OpenEventW(WRITE_DAC, FALSE, name.c_str()));
    const DWORD error = GetLastError();
    require(protected_owner ? !write.value && error == ERROR_ACCESS_DENIED :
        write.value != nullptr, "OWNER_RIGHTS_IMPLICIT_WRITE_REGRESSION");
  }
}

struct ChildMessage { DWORD pid = 0, thread = 0; };
DWORD WINAPI fixture_thread(void* event) {
  return WaitForSingleObject(static_cast<HANDLE>(event), 12000) == WAIT_OBJECT_0 ? 0 : 1;
}
int fixture_child() {
  Handle stop(CreateEventW(nullptr, TRUE, FALSE, nullptr));
  if (!stop.value) return 10;
  DWORD id = 0;
  // Deliberately NULL attributes: this thread exercises TokenDefaultDacl,
  // not the explicit primary-thread security descriptor from the parent.
  Handle thread(CreateThread(nullptr, 0, fixture_thread, stop.value, 0, &id));
  if (!thread.value || !id) return 11;
  ChildMessage message{GetCurrentProcessId(), id};
  DWORD written = 0;
  if (!WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), &message, sizeof(message),
      &written, nullptr) || written != sizeof(message)) return 12;
  const auto deadline = GetTickCount64() + 10000;
  while (GetTickCount64() < deadline) {
    DWORD available = 0;
    if (!PeekNamedPipe(GetStdHandle(STD_INPUT_HANDLE), nullptr, 0, nullptr,
                       &available, nullptr)) break;
    if (available) {
      char end = 0;
      DWORD got = 0;
      if (!ReadFile(GetStdHandle(STD_INPUT_HANDLE), &end, 1, &got, nullptr) ||
          got != 1 || end != 'x') return 13;
      require(SetEvent(stop.value), "FIXTURE_THREAD_STOP_FAILED");
      return WaitForSingleObject(thread.value, 3000) == WAIT_OBJECT_0 ? 0 : 14;
    }
    Sleep(5);
  }
  SetEvent(stop.value);
  WaitForSingleObject(thread.value, 3000);
  return 15;
}
struct Child final {
  PROCESS_INFORMATION pi{};
  Handle output, input;
  bool finished = false;
  ~Child() {
    if (!pi.hProcess) return;
    // Only this fixture's own original creation handles are eligible for
    // cleanup. No PID reopen, enrolled process, service or OS setting is used.
    if (!finished && WaitForSingleObject(pi.hProcess, 0) == WAIT_TIMEOUT) {
      TerminateProcess(pi.hProcess, 99);
      WaitForSingleObject(pi.hProcess, 3000);
    }
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
  }
  void create(HANDLE token, SECURITY_ATTRIBUTES process_attributes,
              SECURITY_ATTRIBUTES thread_attributes) {
    std::wstring image(32768, L'\0');
    DWORD length = GetModuleFileNameW(nullptr, image.data(), DWORD(image.size()));
    require(length && length < image.size(), "FIXTURE_IMAGE_FAILED");
    image.resize(length);
    SECURITY_ATTRIBUTES pipe_attributes{sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE};
    HANDLE read = nullptr, write = nullptr;
    require(CreatePipe(&read, &write, &pipe_attributes, 4096), "FIXTURE_OUTPUT_PIPE_FAILED");
    output.value = read;
    Handle child_output(write);
    require(SetHandleInformation(output.value, HANDLE_FLAG_INHERIT, 0),
            "FIXTURE_OUTPUT_INHERITANCE_FAILED");
    require(CreatePipe(&read, &write, &pipe_attributes, 4096), "FIXTURE_INPUT_PIPE_FAILED");
    Handle child_input(read);
    input.value = write;
    require(SetHandleInformation(input.value, HANDLE_FLAG_INHERIT, 0),
            "FIXTURE_INPUT_INHERITANCE_FAILED");
    SIZE_T bytes = 0;
    InitializeProcThreadAttributeList(nullptr, 1, 0, &bytes);
    require(bytes && bytes <= 65536, "FIXTURE_ATTRIBUTE_SIZE_FAILED");
    std::vector<std::byte> attributes(bytes);
    auto* list = reinterpret_cast<PPROC_THREAD_ATTRIBUTE_LIST>(attributes.data());
    require(InitializeProcThreadAttributeList(list, 1, 0, &bytes),
            "FIXTURE_ATTRIBUTE_LIST_FAILED");
    struct AttributeCleanup { PPROC_THREAD_ATTRIBUTE_LIST value;
      ~AttributeCleanup() { DeleteProcThreadAttributeList(value); } } cleanup{list};
    const HANDLE handles[] = {child_input.value, child_output.value};
    require(UpdateProcThreadAttribute(list, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
        const_cast<HANDLE*>(handles), sizeof(handles), nullptr, nullptr),
        "FIXTURE_HANDLE_ALLOWLIST_FAILED");
    STARTUPINFOEXW startup{};
    startup.StartupInfo.cb = sizeof(startup);
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = child_input.value;
    startup.StartupInfo.hStdOutput = child_output.value;
    startup.StartupInfo.hStdError = child_output.value;
    startup.lpAttributeList = list;
    std::wstring command = L"\"" + image + L"\" --fixture-child";
    // No shell, search path, unrelated executable, privilege grant or fallback.
    require(CreateProcessAsUserW(token, image.c_str(), command.data(),
        &process_attributes, &thread_attributes, TRUE,
        CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT,
        nullptr, nullptr, &startup.StartupInfo, &pi), "FIXTURE_CREATE_AS_USER_FAILED");
    require(GetProcessId(pi.hProcess) == pi.dwProcessId &&
        GetThreadId(pi.hThread) == pi.dwThreadId &&
        GetProcessIdOfThread(pi.hThread) == pi.dwProcessId &&
        WaitForSingleObject(pi.hProcess, 0) == WAIT_TIMEOUT &&
        WaitForSingleObject(pi.hThread, 0) == WAIT_TIMEOUT,
        "ORIGINAL_CREATION_HANDLE_IDENTITY_FAILED");
    for (HANDLE handle : {pi.hProcess, pi.hThread}) {
      DWORD flags = 0;
      require(GetHandleInformation(handle, &flags) && !(flags & HANDLE_FLAG_INHERIT),
              "CREATION_HANDLE_INHERITABLE");
    }
    FILETIME created{}, exit{}, kernel{}, user{};
    require(GetProcessTimes(pi.hProcess, &created, &exit, &kernel, &user) &&
        (created.dwHighDateTime || created.dwLowDateTime), "CREATION_TIME_FAILED");
    std::wstring actual(32768, L'\0');
    DWORD actual_size = DWORD(actual.size());
    require(QueryFullProcessImageNameW(pi.hProcess, 0, actual.data(), &actual_size),
            "CREATED_IMAGE_READ_FAILED");
    actual.resize(actual_size);
    require(CompareStringOrdinal(actual.c_str(), int(actual.size()),
        image.c_str(), int(image.size()), TRUE) == CSTR_EQUAL, "CREATED_IMAGE_CHANGED");
  }
  ChildMessage resume() {
    require(ResumeThread(pi.hThread) == 1, "SINGLE_SUSPENDED_RESUME_FAILED");
    const auto deadline = GetTickCount64() + 5000;
    for (;;) {
      require(WaitForSingleObject(pi.hProcess, 0) == WAIT_TIMEOUT,
              "CHILD_EXITED_BEFORE_READY");
      DWORD available = 0;
      require(PeekNamedPipe(output.value, nullptr, 0, nullptr, &available, nullptr),
              "CHILD_MESSAGE_PEEK_FAILED");
      if (available >= sizeof(ChildMessage)) break;
      require(GetTickCount64() < deadline, "CHILD_READY_TIMEOUT");
      Sleep(5);
    }
    ChildMessage message{};
    DWORD got = 0;
    require(ReadFile(output.value, &message, sizeof(message), &got, nullptr) &&
        got == sizeof(message) && message.pid == pi.dwProcessId &&
        message.thread && message.thread != pi.dwThreadId, "CHILD_MESSAGE_INVALID");
    return message;
  }
  void finish() {
    const char end = 'x';
    DWORD written = 0, code = 0;
    require(WriteFile(input.value, &end, 1, &written, nullptr) && written == 1,
            "CHILD_FINISH_FAILED");
    require(WaitForSingleObject(pi.hProcess, 5000) == WAIT_OBJECT_0 &&
        GetExitCodeProcess(pi.hProcess, &code) && code == 0, "CHILD_EXIT_FAILED");
    finished = true;
  }
};

void fixture_owner_control(Child& child, HANDLE attacker,
                           const NativeOwnerTokenBinding& binding) {
  PSID raw = nullptr;
  require(ConvertStringSidToSidW(binding.owner_sid.c_str(), &raw),
          "FIXTURE_OWNER_SID_FAILED");
  Local cleanup{raw};
  Impersonation as_owner(attacker);
  verify_effective_attacker(binding);
  for (HANDLE handle : {child.pi.hProcess, child.pi.hThread}) {
    const auto before = object_security(handle);
    const auto dacl_at = before.find(L"D:");
    require(dacl_at != std::wstring::npos, "FIXTURE_OWNER_DACL_MISSING");
    if (object_owner(handle) != binding.owner_sid) {
      // Windows may assign the admin creator as owner. To test the actual
      // same-owner implicit-right path, set ONLY ownership of this suspended
      // disposable object through its original full creation handle. Its
      // creation-time DACL is unchanged. No privilege is enabled or granted.
      require(SetSecurityInfo(handle, SE_KERNEL_OBJECT,
          OWNER_SECURITY_INFORMATION, raw, nullptr, nullptr, nullptr)
          == ERROR_SUCCESS, "FIXTURE_SAME_OWNER_SETUP_FAILED");
    }
    const auto after = object_security(handle);
    const auto after_dacl = after.find(L"D:");
    require(object_owner(handle) == binding.owner_sid &&
        after_dacl != std::wstring::npos &&
        before.substr(dacl_at) == after.substr(after_dacl),
        "FIXTURE_CREATION_DACL_CHANGED");
  }
}

void run_fixture(HANDLE source, HANDLE attacker,
    const NativeOwnerTokenBinding& binding, unsigned omission) {
  std::unique_ptr<NativeOwnerLaunchSecurity> prepared;
  {
    Impersonation as_owner(attacker);
    verify_effective_attacker(binding);
    prepared = NativeOwnerLaunchSecurity::prepare(source, binding);
  }
  require(prepared && prepared->verified(), "SECURITY_PREPARATION_FAILED");
  HANDLE launch_token = NativeOwnerLaunchSecurityFixture::token(*prepared);
  require(object_owner(launch_token) == binding.owner_sid,
          "PREPARED_TOKEN_OBJECT_OWNER_NOT_USER");
  Descriptor weak(L"D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;" + binding.owner_sid + L")");
  auto protected_default_bytes = information(launch_token, TokenDefaultDacl);
  auto* protected_default_acl =
      reinterpret_cast<TOKEN_DEFAULT_DACL*>(protected_default_bytes.data())->DefaultDacl;
  const auto expected_default_acl = default_acl_bytes(launch_token);
  Handle unprotected_token;
  if (omission == 1) {
    // Independent omission control: give the OS-assigned child token object
    // ordinary same-owner mutation rights at creation time, then restore only
    // TokenDefaultDacl before resume so later-created threads stay protected.
    auto attributes = weak.attributes();
    {
      Impersonation as_owner(attacker);
      verify_effective_attacker(binding);
      require(DuplicateTokenEx(source, TOKEN_QUERY | TOKEN_DUPLICATE |
          TOKEN_ASSIGN_PRIMARY | TOKEN_ADJUST_DEFAULT | READ_CONTROL, &attributes,
          SecurityImpersonation, TokenPrimary, &unprotected_token.value),
          "TOKEN_OBJECT_OMISSION_CONTROL_FAILED");
    }
    set_default(unprotected_token.value, weak.acl());
    set_owner(unprotected_token.value, binding.owner_sid);
    launch_token = unprotected_token.value;
  } else if (omission == 2) {
    // Independent omission control: weaken TokenDefaultDacl on launch_token.
    set_default(launch_token, weak.acl());
    require(!prepared->verified(), "ALTERED_DEFAULT_DACL_WAS_ACCEPTED");
  }
  const bool weak_creation = omission == 3;
  Child child;
  child.create(launch_token,
      weak_creation ? weak.attributes() : NativeOwnerLaunchSecurityFixture::process(*prepared),
      weak_creation ? weak.attributes() : NativeOwnerLaunchSecurityFixture::thread(*prepared));
  require(NativeOwnerLaunchSecurityFixture::verify_process(child.pi.hProcess, *prepared)
      == !weak_creation &&
      NativeOwnerLaunchSecurityFixture::verify_thread(child.pi.hThread, *prepared, false)
      == !weak_creation, "CREATION_TIME_ACL_READBACK_MISMATCH");
  fixture_owner_control(child, attacker, binding);
  require(NativeOwnerLaunchSecurityFixture::verify_process(child.pi.hProcess, *prepared)
      == !weak_creation, "PROCESS_ACL_READBACK_MISMATCH");
  require(NativeOwnerLaunchSecurityFixture::verify_thread(child.pi.hThread, *prepared, false)
      == !weak_creation, "PRIMARY_THREAD_ACL_READBACK_MISMATCH");
  const bool child_token_expected = omission == 0 || omission == 3;
  const bool has_admin = caller_has_enabled_admin(source);
  if (omission == 1) {
    HANDLE mut_raw = nullptr;
    require(OpenProcessToken(child.pi.hProcess,
        TOKEN_QUERY | TOKEN_ADJUST_DEFAULT | READ_CONTROL, &mut_raw),
        "OMISSION_CHILD_TOKEN_OPEN_FAILED");
    Handle mut_token(mut_raw);
    const auto orig_sd = object_security(mut_token.value);
    set_default(mut_token.value, protected_default_acl);
    require(object_security(mut_token.value) == orig_sd,
            "OMISSION_CHILD_TOKEN_SD_CHANGED");
  }
  if (has_admin || omission == 1 || omission == 2) {
    HANDLE raw = nullptr;
    require(OpenProcessToken(child.pi.hProcess, TOKEN_QUERY | READ_CONTROL, &raw),
            "CHILD_TOKEN_READ_FAILED");
    Handle token(raw);
    require(object_owner(token.value) == binding.owner_sid &&
        token_user(token.value) == binding.owner_sid &&
        scalar<DWORD>(token.value, TokenSessionId) == binding.session &&
        token_owner(token.value) == binding.owner_sid, "CHILD_TOKEN_IDENTITY_FAILED");
    if (omission == 2) {
      require(default_acl_bytes(token.value) != expected_default_acl &&
          !NativeOwnerLaunchSecurityFixture::verify_token(token.value, *prepared, true),
          "OMISSION_DEFAULT_DACL_NOT_OBSERVED");
    }
    const bool child_token_verified =
        NativeOwnerLaunchSecurityFixture::verify_token(token.value, *prepared, true);
    if (child_token_verified != child_token_expected) {
      const auto checks =
          NativeOwnerLaunchSecurityFixture::diagnose_token(token.value, launch_token, *prepared);
      // Bounded fixture categories/booleans only; never print SIDs, LUIDs, raw
      // security descriptors or token contents. The original assertion stays.
      std::cout << "CHILD_TOKEN_CASE=" << omission
          << " EXPECTED=" << child_token_expected
          << " ACTUAL=" << child_token_verified
          << " PREPARED_STILL_VERIFIED=" << prepared->verified() << '\n'
          << "CHILD_TOKEN_READS_COMPLETE=" << checks.reads_complete
          << " IDENTITY=" << checks.identity
          << " AUTHENTICATION=" << checks.authentication
          << " DISTINCT_FROM_SOURCE=" << checks.distinct_from_source
          << " SAME_AS_PREPARED=" << checks.same_as_prepared
          << " SAME_AS_SUPPLIED=" << checks.same_as_supplied << '\n'
          << "CHILD_TOKEN_DEFAULT_OWNER=" << checks.default_owner
          << " DEFAULT_DACL=" << checks.default_dacl
          << " SAME_AS_SUPPLIED=" << checks.default_same_as_supplied << '\n'
          << "CHILD_TOKEN_OBJECT_READ_ERROR=" << checks.object_read_error
          << " DESCRIPTOR=" << checks.object_descriptor
          << " PROTECTED=" << checks.object_protected
          << " ACL=" << checks.object_acl
          << " OWNER=" << checks.object_owner << '\n';
    }
    require(child_token_verified == child_token_expected,
            "CHILD_TOKEN_SECURITY_MISMATCH");
  } else {
    SetLastError(ERROR_SUCCESS);
    HANDLE query_raw = nullptr;
    require(!OpenProcessToken(child.pi.hProcess, TOKEN_QUERY | READ_CONTROL, &query_raw) &&
        GetLastError() == ERROR_ACCESS_DENIED,
        "NON_ADMIN_TOKEN_QUERY_SHOULD_FAIL");
    HANDLE rc_raw = nullptr;
    require(OpenProcessToken(child.pi.hProcess, READ_CONTROL, &rc_raw),
            "CHILD_TOKEN_READ_CONTROL_FAILED");
    Handle token(rc_raw);
    require(object_owner(token.value) == binding.owner_sid &&
        NativeOwnerLaunchSecurityFixture::verify_token_object_security(
            token.value, *prepared, true),
        "CHILD_TOKEN_SECURITY_MISMATCH");
  }
  const bool token_weak = omission == 1 || omission == 2;
  {
    Impersonation as_owner(attacker);
    verify_effective_attacker(binding);
    probe_process(child.pi.dwProcessId, weak_creation);
    probe_thread(child.pi.dwThreadId, weak_creation, false);
    probe_token(child.pi.hProcess, token_weak);
  }
  const auto message = child.resume();
  Handle later(OpenThread(READ_CONTROL, FALSE, message.thread));
  require(later.value && object_owner(later.value) == binding.owner_sid,
          "LATER_THREAD_OWNER_FAILED");
  require(NativeOwnerLaunchSecurityFixture::verify_thread(later.value, *prepared, true)
      == (omission != 2), "LATER_THREAD_DEFAULT_DACL_MISMATCH");
  {
    Impersonation as_owner(attacker);
    verify_effective_attacker(binding);
    probe_process(child.pi.dwProcessId, weak_creation);
    probe_thread(child.pi.dwThreadId, weak_creation, false);
    probe_thread(message.thread, omission == 2, true);
    probe_token(child.pi.hProcess, token_weak);
  }
  child.finish();
}
}  // namespace

int wmain(int argc, wchar_t** argv) {
  if (argc == 2 && std::wstring(argv[1]) == L"--fixture-child") {
    try { return fixture_child(); } catch (...) { return 16; }
  }
  if (argc != 1) return 2;
  try {
    HANDLE raw = nullptr;
    require(OpenProcessToken(GetCurrentProcess(),
        TOKEN_QUERY | TOKEN_DUPLICATE | TOKEN_ADJUST_DEFAULT | READ_CONTROL, &raw),
        "SOURCE_TOKEN_OPEN_FAILED");
    Handle source(raw);
    NativeOwnerTokenBinding binding{token_user(source.value),
                                    scalar<DWORD>(source.value, TokenSessionId)};
    const auto old_owner = token_owner(source.value);
    const auto old_default = default_acl_bytes(source.value);
    const auto old_security = object_security(source.value);
    auto invalid = binding;
    invalid.owner_sid = L"S-1-5-18";
    require(!NativeOwnerLaunchSecurity::prepare(source.value, invalid),
            "SYSTEM_IDENTITY_ACCEPTED");
    invalid = binding;
    invalid.session ^= 1;
    require(!NativeOwnerLaunchSecurity::prepare(source.value, invalid),
            "WRONG_SESSION_ACCEPTED");
    invalid = binding;
    invalid.owner_sid = L"S-1-5-21-1-2-3-12345";
    require(invalid.owner_sid != binding.owner_sid &&
        !NativeOwnerLaunchSecurity::prepare(source.value, invalid),
        "WRONG_ACCOUNT_SID_ACCEPTED");
    invalid = binding;
    invalid.owner_sid.push_back(L'\0');
    invalid.owner_sid += L"suffix";
    require(!NativeOwnerLaunchSecurity::prepare(source.value, invalid),
            "MALFORMED_OWNER_ACCEPTED");

    BYTE admin_buffer[SECURITY_MAX_SID_SIZE]{};
    DWORD admin_size = sizeof(admin_buffer);
    require(CreateWellKnownSid(WinBuiltinAdministratorsSid, nullptr,
        admin_buffer, &admin_size), "ADMIN_SID_FAILED");
    SID_AND_ATTRIBUTES disable{admin_buffer, 0};
    Handle attacker;
    require(CreateRestrictedToken(source.value, DISABLE_MAX_PRIVILEGE,
        1, &disable, 0, nullptr, 0, nullptr, &attacker.value),
        "RESTRICTED_ATTACKER_CREATE_FAILED");
    set_owner(attacker.value, binding.owner_sid);
    verify_attacker(attacker.value, binding);
    implicit_owner_regression(attacker.value, binding);
    for (unsigned omission = 0; omission < 4; ++omission)
      run_fixture(source.value, attacker.value, binding, omission);
    require(token_owner(source.value) == old_owner &&
        default_acl_bytes(source.value) == old_default &&
        object_security(source.value) == old_security, "SOURCE_TOKEN_WAS_MODIFIED");
    std::cout << "NATIVE_OWNER_TOKEN_AND_DEFAULT_THREAD_SECURITY=PASS\n"
                 "SOURCE_TOKEN_SECURITY=PRESERVED\n"
                 "PRODUCTION_ACTIVATION=NOT_IMPLEMENTED\n";
    return 0;
  } catch (const std::exception& e) {
    std::cerr << "NATIVE_OWNER_TOKEN_AND_DEFAULT_THREAD_SECURITY=FAIL\n"
              << "REASON=" << e.what() << "\n";
    return 1;
  }
}
