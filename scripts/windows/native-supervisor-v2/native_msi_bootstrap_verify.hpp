#pragma once
#ifdef _WIN32
namespace kmj::supervisor {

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
