#pragma once
#include <cstdint>
#include <memory>
#include <optional>
#include <string>

namespace kmj::supervisor {
struct ProcessIdentity {
  std::uint32_t pid;
  std::uint64_t creation_time;
  std::uint32_t session;
  std::wstring image;
  std::wstring owner_sid;
};

enum class ExitObservation { exited, still_running, unverified };

// Local trusted native adapter only. This object holds the same kernel
// process object for the entire handoff. It has no termination, injection,
// token duplication, process creation or remote command capability.
class ProcessCustody final {
 public:
  ~ProcessCustody();
  ProcessCustody(const ProcessCustody&) = delete;
  ProcessCustody& operator=(const ProcessCustody&) = delete;

  // Independent observation supplies expected identity. A caller must also
  // verify signed artifact, exact command, enrollment and the drain/journal.
  static std::unique_ptr<ProcessCustody> bind(const ProcessIdentity& expected);
  bool still_matches(const ProcessIdentity& expected) const;
  ExitObservation wait_for_exit(std::uint32_t timeout_ms) const;

 private:
  explicit ProcessCustody(void* handle);
  void* handle_;
};

// Read-only local observation, not signed artifact or restart attestation.
std::optional<ProcessIdentity> observe_process(std::uint32_t pid);
}  // namespace kmj::supervisor
