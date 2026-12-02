#include "native_process_identity.hpp"
#include <stdexcept>
#include <iostream>

using namespace kmj::supervisor;
namespace {
void require(bool value) {
  if (!value) throw std::runtime_error("SCM_PROCESS_IDENTITY_TEST_FAILED");
}
}  // namespace

int main() {
  try {
    constexpr auto trusted =
        L"C:\\Program Files\\KMJ\\kmj-supervisor-v2.exe";
    require(valid_expected_native_image_path(trusted));
    for (const auto* invalid : {
      L"",
      L"kmj-supervisor-v2.exe",
      L"\\\\machine\\KMJ\\kmj-supervisor-v2.exe",
      L"C:\\KMJ\\..\\kmj-supervisor-v2.exe",
      L"C:\\KMJ\\.\\kmj-supervisor-v2.exe",
      L"C:\\KMJ\\kmj-supervisor-v2.exe --update",
      L"C:\\KMJ\\kmj-supervisor-v2.exe:stream",
      L"C:\\KMJ\\kmj-supervisor-v2.exe\\other",
      L"C:/KMJ/kmj-supervisor-v2.exe",
      L"C:\\KMJ\\ kmj-supervisor-v2.exe",
    })
      require(!valid_expected_native_image_path(invalid));
    const auto invalid = observe_native_supervisor_scm_image(L"unsafe");
    require(invalid.state == NativeImageObservation::invalid_expected_path);
    require(invalid.correlated_pid == 0);
    // No test may create, start, stop or reconfigure an actual SCM service.
    // A valid-but-absent immutable image must never attest a running process.
    const auto missing = observe_native_supervisor_scm_image(
        L"C:\\No-Such-KMJ-Installation-839177\\kmj-supervisor-v2.exe");
    require(missing.state != NativeImageObservation::path_correlated_only);
    require(missing.correlated_pid == 0);
    std::cout << "SCM_PROCESS_PATH_NEGATIVE_TEST=PASS\n";
    return 0;
  } catch (...) {
    return 1;
  }
}
