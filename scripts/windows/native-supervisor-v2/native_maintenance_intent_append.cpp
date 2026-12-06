#include "native_maintenance_intent_append.hpp"
#include "native_maintenance_intent_review.hpp"
#include <cstdint>
#include <string>
#include <utility>

namespace kmj::supervisor {
namespace {
constexpr std::size_t kMaxLedgerBytes = 1024 * 1024;

std::uint64_t file_size(const BY_HANDLE_FILE_INFORMATION& info) noexcept {
  return (static_cast<std::uint64_t>(info.nFileSizeHigh) << 32) |
         info.nFileSizeLow;
}
bool regular(HANDLE file, BY_HANDLE_FILE_INFORMATION& info) noexcept {
  return file && file != INVALID_HANDLE_VALUE &&
         GetFileType(file) == FILE_TYPE_DISK &&
         GetFileInformationByHandle(file, &info) && info.nNumberOfLinks == 1 &&
         !(info.dwFileAttributes &
           (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT));
}
bool same_object(const BY_HANDLE_FILE_INFORMATION& a,
                 const BY_HANDLE_FILE_INFORMATION& b) noexcept {
  return a.dwVolumeSerialNumber == b.dwVolumeSerialNumber &&
         a.nFileIndexHigh == b.nFileIndexHigh &&
         a.nFileIndexLow == b.nFileIndexLow &&
         a.nNumberOfLinks == b.nNumberOfLinks &&
         a.dwFileAttributes == b.dwFileAttributes;
}
bool same_time(const BY_HANDLE_FILE_INFORMATION& a,
               const BY_HANDLE_FILE_INFORMATION& b) noexcept {
  return a.ftLastWriteTime.dwHighDateTime == b.ftLastWriteTime.dwHighDateTime &&
         a.ftLastWriteTime.dwLowDateTime == b.ftLastWriteTime.dwLowDateTime;
}
bool read_exact_held_file(HANDLE file, std::string& bytes) {
  BY_HANDLE_FILE_INFORMATION start{}, finish{};
  LARGE_INTEGER zero{};
  if (!regular(file, start) || !file_size(start) ||
      file_size(start) > kMaxLedgerBytes ||
      !SetFilePointerEx(file, zero, nullptr, FILE_BEGIN)) return false;
  std::string observed(static_cast<std::size_t>(file_size(start)), '\0');
  std::size_t offset = 0;
  while (offset < observed.size()) {
    const auto left = observed.size() - offset;
    const DWORD count = static_cast<DWORD>(left > 4096 ? 4096 : left);
    DWORD read = 0;
    if (!ReadFile(file, observed.data() + offset, count, &read, nullptr) ||
        !read || read > count) return false;
    offset += read;
  }
  if (!regular(file, finish) || !same_object(start, finish) ||
      file_size(start) != file_size(finish) || !same_time(start, finish))
    return false;
  bytes = std::move(observed);
  return true;
}
}  // namespace

NativeMaintenanceAppendResult append_native_maintenance_intent_record(
    HANDLE file, std::string_view before, std::string_view record) noexcept {
  using R = NativeMaintenanceAppendResult;
  bool attempted = false;
  try {
    // Validation cannot consume a grant. The actual caller must *also* pin
    // the signed grant, fixed root ACL, owner SID, held stage and lock.
    if (classify_native_maintenance_append_review(before, record) ==
        NativeMaintenanceAppendReview::rejected) return R::rejected_before_write;
    BY_HANDLE_FILE_INFORMATION original{}, prewrite{}, final{};
    std::string observed;
    if (!regular(file, original) ||
        !read_exact_held_file(file, observed) || observed != before ||
        !regular(file, prewrite) || !same_object(original, prewrite) ||
        file_size(prewrite) != before.size() ||
        !same_time(original, prewrite)) return R::rejected_before_write;
    LARGE_INTEGER position{};
    position.QuadPart = static_cast<LONGLONG>(before.size());
    if (!SetFilePointerEx(file, position, nullptr, FILE_BEGIN))
      return R::rejected_before_write;
    DWORD written = 0;
    attempted = true;
    // No retry, truncation, path-based reopen or lock removal after attempt.
    if (!WriteFile(file, record.data(), static_cast<DWORD>(record.size()),
                   &written, nullptr) ||
        written != record.size() || !FlushFileBuffers(file))
      return R::recovery_required;
    std::string readback;
    if (!read_exact_held_file(file, readback) ||
        readback != std::string(before).append(record) ||
        !regular(file, final) || !same_object(original, final))
      return R::recovery_required;
    return R::flushed_readback_matches;
  } catch (...) {
    return attempted ? R::recovery_required : R::rejected_before_write;
  }
}

NativeMaintenanceCrashObservation classify_native_maintenance_crash_bytes(
    std::string_view actual, std::string_view before,
    std::string_view record) noexcept {
  using R = NativeMaintenanceCrashObservation;
  try {
    if (actual.size() > kMaxLedgerBytes ||
        classify_native_maintenance_append_review(before, record) ==
            NativeMaintenanceAppendReview::rejected ||
        !actual.starts_with(before)) return R::unavailable_or_untrusted;
    const auto tail = actual.substr(before.size());
    if (tail.empty()) return R::exact_prior_bytes_only;
    if (tail == record) return R::exact_complete_record_only;
    if (tail.size() < record.size() && record.starts_with(tail))
      return R::exact_partial_record_prefix_only;
    return R::unavailable_or_untrusted;
  } catch (...) {
    return R::unavailable_or_untrusted;
  }
}
NativeMaintenanceCrashObservation observe_native_maintenance_crash_bytes(
    HANDLE file, std::string_view before, std::string_view record) noexcept {
  using R = NativeMaintenanceCrashObservation;
  try {
    std::string actual;
    if (!read_exact_held_file(file, actual)) return R::unavailable_or_untrusted;
    return classify_native_maintenance_crash_bytes(actual, before, record);
  } catch (...) {
    return R::unavailable_or_untrusted;
  }
}
}  // namespace kmj::supervisor
