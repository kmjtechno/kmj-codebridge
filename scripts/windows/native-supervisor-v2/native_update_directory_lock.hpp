#pragma once
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <memory>
#include <array>
#include "native_journal_append.hpp"
#include "native_journal_signed_candidate.hpp"
#include <string>
#include <string_view>

namespace kmj::supervisor {
class TrustedNativeInstallAuthority;
enum class NativeServiceProvisionResult;
// Owning a lock is only serialization, never signed installation authority.
// No RPC/CLI entrypoint or stale-lock reclamation is provided.
class NativeUpdateDirectoryLock final {
 public:
  static std::unique_ptr<NativeUpdateDirectoryLock> acquire() noexcept;
  ~NativeUpdateDirectoryLock();
  NativeUpdateDirectoryLock(const NativeUpdateDirectoryLock&) = delete;
  NativeUpdateDirectoryLock& operator=(const NativeUpdateDirectoryLock&) = delete;
  // Explicit successful transaction completion only; a pending journal
  // or failed close retains the fence. Never unlink via a re-resolved path.
  bool release() noexcept;
  // Pending/failed transactions retain the blocking directory for recovery.
  bool retain_for_recovery() noexcept;
  // Read the actual canonical READY preimage under the fixed live lock.
  // No caller-selected path, journal creation, signature or write authority.
  // Both outputs are cleared on failure. The append path must still compare
  // these exact bytes under its own exclusive file handle before writing.
  bool read_protected_ready_journal(std::string& bytes,
      NativeJournalLedgerObservation& ledger) noexcept;
  // Fixed-path, read-only active pair verification using canonical accepted
  // history, pinned Elite signature, held staged archive/binaries and the
  // installed supervisor/control files. No runtime process health claim.
  bool observe_installed_active_pair(
      std::span<const std::uint8_t,32> owner_public_key) noexcept;
  // Fixed protected journal; requires this live lock AND in-process signed
  // install authority. Never expose to RPC. Ambiguous writes retain the lock.
  NativeJournalAppendResult append_protected_journal(
      const TrustedNativeInstallAuthority& authority,
      std::string_view expected_before,
      std::string_view intended_record) noexcept;
  // Read the exact pending candidate from the protected, held transaction.
  // The public key must still match the pinned Elite SPKI in the verifier.
  // No caller path, slot, journal bytes, file handles or signature supplied.
  // On success the pair files and both stage directories remain held until
  // the next observation or lock release. Runtime tree content, installed
  // image, owner identity and activation are NOT attested.
  NativeJournalSignedCandidateResult observe_signed_pending_stage(
      std::span<const std::uint8_t,32> owner_public_key) noexcept;
  // Verify a proposed native-pair reservation BEFORE any journal mutation.
  // The actual protected journal must equal expected_ready byte-for-byte;
  // candidate fields must form one canonical, monotonic PENDING row and the
  // fixed staged files must match the pinned signature. This is observation
  // only: no append, owner authorization, install authority or activation.
  NativeJournalSignedCandidateResult observe_signed_reservation(
      std::string_view expected_ready, std::string_view device,
      std::string_view project, const NativeJournalReservationCandidate& candidate,
      std::span<const std::uint8_t,32> owner_public_key) noexcept;
  // First-install signed source observation on the fixed protected root
  // while NO journal exists. No initial READY is ever invented by reading
  // arbitrary files; actual pair, release manifest and executable bytes
  // must match the pinned Elite public key under held stage handles.
  // This is READ-ONLY and does not prove a running agent/owner enrollment.
  bool observe_signed_initial_stage(
      std::string_view device,std::string_view project,
      const NativeJournalReservationCandidate& candidate,
      std::span<const std::uint8_t,32> owner_public_key) noexcept;
  // Guarded FIRST installation from owner-staged Elite-signed files.
  // Requires an absent journal AND absent native service, signed release
  // and both executables, exact signed grant + live elevated owner TokenUser.
  // Creates immutable protected READY and a DEMAND_START dormant SCM entry;
  // NEVER starts/restarts an agent, opens admission or claims LIVE health.
  // A partial mutation retains the protected recovery fence.
  NativeServiceProvisionResult provision_first_signed_dormant_service(
      std::string_view device,std::string_view project,
      const NativeJournalReservationCandidate& candidate,
      std::span<const std::uint8_t,32> owner_public_key,
      std::string_view owner_grant,
      std::string_view detached_grant_signature) noexcept;
  // Stronger owner-local admission: exact signed grant, real elevated
  // interactive TokenUser, protected grant file custody and signed stage.
  // Read-only; does not authorize writing the journal or starting SCM.
  bool observe_owner_signed_reservation(
      std::string_view expected_ready,std::string_view device,
      std::string_view project,const NativeJournalReservationCandidate& candidate,
      std::span<const std::uint8_t,32> owner_public_key) noexcept;
  // Owner-local dormant registration, never activation. Re-admit the exact
  // signed staged pair and enrolled interactive owner under this lock;
  // both fixed installed images are created only from held signed bytes.
  // Existing files are never replaced. Write and flush exact proposed intent
  // before any image/SCM mutation. Partial install retains the fence. Intent
  // is NOT the actual reservation or approval to restart. No general capability
  // escapes, no journal append or old supervisor mutation.
  NativeServiceProvisionResult provision_owner_admitted_dormant_service(
      std::string_view expected_ready,std::string_view device,
      std::string_view project,const NativeJournalReservationCandidate& candidate,
      std::span<const std::uint8_t,32> owner_public_key) noexcept;
  // Owner-local staging only: fixed release-specific slot, pinned Elite
  // grant and current elevated owner, CREATE_NEW + durable readback.
  // Never replaces a grant or writes journal/SCM state. Partial writes
  // retain the transaction fence for explicit recovery.
  bool stage_owner_signed_reservation(
      std::string_view expected_ready,std::string_view device,
      std::string_view project,const NativeJournalReservationCandidate& candidate,
      std::span<const std::uint8_t,32> owner_public_key,
      std::string_view grant,std::string_view detached_signature) noexcept;
 private:
  NativeJournalSignedCandidateResult observe_signed_stage_for_ledger(
      std::string_view expected_disk_journal,
      const NativeJournalLedgerObservation& proposed_pending,
      std::span<const std::uint8_t,32> owner_public_key) noexcept;
  friend struct NativeUpdateDirectoryLockTestAccess;
  NativeUpdateDirectoryLock() = default;
  static std::unique_ptr<NativeUpdateDirectoryLock> acquire_root(
      std::wstring_view root) noexcept;
  bool read_ready_journal_under_lock(std::wstring_view root,
      std::string& bytes, NativeJournalLedgerObservation& ledger) noexcept;
  NativeJournalAppendResult append_journal_under_lock(
      std::wstring_view root, std::string_view expected_before,
      std::string_view intended_record) noexcept;
  // Physical CREATE_NEW + file/ACL/durable readback primitive. PRIVATE:
  // only a trusted signed-owner/installed-native admission path may call it.
  // Never export a caller-root/bytes version to RPC or owner CLI.
  NativeJournalAppendResult create_initial_journal_under_lock(
      std::wstring_view root, std::string_view signed_genesis) noexcept;
  // Keep all signed-pair objects pinned against write/delete sharing
  // until the lock is released or custody is explicitly invalidated.
  // No raw file handle is exported to a caller.
  void clear_stage_custody() noexcept;
  std::array<HANDLE,12> stage_custody_{
      INVALID_HANDLE_VALUE,INVALID_HANDLE_VALUE,INVALID_HANDLE_VALUE,
      INVALID_HANDLE_VALUE,INVALID_HANDLE_VALUE,INVALID_HANDLE_VALUE,
      INVALID_HANDLE_VALUE,INVALID_HANDLE_VALUE,INVALID_HANDLE_VALUE,
      INVALID_HANDLE_VALUE,INVALID_HANDLE_VALUE,INVALID_HANDLE_VALUE};
  std::string pending_bytes_;
  bool journal_started_ = false;
  bool journal_terminal_ = false;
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
  // Simulate the sticky state set by a failed stage-handle close without
  // closing an invalid Win32 handle or exposing a production fault injector.
  static void poison_disposable(NativeUpdateDirectoryLock& lock) noexcept {
    lock.release_ok_=false;
  }
  static bool read_ready_disposable(NativeUpdateDirectoryLock& lock,
      std::wstring_view root, std::string& bytes,
      NativeJournalLedgerObservation& ledger) noexcept {
    return lock.read_ready_journal_under_lock(root,bytes,ledger);
  }
  // Disposable fixture ONLY; production entrypoint requires signed authority.
  static NativeJournalAppendResult append_disposable(
      NativeUpdateDirectoryLock& lock, std::wstring_view root,
      std::string_view before, std::string_view record) noexcept {
    return lock.append_journal_under_lock(root,before,record);
  }
  static NativeJournalAppendResult genesis_disposable(
      NativeUpdateDirectoryLock& lock, std::wstring_view root,
      std::string_view canonical_ready) noexcept {
    return lock.create_initial_journal_under_lock(root,canonical_ready);
  }
};
#endif
} // namespace kmj::supervisor
#endif
