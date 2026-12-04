#include "native_owner_session_protocol.hpp"
#include <array>
#include <charconv>
#include <limits>
#include <utility>

namespace kmj::supervisor {
namespace {
constexpr std::uint64_t kSafeIntegerMax = 9007199254740991ull;
constexpr std::string_view kProtocol = "KMJ_NATIVE_OWNER_SESSION_V2";
constexpr std::array<std::string_view, 4> kOperations{
    "observe", "close_admission", "reopen_admission", "stop_committed_predecessor"};
constexpr std::array<std::string_view, 5> kStates{
    "OBSERVED", "DRAINING", "DRAINED", "BUSY_UNCHANGED", "RESUMED"};
constexpr std::array<std::string_view, 2> kAdmission{"open", "closed"};
constexpr std::array<std::string_view, 8> kFailureCodes{
    "AGENT_NOT_READY", "BINDING_MISMATCH", "GATEWAY_UNAVAILABLE",
    "GATEWAY_SCOPE_UNVERIFIED", "DRAIN_UNVERIFIED", "REOPEN_UNVERIFIED",
    "STOP_UNVERIFIED", "SESSION_CLOSING"};

template<class Enum, std::size_t N>
std::string_view name_of(Enum value, const std::array<std::string_view, N>& names) {
  const auto index = static_cast<std::size_t>(value);
  return index < names.size() ? names[index] : std::string_view{};
}
template<class Enum, std::size_t N>
bool enum_from(std::string_view value, const std::array<std::string_view, N>& names,
               Enum& output) {
  for (std::size_t index = 0; index < names.size(); ++index) {
    if (value == names[index]) {
      output = static_cast<Enum>(index);
      return true;
    }
  }
  return false;
}
bool hex(std::string_view value, std::size_t size) noexcept {
  if (value.size() != size) return false;
  for (char c : value) {
    if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
  }
  return true;
}
bool scope(std::string_view value) noexcept {
  if (value.empty() || value.size() > 64) return false;
  for (char c : value) {
    if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') ||
          (c >= 'A' && c <= 'Z') || c == '_' || c == '-')) return false;
  }
  return true;
}
bool uuid(std::string_view value) noexcept {
  return value.size() == 36 && value[8] == '-' && value[13] == '-' &&
      value[18] == '-' && value[23] == '-' && hex(value.substr(0, 8), 8) &&
      hex(value.substr(9, 4), 4) && hex(value.substr(14, 4), 4) &&
      hex(value.substr(19, 4), 4) && hex(value.substr(24, 12), 12);
}
bool valid_binding(const NativeSessionBinding& b) noexcept {
  return uuid(b.transaction_id) && uuid(b.launch_id) && hex(b.nonce, 64) &&
      scope(b.tenant) && scope(b.device) && scope(b.project) &&
      hex(b.project_set_sha256, 64) && b.sequence > 0 &&
      b.sequence <= kSafeIntegerMax && hex(b.revision, 40) &&
      hex(b.release_manifest_sha256, 64) && hex(b.native_pair_manifest_sha256, 64);
}
bool valid_transcript(const NativeSessionTranscript& t) noexcept {
  return valid_binding(t.binding) && !name_of(t.operation, kOperations).empty() &&
      t.request_id > 0 && t.request_id <= kSafeIntegerMax &&
      hex(t.journal_sha256, 64);
}
const NativeSessionTranscript& transcript(const NativeSessionMessage& message) {
  return std::visit([](const auto& value) -> const NativeSessionTranscript& {
    return value.transcript;
  }, message);
}
bool stopping(const NativeSessionTranscript& t) noexcept {
  return t.operation == NativeSessionOperation::stop_committed_predecessor;
}
bool valid_observation(const NativeSessionObservation& v) noexcept {
  if (stopping(v.transcript) || !hex(v.gateway_challenge, 64) ||
      !hex(v.gateway_ticket, 64) || v.agent_pid == 0 ||
      name_of(v.admission, kAdmission).empty() || name_of(v.state, kStates).empty())
    return false;
  const bool idle = v.active_requests == 0 && v.pending_responses == 0 &&
      v.active_jobs == 0 && v.queued_jobs == 0 && v.workers_idle;
  const bool closed = v.admission == NativeSessionAdmission::closed;
  using Op = NativeSessionOperation;
  using State = NativeSessionObservationState;
  switch (v.transcript.operation) {
    case Op::observe: return v.state == State::observed;
    case Op::reopen_admission: return v.state == State::resumed && !closed;
    case Op::close_admission:
      return (v.state == State::drained && closed && idle) ||
          (v.state == State::draining && closed && !idle) ||
          (v.state == State::busy_unchanged && !closed && !idle);
    default: return false;
  }
}
bool valid_message(const NativeSessionMessage& message) {
  if (!valid_transcript(transcript(message))) return false;
  if (const auto* v = std::get_if<NativeSessionRequest>(&message))
    return stopping(v->transcript) ? v->gateway_challenge.empty() :
        hex(v->gateway_challenge, 64);
  if (const auto* v = std::get_if<NativeSessionObservation>(&message))
    return valid_observation(*v);
  if (const auto* v = std::get_if<NativeSessionStopAck>(&message))
    return stopping(v->transcript);
  return !name_of(std::get<NativeSessionFailure>(message).code, kFailureCodes).empty();
}

