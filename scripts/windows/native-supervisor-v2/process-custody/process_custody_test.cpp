#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <iostream>
#include <stdexcept>
#include "process_custody.hpp"
using namespace kmj::supervisor;
void require(bool value) {
  if (!value) throw std::runtime_error("PROCESS_CUSTODY_FIXTURE_FAILED");
}
int wmain(int argc, wchar_t** argv) {
  if (argc == 2 && std::wstring(argv[1]) == L"--fixture-child") {
    Sleep(2500);
    return 0;
  }
  if (argc != 1) return 2;
  try {
    auto self = observe_process(GetCurrentProcessId());
    require(self.has_value());
    auto handle = ProcessCustody::bind(*self);
    require(bool(handle) && handle->still_matches(*self));
    require(handle->wait_for_exit(0) == ExitObservation::still_running);
    require(handle->wait_for_exit(30001) == ExitObservation::unverified);
    auto wrong = *self;
    wrong.creation_time++;
    require(!ProcessCustody::bind(wrong));
    wrong = *self;
    wrong.session++;
    require(!ProcessCustody::bind(wrong));
    wrong = *self;
    wrong.owner_sid = L"S-1-5-18";
    if (wrong.owner_sid != self->owner_sid) require(!ProcessCustody::bind(wrong));
    wrong = *self;
    wrong.image += L".wrong";
    require(!ProcessCustody::bind(wrong));

    // Start only our own test binary. It exits by itself; never terminate
    // an existing process, use a shell, or touch any enrolled agent.
    std::wstring command = L"\"" + self->image + L"\" --fixture-child";
    STARTUPINFOW startup{};
    startup.cb = sizeof(startup);
    PROCESS_INFORMATION child{};
    require(CreateProcessW(self->image.c_str(), command.data(), nullptr,
                           nullptr, FALSE, 0, nullptr, nullptr, &startup, &child));
    struct ChildHandles {
      PROCESS_INFORMATION value;
      ~ChildHandles() {
        CloseHandle(value.hThread);
        CloseHandle(value.hProcess);
      }
    } owned{child};
    auto identity = observe_process(child.dwProcessId);
    require(identity.has_value());
    auto bound = ProcessCustody::bind(*identity);
    require(bool(bound) && bound->still_matches(*identity));
    require(bound->wait_for_exit(10000) == ExitObservation::exited);
    require(!bound->still_matches(*identity));
    require(!ProcessCustody::bind(*identity));
    std::cout << "WINDOWS_PROCESS_CUSTODY=PASS\n";
    return 0;
  } catch (...) {
    std::cerr << "WINDOWS_PROCESS_CUSTODY=FAIL\n";
    return 1;
  }
}
