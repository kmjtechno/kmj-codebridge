#pragma once
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <memory>
#include "native_journal_append.hpp"
#include <string_view>

namespace kmj::supervisor {
class TrustedNativeInstallAuthority;
// Owning a lock is only serialization, never signed installation authority.
// No RPC/CLI entrypoint or stale-lock reclamation is provided.
class NativeUpdateDirectoryLock final {
 public:
  static std::unique_ptr<NativeUpdateDirectoryLock> acquire() noexcept;
  ~NativeUpdateDirectoryLock();
  NativeUpdateDirectoryLock(const NativeUpdateDirectoryLock&) = delete;
  NativeUpdateDirectoryLock& operator=(const NativeUpdateDirectoryLock&) = delete;
  // Failure requires recovery; never unlink through a re-resolved pathname.
  bool release() noexcept;
  // Pending/failed transactions retain the blocking directory for recovery.
  bool retain_for_recovery() noexcept;
  // Fixed protected journal; requires this live lock AND in-process signed
  // install authority. Never expose to RPC. Ambiguous writes retain the lock.
  NativeJournalAppendResult append_protected_journal(
      const TrustedNativeInstallAuthority& authority,
      std::string_view expected_before,
      std::string_view intended_record) noexcept;
 private:
  friend struct NativeUpdateDirectoryLockTestAccess;
  NativeUpdateDirectoryLock() = default;
  static std::unique_ptr<NativeUpdateDirectoryLock> acquire_root(
      std::wstring_view root) noexcept;
  HANDLE root_ = INVALID_HANDLE_VALUE;
  HANDLE lock_ = INVALID_HANDLE_VALUE;
  bool owned_ = false;
  bool release_ok_ = true;
};
#ifdef KMJ_NATIVE_LOCK_DISPOSABLE_TEST
struct NativeUpdateDirectoryLockTestAccess {
  static std::unique_ptr<NativeUpdateDirectoryLock> acquire_disposable(
      std::wstring_view root) noexcept {
    return NativeUpdateDirectoryLock::acquire_root(root);
  }
};
#endif
} // namespace kmj::supervisor
#endif
