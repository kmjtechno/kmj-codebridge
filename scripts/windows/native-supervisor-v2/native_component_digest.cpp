#include "native_component_digest.hpp"
#include <bcrypt.h>
#include <algorithm>
#include <array>
#include <vector>

namespace kmj::supervisor {
namespace {
constexpr std::uint64_t kAbsoluteLimit = 64ull * 1024 * 1024;

class BCryptProvider final {
 public:
  ~BCryptProvider() { if (handle) BCryptCloseAlgorithmProvider(handle, 0); }
  BCRYPT_ALG_HANDLE handle = nullptr;
};
class BCryptHash final {
 public:
  ~BCryptHash() { if (handle) BCryptDestroyHash(handle); }
  BCRYPT_HASH_HANDLE handle = nullptr;
};

bool same_instance(const BY_HANDLE_FILE_INFORMATION& a,
                   const BY_HANDLE_FILE_INFORMATION& b) noexcept {
  return a.dwVolumeSerialNumber == b.dwVolumeSerialNumber &&
         a.nFileIndexHigh == b.nFileIndexHigh &&
         a.nFileIndexLow == b.nFileIndexLow &&
         a.nNumberOfLinks == b.nNumberOfLinks &&
         a.nFileSizeHigh == b.nFileSizeHigh &&
         a.nFileSizeLow == b.nFileSizeLow &&
         a.ftLastWriteTime.dwHighDateTime == b.ftLastWriteTime.dwHighDateTime &&
         a.ftLastWriteTime.dwLowDateTime == b.ftLastWriteTime.dwLowDateTime &&
         a.dwFileAttributes == b.dwFileAttributes;
}
bool is_regular_single_file(const BY_HANDLE_FILE_INFORMATION& info) noexcept {
  return info.nNumberOfLinks == 1 &&
         (info.dwFileAttributes &
          (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) == 0;
}
std::uint64_t byte_count(const BY_HANDLE_FILE_INFORMATION& info) noexcept {
  return (static_cast<std::uint64_t>(info.nFileSizeHigh) << 32) |
         info.nFileSizeLow;
}
}  // namespace

NativeComponentDigestResult verify_native_component_sha256(
    HANDLE file,
    const std::array<std::uint8_t, 32>& expected_digest,
    std::uint64_t expected_bytes,
    std::uint64_t max_bytes) noexcept {
  using Result = NativeComponentDigestResult;
  try {
    if (!file || file == INVALID_HANDLE_VALUE ||
        max_bytes == 0 || max_bytes > kAbsoluteLimit ||
        expected_bytes == 0 || expected_bytes > max_bytes ||
        GetFileType(file) != FILE_TYPE_DISK)
      return Result::custody_unavailable;
    BY_HANDLE_FILE_INFORMATION before{};
    if (!GetFileInformationByHandle(file, &before) ||
        !is_regular_single_file(before))
      return Result::custody_unavailable;
    if (byte_count(before) != expected_bytes) return Result::digest_mismatch;

    BCryptProvider provider;
    if (!BCRYPT_SUCCESS(BCryptOpenAlgorithmProvider(
            &provider.handle, BCRYPT_SHA256_ALGORITHM, nullptr, 0)))
      return Result::custody_unavailable;
    DWORD hash_length = 0, object_length = 0, returned = 0;
    if (!BCRYPT_SUCCESS(BCryptGetProperty(
            provider.handle, BCRYPT_HASH_LENGTH,
            reinterpret_cast<PUCHAR>(&hash_length), sizeof(hash_length),
            &returned, 0)) ||
        hash_length != 32 ||
        !BCRYPT_SUCCESS(BCryptGetProperty(
            provider.handle, BCRYPT_OBJECT_LENGTH,
            reinterpret_cast<PUCHAR>(&object_length), sizeof(object_length),
            &returned, 0)) ||
        object_length == 0 || object_length > 8192)
      return Result::custody_unavailable;
    std::vector<UCHAR> state(object_length);
    BCryptHash digest;
    if (!BCRYPT_SUCCESS(BCryptCreateHash(
            provider.handle, &digest.handle, state.data(), object_length,
            nullptr, 0, 0)))
      return Result::custody_unavailable;

    LARGE_INTEGER origin{};
    if (!SetFilePointerEx(file, origin, nullptr, FILE_BEGIN))
      return Result::custody_unavailable;
    std::array<UCHAR, 65536> chunk{};
    std::uint64_t remaining = expected_bytes;
    while (remaining) {
      const DWORD wanted = static_cast<DWORD>(
          std::min<std::uint64_t>(remaining, chunk.size()));
      DWORD got = 0;
      if (!ReadFile(file, chunk.data(), wanted, &got, nullptr) ||
          got == 0 || got > wanted ||
          !BCRYPT_SUCCESS(BCryptHashData(digest.handle, chunk.data(), got, 0)))
        return Result::custody_unavailable;
      remaining -= got;
    }
    std::array<UCHAR, 32> actual{};
    if (!BCRYPT_SUCCESS(BCryptFinishHash(
            digest.handle, actual.data(),
            static_cast<ULONG>(actual.size()), 0)))
      return Result::custody_unavailable;
    BY_HANDLE_FILE_INFORMATION after{};
    if (!GetFileInformationByHandle(file, &after) ||
        !is_regular_single_file(after) ||
        !same_instance(before, after))
      return Result::custody_unavailable;
    // Digests are non-secret, but constant-time equality is defensively cheap.
    unsigned int difference = 0;
    for (std::size_t i = 0; i < actual.size(); ++i)
      difference |= static_cast<unsigned int>(
          actual[i] ^ expected_digest[i]);
    return difference == 0 ? Result::bytes_match_only :
                             Result::digest_mismatch;
  } catch (...) {
    return Result::custody_unavailable;
  }
}
}  // namespace kmj::supervisor
