#include "native_component_digest.hpp"
#include <windows.h>
#include <array>
#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <string>

using namespace kmj::supervisor;
namespace {
void require(bool yes) {
  if (!yes) throw std::runtime_error("NATIVE_COMPONENT_DIGEST_TEST_FAILED");
}
class Handle {
 public:
  explicit Handle(HANDLE h) : value_(h) {}
  ~Handle() { if (value_ && value_ != INVALID_HANDLE_VALUE) CloseHandle(value_); }
  HANDLE get() const { return value_; }
 private:
  HANDLE value_;
};
}  // namespace

int main() {
  wchar_t directory[MAX_PATH]{}, filename[MAX_PATH]{};
  std::wstring path;
  try {
    const DWORD n = GetTempPathW(MAX_PATH, directory);
    require(n > 0 && n < MAX_PATH);
    require(GetTempFileNameW(directory, L"KJ2", 0, filename) != 0);
    path = filename;
    {
      Handle file(CreateFileW(path.c_str(), GENERIC_READ | GENERIC_WRITE,
          FILE_SHARE_READ, nullptr, OPEN_EXISTING,
          FILE_ATTRIBUTE_NORMAL, nullptr));
      require(file.get() != INVALID_HANDLE_VALUE);
      constexpr char original[] = "abc";
      DWORD written = 0;
      require(WriteFile(file.get(), original, 3, &written, nullptr) && written == 3);
      require(FlushFileBuffers(file.get()));
      const std::array<std::uint8_t, 32> digest{
          0xba,0x78,0x16,0xbf,0x8f,0x01,0xcf,0xea,
          0x41,0x41,0x40,0xde,0x5d,0xae,0x22,0x23,
          0xb0,0x03,0x61,0xa3,0x96,0x17,0x7a,0x9c,
          0xb4,0x10,0xff,0x61,0xf2,0x00,0x15,0xad};
      require(verify_native_component_sha256(file.get(), digest, 3, 100) ==
              NativeComponentDigestResult::bytes_match_only);
      require(verify_native_component_sha256(file.get(), digest, 2, 100) ==
              NativeComponentDigestResult::digest_mismatch);
      require(verify_native_component_sha256(file.get(), digest, 3, 2) ==
              NativeComponentDigestResult::custody_unavailable);
      auto wrong = digest;
      wrong[0] ^= 0xff;
      require(verify_native_component_sha256(file.get(), wrong, 3, 100) ==
              NativeComponentDigestResult::digest_mismatch);
      LARGE_INTEGER origin{};
      require(SetFilePointerEx(file.get(), origin, nullptr, FILE_BEGIN));
      constexpr char tampered[] = "abd";
      require(WriteFile(file.get(), tampered, 3, &written, nullptr) &&
              written == 3 && FlushFileBuffers(file.get()));
      require(verify_native_component_sha256(file.get(), digest, 3, 100) ==
              NativeComponentDigestResult::digest_mismatch);
      require(verify_native_component_sha256(INVALID_HANDLE_VALUE, digest, 3, 100) ==
              NativeComponentDigestResult::custody_unavailable);
      require(verify_native_component_sha256(nullptr, digest, 3, 100) ==
              NativeComponentDigestResult::custody_unavailable);
    }
    require(DeleteFileW(path.c_str()));
    std::cout << "NATIVE_COMPONENT_SHA256_BYTES_ONLY=PASS\n";
    return 0;
  } catch (...) {
    if (!path.empty()) DeleteFileW(path.c_str());
    std::cerr << "NATIVE_COMPONENT_SHA256_BYTES_ONLY=FAIL\n";
    return 1;
  }
}