class Writer final {
 public:
  std::string bytes = "{";
  void text(std::string_view name, std::string_view value) {
    key(name); bytes += '"'; bytes += value; bytes += '"';
  }
  void number(std::string_view name, std::uint64_t value) {
    key(name); bytes += std::to_string(value);
  }
  void boolean(std::string_view name, bool value) {
    key(name); bytes += value ? "true" : "false";
  }
 private:
  bool first_ = true;
  void key(std::string_view name) {
    if (!first_) bytes += ',';
    first_ = false;
    bytes += '"'; bytes += name; bytes += "\":";
  }
};

// This is intentionally a closed, ordered parser, not a general JSON library.
// Input is bounded before parsing; no escapes, extra keys or alternate numbers
// enter a typed message. All accepted strings are further domain-validated.
class Reader final {
 public:
  explicit Reader(std::string_view bytes) : bytes_(bytes) {}
  bool literal(std::string_view value) {
    if (!bytes_.substr(offset_).starts_with(value)) return false;
    offset_ += value.size(); return true;
  }
  bool text(std::string_view name, std::string& output) {
    if (!key(name) || !literal("\"")) return false;
    const auto beginning = offset_;
    while (offset_ < bytes_.size() && bytes_[offset_] != '"') {
      const auto c = static_cast<unsigned char>(bytes_[offset_++]);
      if (c < 0x20 || c > 0x7e || c == '\\') return false;
    }
    if (offset_ == bytes_.size()) return false;
    output.assign(bytes_.substr(beginning, offset_ - beginning));
    ++offset_; return true;
  }
  bool number(std::string_view name, std::uint64_t& output,
              std::uint64_t maximum = kSafeIntegerMax) {
    if (!key(name)) return false;
    const auto beginning = offset_;
    while (offset_ < bytes_.size() && bytes_[offset_] >= '0' && bytes_[offset_] <= '9')
      ++offset_;
    const auto length = offset_ - beginning;
    if (length == 0 || (length > 1 && bytes_[beginning] == '0')) return false;
    const auto result = std::from_chars(bytes_.data() + beginning,
        bytes_.data() + offset_, output);
    return result.ec == std::errc{} && result.ptr == bytes_.data() + offset_ &&
        output <= maximum;
  }
  bool u32(std::string_view name, std::uint32_t& output) {
    std::uint64_t value = 0;
    if (!number(name, value, std::numeric_limits<std::uint32_t>::max())) return false;
    output = static_cast<std::uint32_t>(value); return true;
  }
  bool boolean(std::string_view name, bool& output) {
    if (!key(name)) return false;
    if (literal("true")) { output = true; return true; }
    if (literal("false")) { output = false; return true; }
    return false;
  }
  bool end() { return literal("}") && offset_ == bytes_.size(); }
 private:
  std::string_view bytes_;
  std::size_t offset_ = 0;
  bool first_ = true;
  bool key(std::string_view name) {
    if (first_) { if (!literal("{")) return false; first_ = false; }
    else if (!literal(",")) return false;
    return literal("\"") && literal(name) && literal("\":");
  }
};

