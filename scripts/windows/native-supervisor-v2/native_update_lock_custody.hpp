#pragma once
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <memory>

namespace kmj::supervisor {
// The existence of a lock directory is NOT proof that the current process
// owns it. Neither this enum nor its observer can authorize an update.
enum class NativeUpdateLockObservation {
  existing_protected_directory_only,
  absent_read_only,
  unavailable_or_untrusted,
};

// Pure, fixed-shape checks for the held lock directory identity and DACL.
// A process-local unforgeable lock capability and journal transaction
// recovery still need an independently reviewed writer implementation.
bool valid_native_update_lock_metadata(
    const BY_HANDLE_FILE_INFORMATION& info) noexcept;
bool unchanged_native_update_lock_metadata(
    const BY_HANDLE_FILE_INFORMATION& before,
    const BY_HANDLE_FILE_INFORMATION& after) noexcept;
bool valid_native_update_lock_directory_acl(
    PSECURITY_DESCRIPTOR descriptor) noexcept;

// The lock name is fixed under the OS-known Program Files updater root.
// Never create/remove/repair/take ownership of a stale or unknown lock.
// No caller-supplied path, token, service, PID or cleanup permission.
NativeUpdateLockObservation observe_native_update_lock_directory() noexcept;

// Native-only kernel lease. The fixed empty sentinel must already have
// been provisioned by an independently approved installer. No creation,
// truncation, deletion, stale takeover or legacy-directory ownership.
// A lease only excludes competing native openers; it never authorizes
// journal writes, signed activation or rollback.
inline constexpr DWORD kNativeLeaseAccess = GENERIC_READ;
inline constexpr DWORD kNativeLeaseShare = 0;
class NativeExclusiveUpdateLease final {
 public:
  static std::unique_ptr<NativeExclusiveUpdateLease> try_acquire() noexcept;
  ~NativeExclusiveUpdateLease();
  NativeExclusiveUpdateLease(const NativeExclusiveUpdateLease&) = delete;
  NativeExclusiveUpdateLease& operator=(const NativeExclusiveUpdateLease&) = delete;
 private:
  NativeExclusiveUpdateLease() = default;
  HANDLE root_ = INVALID_HANDLE_VALUE;
  HANDLE lease_ = INVALID_HANDLE_VALUE;
};
}  // namespace kmj::supervisor
#endif
