#pragma once
#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

namespace kmj::supervisor {
// UNTRUSTED, read-only grammar observation. It is not evidence that the bytes
// came from a protected NTFS handle, an exclusive lock or an owner signature.
// Never pass this to SCM as an authorization or grant-consumption receipt.
struct NativeMaintenanceIntentReview {
  std::string device;
  std::string project;
  std::string owner_sid;
  std::string enrollment_id;
  std::string protected_root_sha256;
  std::string pending_grant_id;
  std::uint64_t created_at = 0;
  std::uint64_t last_sequence = 0;
  std::uint64_t last_completed_at = 0;
  std::size_t rows = 0;
  bool pending = false;
  bool protected_ledger_verified = false;
  bool grant_consumed = false;
  bool mutation_authorized = false;
  bool activation_authorized = false;
};

// Validates the exact canonical JSONL grammar currently used by the JS
// maintenance-intent planner, including sequence, replay and terminal bounds.
// No filesystem, Windows API, process, signer, updater, or SCM access.
// False always zeroes output; a true result remains UNTRUSTED source bytes.
bool inspect_native_maintenance_intent_review(
    std::string_view raw, NativeMaintenanceIntentReview& output) noexcept;

// UNTRUSTED in-memory next-row transition classification, not permission to
// consume a signed grant. This strictly mirrors the JS review-only planner's
// one-row grammar, replay/sequence and terminal-capacity admission. No file
// handles, lock, clock, owner identity, signature or SCM access.
enum class NativeMaintenanceAppendReview {
  rejected,
  intent_review_only,
  terminal_review_only
};
NativeMaintenanceAppendReview classify_native_maintenance_append_review(
    std::string_view expected_before,
    std::string_view proposed_single_row) noexcept;
}  // namespace kmj::supervisor