bool read_common(Reader& r, std::string& kind, NativeSessionTranscript& t) {
  std::uint64_t schema = 0;
  std::string protocol, operation;
  auto& b = t.binding;
  return r.number("schema", schema) && schema == 2 &&
      r.text("protocol", protocol) && protocol == kProtocol && r.text("kind", kind) &&
      r.text("operation", operation) && enum_from(operation, kOperations, t.operation) &&
      r.text("transactionId", b.transaction_id) && r.text("launchId", b.launch_id) &&
      r.text("nonce", b.nonce) && r.number("requestId", t.request_id) &&
      r.text("tenant", b.tenant) && r.text("device", b.device) && r.text("project", b.project) &&
      r.text("projectSetSha256", b.project_set_sha256) && r.number("sequence", b.sequence) &&
      r.text("revision", b.revision) && r.text("releaseManifestSha256", b.release_manifest_sha256) &&
      r.text("nativePairManifestSha256", b.native_pair_manifest_sha256) &&
      r.text("journalSha256", t.journal_sha256);
}
void write_common(Writer& w, std::string_view kind, const NativeSessionTranscript& t) {
  const auto& b = t.binding;
  w.number("schema", 2); w.text("protocol", kProtocol); w.text("kind", kind);
  w.text("operation", name_of(t.operation, kOperations));
  w.text("transactionId", b.transaction_id); w.text("launchId", b.launch_id);
  w.text("nonce", b.nonce); w.number("requestId", t.request_id);
  w.text("tenant", b.tenant); w.text("device", b.device); w.text("project", b.project);
  w.text("projectSetSha256", b.project_set_sha256); w.number("sequence", b.sequence);
  w.text("revision", b.revision); w.text("releaseManifestSha256", b.release_manifest_sha256);
  w.text("nativePairManifestSha256", b.native_pair_manifest_sha256);
  w.text("journalSha256", t.journal_sha256);
}
}  // namespace

bool serialize_native_owner_session_message(
    const NativeSessionMessage& message, std::string& output) noexcept {
  output.clear();
  try {
    if (!valid_message(message)) return false;
    Writer w;
    if (const auto* v = std::get_if<NativeSessionRequest>(&message)) {
      write_common(w, "request", v->transcript);
      if (!stopping(v->transcript)) w.text("gatewayChallenge", v->gateway_challenge);
    } else if (const auto* v = std::get_if<NativeSessionObservation>(&message)) {
      write_common(w, "observation", v->transcript);
      w.text("gatewayChallenge", v->gateway_challenge); w.text("state", name_of(v->state, kStates));
      w.number("agentPid", v->agent_pid); w.text("admission", name_of(v->admission, kAdmission));
      w.number("activeRequests", v->active_requests); w.number("pendingResponses", v->pending_responses);
      w.number("activeJobs", v->active_jobs); w.number("queuedJobs", v->queued_jobs);
      w.boolean("workersIdle", v->workers_idle); w.text("gatewayTicket", v->gateway_ticket);
    } else if (const auto* v = std::get_if<NativeSessionStopAck>(&message)) {
      write_common(w, "ack", v->transcript); w.text("status", "STOPPING");
    } else {
      const auto& failure = std::get<NativeSessionFailure>(message);
      write_common(w, "failure", failure.transcript);
      w.text("code", name_of(failure.code, kFailureCodes));
    }
    w.bytes += '}';
    if (w.bytes.size() > kNativeOwnerSessionFrameMax) return false;
    output = std::move(w.bytes); return true;
  } catch (...) { output.clear(); return false; }
}

