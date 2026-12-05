#pragma once
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <cstdint>
#include <memory>
#include <string>

namespace kmj::supervisor {

// An identity to compare with an already admitted token, not an owner grant,
// interactive-session observation, signed release or activation capability.
struct NativeOwnerTokenBinding {
  std::wstring owner_sid;
  std::uint32_t session = 0;
};

// Source-only preparation for the future admitted owner-session adapter.
// This object neither selects a session nor launches/resumes a process.
// Its only mutable token is a private, noninheritable duplicate. The borrowed
// source token is never modified. Preparation does not authorize activation.
class NativeOwnerLaunchSecurity final {
 public:
  ~NativeOwnerLaunchSecurity();
  NativeOwnerLaunchSecurity(const NativeOwnerLaunchSecurity&) = delete;
  NativeOwnerLaunchSecurity& operator=(const NativeOwnerLaunchSecurity&) = delete;

  static std::unique_ptr<NativeOwnerLaunchSecurity> prepare(
      HANDLE already_admitted_primary_token,
      const NativeOwnerTokenBinding& expected) noexcept;
  bool verified() const noexcept;

 private:
  struct State;
  explicit NativeOwnerLaunchSecurity(std::unique_ptr<State> state) noexcept;
  std::unique_ptr<State> state_;
  // No public raw-token/attribute accessor. A separately reviewed adapter must
  // own the eventual launch and retain its original creation handles.
#ifdef KMJ_NATIVE_OWNER_LAUNCH_DISPOSABLE_TEST
  friend struct NativeOwnerLaunchSecurityFixture;
#endif
};

#ifdef KMJ_NATIVE_OWNER_LAUNCH_DISPOSABLE_TEST
// Compiled only into the disposable fixture, never the production library.
// These handles/attributes remain owned by NativeOwnerLaunchSecurity.
struct NativeOwnerTokenChecks final {
  bool reads_complete = false;
  bool identity = false;
  bool authentication = false;
  bool distinct_from_source = false;
  bool same_as_prepared = false;
  bool same_as_supplied = false;
  bool default_owner = false;
  bool default_dacl = false;
  bool default_same_as_supplied = false;
  bool object_descriptor = false;
  bool object_protected = false;
  bool object_acl = false;
  bool object_owner = false;
  DWORD object_read_error = ERROR_SUCCESS;
};
struct NativeOwnerLaunchSecurityFixture final {
  static HANDLE token(const NativeOwnerLaunchSecurity& value);
  static SECURITY_ATTRIBUTES process(const NativeOwnerLaunchSecurity& value);
  static SECURITY_ATTRIBUTES thread(const NativeOwnerLaunchSecurity& value);
  static bool verify_process(HANDLE process,
      const NativeOwnerLaunchSecurity& value);
  static bool verify_thread(HANDLE thread,
      const NativeOwnerLaunchSecurity& value, bool default_created);
  static bool verify_token(HANDLE token,
      const NativeOwnerLaunchSecurity& value, bool default_created = false);
  static bool verify_token_object_security(HANDLE token,
      const NativeOwnerLaunchSecurity& value, bool default_created);
  // Failure diagnostics only: does not admit a token or replace verify_token.
  static NativeOwnerTokenChecks diagnose_token(HANDLE token, HANDLE supplied,
      const NativeOwnerLaunchSecurity& value) noexcept;
};
#endif
}  // namespace kmj::supervisor
#endif
