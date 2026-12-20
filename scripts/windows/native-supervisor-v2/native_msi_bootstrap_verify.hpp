#pragma once
#include <string_view>
#include <string>

namespace kmj::supervisor {
// Exact fixed-service policy shared with the native MSI table observer.
// Win32 implementation and signing/owner authorization are separate.
constexpr bool native_bootstrap_start_policy(
    std::wstring_view service, int event, int wait,
    std::wstring_view component) noexcept {
  return service == L"KMJ-CodeBridge-SupervisorV2" &&
         event == 1 && wait == 1 &&
         component == L"KMJNativeActivationAnchor";
}
} // namespace kmj::supervisor

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <msi.h>
namespace kmj::supervisor {
// Derive the only allowed MSI path from the OS Program Files known folder.
// It never accepts an external path or follows an untrusted request.
std::wstring fixed_native_activation_msi_path();

// Read-only inspection of an already-open MSI database handle. No path, MSI
// launch, owner enrollment, signing or privileged SCM operation.
bool verify_native_bootstrap_msi_database(MSIHANDLE database) noexcept;

// Read-only, fixed-path review of the MSI database behind the installer
// authority. This is NOT an activation, MSI signature or owner TokenUser
// approval; the caller must still bind SHA-256 to a fresh pinned Elite
// signature, recheck the protected journal and hold the transaction fence.
//
// The returned value proves only that the MSI database has one exact
// StartServices entry for the existing KMJ native service, with no custom
// actions, service installation/removal, file replacement or extra registry
// writes. No caller-supplied path, SQL or service name is accepted.
bool observe_fixed_native_activation_msi() noexcept;
} // namespace kmj::supervisor
#endif