bool parse_native_owner_session_message(
    std::string_view bytes, NativeSessionMessage& output) noexcept {
  output = NativeSessionRequest{};
  try {
    if (bytes.empty() || bytes.size() > kNativeOwnerSessionFrameMax) return false;
    Reader r(bytes);
    std::string kind;
    NativeSessionTranscript t;
    if (!read_common(r, kind, t)) return false;
    NativeSessionMessage result;
    if (kind == "request") {
      NativeSessionRequest value{t, {}};
      if (!stopping(t) && !r.text("gatewayChallenge", value.gateway_challenge)) return false;
      result = std::move(value);
    } else if (kind == "observation") {
      NativeSessionObservation value;
      value.transcript = t;
      std::string state, admission;
      if (!r.text("gatewayChallenge", value.gateway_challenge) || !r.text("state", state) ||
          !enum_from(state, kStates, value.state) || !r.u32("agentPid", value.agent_pid) ||
          !r.text("admission", admission) || !enum_from(admission, kAdmission, value.admission) ||
          !r.u32("activeRequests", value.active_requests) || !r.u32("pendingResponses", value.pending_responses) ||
          !r.u32("activeJobs", value.active_jobs) || !r.u32("queuedJobs", value.queued_jobs) ||
          !r.boolean("workersIdle", value.workers_idle) || !r.text("gatewayTicket", value.gateway_ticket))
        return false;
      result = std::move(value);
    } else if (kind == "ack") {
      std::string status;
      if (!r.text("status", status) || status != "STOPPING") return false;
      result = NativeSessionStopAck{t};
    } else if (kind == "failure") {
      NativeSessionFailure value{t, NativeSessionFailureCode::agent_not_ready};
      std::string code;
      if (!r.text("code", code) || !enum_from(code, kFailureCodes, value.code)) return false;
      result = std::move(value);
    } else return false;
    std::string canonical;
    if (!r.end() || !serialize_native_owner_session_message(result, canonical) || canonical != bytes)
      return false;
    output = std::move(result); return true;
  } catch (...) { output = NativeSessionRequest{}; return false; }
}

bool native_owner_session_response_matches(
    const NativeSessionRequest& request, const NativeSessionMessage& response) noexcept {
  try {
    if (!valid_message(request) || !valid_message(response) ||
        request.transcript != transcript(response)) return false;
    if (std::holds_alternative<NativeSessionFailure>(response)) return true;
    if (stopping(request.transcript)) return std::holds_alternative<NativeSessionStopAck>(response);
    const auto* observation = std::get_if<NativeSessionObservation>(&response);
    return observation && request.gateway_challenge == observation->gateway_challenge;
  } catch (...) { return false; }
}

NativeOwnerSessionRequestSequence::NativeOwnerSessionRequestSequence(NativeSessionBinding binding)
    : binding_(std::move(binding)), failed_(!valid_binding(binding_)) {}

bool NativeOwnerSessionRequestSequence::admit(const NativeSessionRequest& request) noexcept {
  if (failed_) return false;
  try {
    if (!valid_message(request) || outstanding_ || last_ >= kNativeOwnerSessionRequestLimit ||
        request.transcript.request_id != last_ + 1 || request.transcript.binding != binding_ ||
        (!request.gateway_challenge.empty() && challenges_.contains(request.gateway_challenge))) {
      failed_ = true; return false;
    }
    if (!request.gateway_challenge.empty()) challenges_.insert(request.gateway_challenge);
    outstanding_ = request;
    last_ = request.transcript.request_id;
    return true;
  } catch (...) { failed_ = true; return false; }
}
bool NativeOwnerSessionRequestSequence::finish(const NativeSessionMessage& response) noexcept {
  if (failed_) return false;
  if (!outstanding_ || !native_owner_session_response_matches(*outstanding_, response)) {
    failed_ = true; return false;
  }
  outstanding_.reset(); return true;
}
}  // namespace kmj::supervisor
