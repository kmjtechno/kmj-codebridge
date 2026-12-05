#pragma once
#include <cstddef>
#include <cstdint>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <variant>

namespace kmj::supervisor {

inline constexpr std::size_t kNativeOwnerSessionFrameMax = 4096;
inline constexpr std::uint64_t kNativeOwnerSessionRequestLimit = 1024;

enum class NativeSessionOperation {
  observe, close_admission, reopen_admission, stop_committed_predecessor
};
enum class NativeSessionObservationState {
  observed, draining, drained, busy_unchanged, resumed
};
enum class NativeSessionAdmission { open, closed };
enum class NativeSessionFailureCode {
  agent_not_ready, binding_mismatch, gateway_unavailable,
  gateway_scope_unverified, drain_unverified, reopen_unverified,
  stop_unverified, session_closing
};

// Unauthenticated wire claims only. Possession of this type, a PID, or a
// matching response does not grant process/pipe custody or lifecycle authority.
// Native FILETIME/process handles belong to the separately retained launch
// record; no lossy JSON creation time is accepted from Node.
struct NativeSessionBinding {
  std::string transaction_id;
  std::string launch_id;
  std::string nonce;
  std::string tenant;
  std::string device;
  std::string project;
  std::string project_set_sha256;
  std::uint64_t sequence = 0;
  std::string revision;
  std::string release_manifest_sha256;
  std::string native_pair_manifest_sha256;
  bool operator==(const NativeSessionBinding&) const = default;
};

struct NativeSessionTranscript {
  NativeSessionBinding binding;
  NativeSessionOperation operation = NativeSessionOperation::observe;
  std::uint64_t request_id = 0;
  // This changes across authorized journal phases, unlike launch binding.
  std::string journal_sha256;
  bool operator==(const NativeSessionTranscript&) const = default;
};

struct NativeSessionRequest {
  NativeSessionTranscript transcript;
  // Empty only for stop_committed_predecessor, which is never a health probe.
  std::string gateway_challenge;
  bool operator==(const NativeSessionRequest&) const = default;
};

struct NativeSessionObservation {
  NativeSessionTranscript transcript;
  std::string gateway_challenge;
  NativeSessionObservationState state = NativeSessionObservationState::observed;
  std::uint32_t agent_pid = 0;
  NativeSessionAdmission admission = NativeSessionAdmission::closed;
  std::uint32_t active_requests = 0;
  std::uint32_t pending_responses = 0;
  std::uint32_t active_jobs = 0;
  std::uint32_t queued_jobs = 0;
  bool workers_idle = false;
  std::string gateway_ticket;
  bool operator==(const NativeSessionObservation&) const = default;
};

struct NativeSessionStopAck {
  NativeSessionTranscript transcript;
  // This represents only STOPPING, never successful exit or verified health.
  bool operator==(const NativeSessionStopAck&) const = default;
};

struct NativeSessionFailure {
  NativeSessionTranscript transcript;
  NativeSessionFailureCode code = NativeSessionFailureCode::agent_not_ready;
  bool operator==(const NativeSessionFailure&) const = default;
};

using NativeSessionMessage = std::variant<NativeSessionRequest,
    NativeSessionObservation, NativeSessionStopAck, NativeSessionFailure>;

// Closed ASCII JSON subset, exact ordered fields, no alternate representations.
// Both functions clear their output on failure. Parsing never authenticates.
bool serialize_native_owner_session_message(
    const NativeSessionMessage& message, std::string& output) noexcept;
bool parse_native_owner_session_message(
    std::string_view bytes, NativeSessionMessage& output) noexcept;
bool native_owner_session_response_matches(
    const NativeSessionRequest& request,
    const NativeSessionMessage& response) noexcept;

// Bounded request correlation only. The production broker must separately
// authorize every phase, hold native peer custody, and verify tickets itself.
class NativeOwnerSessionRequestSequence final {
 public:
  explicit NativeOwnerSessionRequestSequence(NativeSessionBinding binding);
  NativeOwnerSessionRequestSequence(const NativeOwnerSessionRequestSequence&) = delete;
  NativeOwnerSessionRequestSequence& operator=(const NativeOwnerSessionRequestSequence&) = delete;
  bool admit(const NativeSessionRequest& request) noexcept;
  bool finish(const NativeSessionMessage& response) noexcept;
  bool failed() const noexcept { return failed_; }
 private:
  NativeSessionBinding binding_;
  std::uint64_t last_ = 0;
  std::optional<NativeSessionRequest> outstanding_;
  std::set<std::string> challenges_;
  bool failed_ = false;
};

}  // namespace kmj::supervisor
