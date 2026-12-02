#pragma once
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>

namespace kmj::supervisor {
// Native read-only verification of the fixed Program Files signed-update
// state root's owner and exact protected two-ACE Administrators/SYSTEM DACL.
// This is NOT proof of journal content, FlushFileBuffers durability,
// process identity, release signature, lock custody or install authority.
enum class NativeUpdateRootAclObservation {
  existing_protected_acl_only,
  absent_read_only,
  unavailable_or_untrusted,
};
bool valid_native_update_root_acl(
    PSECURITY_DESCRIPTOR descriptor) noexcept;

// No caller-selected path, shell, SCM mutation, task creation, key import,
// journal creation/truncation, privilege change or process launch.
NativeUpdateRootAclObservation observe_native_update_root_acl() noexcept;
}  // namespace kmj::supervisor
#endif
