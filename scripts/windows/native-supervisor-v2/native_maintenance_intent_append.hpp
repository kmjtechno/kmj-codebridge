#pragma once
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <string_view>

namespace kmj::supervisor {
// Internal storage primitive for a caller-owned, ALREADY EXCLUSIVE and
// independently authenticated fixed protected NTFS maintenance journal.
// This unit does not open paths, create files, verify owner signatures/SIDs,
// grant maintenance authority, install services or retry uncertain writes.
// It is deliberately NOT linked into the production Supervisor or CLI.
enum class NativeMaintenanceAppendResult {
  rejected_before_write,
  recovery_required,
  flushed_readback_matches,
};
NativeMaintenanceAppendResult append_native_maintenance_intent_record(
    HANDLE exclusive_file, std::string_view exact_before,
    std::string_view intended_one_row) noexcept;

// Read-only torn-write classification for reconciliation under a held handle.
// Even a complete row is NOT evidence of protected custody or grant use.
enum class NativeMaintenanceCrashObservation {
  exact_prior_bytes_only,
  exact_complete_record_only,
  exact_partial_record_prefix_only,
  unavailable_or_untrusted,
};
NativeMaintenanceCrashObservation classify_native_maintenance_crash_bytes(
    std::string_view actual, std::string_view exact_before,
    std::string_view intended_one_row) noexcept;
NativeMaintenanceCrashObservation observe_native_maintenance_crash_bytes(
    HANDLE exclusive_file, std::string_view exact_before,
    std::string_view intended_one_row) noexcept;
}  // namespace kmj::supervisor
#endif
