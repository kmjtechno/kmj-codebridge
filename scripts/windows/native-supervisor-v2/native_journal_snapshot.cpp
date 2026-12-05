#include "native_journal_snapshot.hpp"
#include "native_journal_state_machine.hpp"
#include <windows.h>
#include <bcrypt.h>
#include <array>
#include <cstddef>
#include <cstring>
#include <string_view>
#include <utility>
#include <vector>

namespace kmj::supervisor {
namespace {
constexpr std::uint64_t kMaxJournalBytes = 1024ull * 1024;
constexpr std::uint32_t kMaxRecords = 4096;
class Provider final {
 public:
  ~Provider() { if (handle) BCryptCloseAlgorithmProvider(handle, 0); }
  BCRYPT_ALG_HANDLE handle = nullptr;
};
class Hasher final {
 public:
  ~Hasher() { if (handle) BCryptDestroyHash(handle); }
  BCRYPT_HASH_HANDLE handle = nullptr;
};
bool valid_file(const BY_HANDLE_FILE_INFORMATION& info) noexcept {
  return info.nNumberOfLinks == 1 &&
      (info.dwFileAttributes &
       (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) == 0;
}
bool unchanged(const BY_HANDLE_FILE_INFORMATION& before,
               const BY_HANDLE_FILE_INFORMATION& after) noexcept {
  return before.dwVolumeSerialNumber == after.dwVolumeSerialNumber &&
      before.nFileIndexHigh == after.nFileIndexHigh &&
      before.nFileIndexLow == after.nFileIndexLow &&
      before.nFileSizeHigh == after.nFileSizeHigh &&
      before.nFileSizeLow == after.nFileSizeLow &&
      before.nNumberOfLinks == after.nNumberOfLinks &&
      before.dwFileAttributes == after.dwFileAttributes &&
      before.ftLastWriteTime.dwHighDateTime ==
          after.ftLastWriteTime.dwHighDateTime &&
      before.ftLastWriteTime.dwLowDateTime ==
          after.ftLastWriteTime.dwLowDateTime;
}
std::uint64_t size_of(const BY_HANDLE_FILE_INFORMATION& info) noexcept {
  return (static_cast<std::uint64_t>(info.nFileSizeHigh) << 32) |
         info.nFileSizeLow;
}
bool framed_jsonl(const std::vector<BYTE>& bytes,
                  std::uint32_t& record_count) noexcept {
  // Framing is deliberately NOT a JSON parser or a trusted state machine.
  // The separately reviewed native journal adapter must still validate
  // every canonical record and legal sequence transition under a lock.
  if (bytes.size() < 3 || bytes.front() != '{' ||
      bytes.back() != '\n')
    return false;
  if (MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS,
          reinterpret_cast<const char*>(bytes.data()),
          static_cast<int>(bytes.size()), nullptr, 0) <= 0)
    return false;
  std::size_t line_start = 0;
  std::uint32_t count = 0;
  for (std::size_t index = 0; index < bytes.size(); ++index) {
    const auto value = bytes[index];
    if (value == 0 || value == '\r') return false;
    if (value == '\n') {
      if (index <= line_start + 1 || bytes[line_start] != '{' ||
          bytes[index - 1] != '}') return false;
      ++count;
      if (count > kMaxRecords) return false;
      line_start = index + 1;
    }
  }
  if (!count || line_start != bytes.size()) return false;
  record_count = count;
  return true;
}
}  // namespace

static NativeJournalSnapshotState inspect_native_journal_snapshot(
    HANDLE journal, NativeJournalSnapshot& output,
    NativeJournalLedgerObservation* ledger) noexcept {
  output = NativeJournalSnapshot{};
  if (ledger) *ledger = NativeJournalLedgerObservation{};
  using State = NativeJournalSnapshotState;
  try {
    if (!journal || journal == INVALID_HANDLE_VALUE ||
        GetFileType(journal) != FILE_TYPE_DISK)
      return State::unavailable_or_untrusted;
    BY_HANDLE_FILE_INFORMATION before{}, after{};
    if (!GetFileInformationByHandle(journal, &before) ||
        !valid_file(before)) return State::unavailable_or_untrusted;
    const std::uint64_t length = size_of(before);
    if (!length || length > kMaxJournalBytes)
      return State::unavailable_or_untrusted;
    Provider provider;
    if (!BCRYPT_SUCCESS(BCryptOpenAlgorithmProvider(
            &provider.handle, BCRYPT_SHA256_ALGORITHM, nullptr, 0)))
      return State::unavailable_or_untrusted;
    DWORD object_length = 0, hash_length = 0, returned = 0;
    if (!BCRYPT_SUCCESS(BCryptGetProperty(
            provider.handle, BCRYPT_OBJECT_LENGTH,
            reinterpret_cast<PUCHAR>(&object_length),
            sizeof(object_length), &returned, 0)) ||
        !BCRYPT_SUCCESS(BCryptGetProperty(
            provider.handle, BCRYPT_HASH_LENGTH,
            reinterpret_cast<PUCHAR>(&hash_length),
            sizeof(hash_length), &returned, 0)) ||
        object_length == 0 || object_length > 8192 || hash_length != 32)
      return State::unavailable_or_untrusted;
    std::vector<UCHAR> state(object_length);
    Hasher digest;
    if (!BCRYPT_SUCCESS(BCryptCreateHash(
            provider.handle, &digest.handle, state.data(),
            object_length, nullptr, 0, 0)))
      return State::unavailable_or_untrusted;
    LARGE_INTEGER beginning{};
    if (!SetFilePointerEx(journal, beginning, nullptr, FILE_BEGIN))
      return State::unavailable_or_untrusted;
    std::vector<BYTE> bytes(static_cast<std::size_t>(length));
    std::uint64_t offset = 0;
    while (offset < length) {
      const auto remaining = length - offset;
      const DWORD wanted = static_cast<DWORD>(
          remaining > 65536 ? 65536 : remaining);
      DWORD got = 0;
      if (!ReadFile(journal, bytes.data() + offset, wanted,
                    &got, nullptr) || !got || got > wanted ||
          !BCRYPT_SUCCESS(BCryptHashData(
              digest.handle, bytes.data() + offset, got, 0)))
        return State::unavailable_or_untrusted;
      offset += got;
    }
    std::array<std::uint8_t, 32> digest_bytes{};
    if (!BCRYPT_SUCCESS(BCryptFinishHash(
            digest.handle, digest_bytes.data(),
            static_cast<ULONG>(digest_bytes.size()), 0)))
      return State::unavailable_or_untrusted;
    std::uint32_t count = 0;
    if (!framed_jsonl(bytes, count) ||
        !GetFileInformationByHandle(journal, &after) ||
        !valid_file(after) || !unchanged(before, after))
      return State::unavailable_or_untrusted;
    NativeJournalLedgerObservation parsed{};
    if (ledger) {
      // Validate the bytes ALREADY hashed from the same open handle.
      // Never parse a fresh pathname readback and trust it as this digest.
      const std::string_view text(
          reinterpret_cast<const char*>(bytes.data()), bytes.size());
      if (!validate_native_journal_canonical_state(text, parsed) ||
          parsed.records != count)
        return State::unavailable_or_untrusted;
    }
    output.bytes = length;
    output.records = count;
    output.sha256 = digest_bytes;
    output.schema_verified = (ledger != nullptr);
    if (ledger) {
      *ledger = std::move(parsed);
      return State::canonical_state_transitions_only;
    }
    // Neither the signed release nor durable journal can be inferred here.
    return State::framing_and_hash_only;
  } catch (...) {
    output = NativeJournalSnapshot{};
    if (ledger) *ledger = NativeJournalLedgerObservation{};
    return State::unavailable_or_untrusted;
  }
}

NativeJournalSnapshotState read_native_journal_snapshot(
    HANDLE journal, NativeJournalSnapshot& output) noexcept {
  return inspect_native_journal_snapshot(journal, output, nullptr);
}
NativeJournalSnapshotState read_native_journal_canonical_snapshot(
    HANDLE journal, NativeJournalSnapshot& output,
    NativeJournalLedgerObservation& ledger) noexcept {
  return inspect_native_journal_snapshot(journal, output, &ledger);
}
}  // namespace kmj::supervisor
