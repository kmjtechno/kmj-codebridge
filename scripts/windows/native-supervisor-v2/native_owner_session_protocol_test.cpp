#include "native_owner_session_protocol.hpp"
#include <cstdlib>
#include <functional>
#include <iostream>
#include <limits>
#include <string>
#include <vector>

using namespace kmj::supervisor;

// CMake builds Release in CI. These checks remain effective with NDEBUG set.
#define CHECK(value) do { if (!(value)) { \
  std::cerr << "native owner protocol check failed at " << __LINE__ << ": " #value << '\n'; \
  std::exit(1); } } while (false)

namespace {
NativeSessionRequest request(NativeSessionOperation operation = NativeSessionOperation::observe) {
  NativeSessionRequest value;
  value.transcript.binding = {
      "01234567-89ab-cdef-0123-456789abcdef",
      "fedcba98-7654-3210-fedc-ba9876543210", std::string(64, 'a'),
      "kmjtechno", "p520-native", "codebridge", std::string(64, '9'),
      63, std::string(40, 'b'), std::string(64, 'c'), std::string(64, 'd')};
  value.transcript.operation = operation;
  value.transcript.request_id = 1;
  value.transcript.journal_sha256 = std::string(64, 'e');
  if (operation != NativeSessionOperation::stop_committed_predecessor)
    value.gateway_challenge = std::string(64, 'f');
  return value;
}
NativeSessionObservation observation(const NativeSessionRequest& req) {
  NativeSessionObservation value;
  value.transcript = req.transcript;
  value.gateway_challenge = req.gateway_challenge;
  value.agent_pid = 4242;
  value.workers_idle = true;
  value.gateway_ticket = std::string(64, '1');
  if (req.transcript.operation == NativeSessionOperation::close_admission)
    value.state = NativeSessionObservationState::drained;
  else if (req.transcript.operation == NativeSessionOperation::reopen_admission) {
    value.state = NativeSessionObservationState::resumed;
    value.admission = NativeSessionAdmission::open;
  }
  return value;
}
std::string encode(const NativeSessionMessage& value) {
  std::string bytes;
  CHECK(serialize_native_owner_session_message(value, bytes));
  return bytes;
}
void roundtrip(const NativeSessionMessage& value) {
  NativeSessionMessage parsed;
  CHECK(parse_native_owner_session_message(encode(value), parsed));
  CHECK(parsed == value);
}
std::string replace(std::string value, std::string_view before, std::string_view after) {
  const auto index = value.find(before);
  CHECK(index != std::string::npos);
  value.replace(index, before.size(), after);
  return value;
}
void rejects(std::string_view bytes) {
  NativeSessionMessage parsed = observation(request());
  CHECK(!parse_native_owner_session_message(bytes, parsed));
  CHECK(parsed == NativeSessionMessage{NativeSessionRequest{}});
}
void rejects_message(const NativeSessionMessage& message) {
  std::string bytes = "must-clear";
  CHECK(!serialize_native_owner_session_message(message, bytes));
  CHECK(bytes.empty());
}
void golden_and_encodings() {
  const auto req = request();
  const std::string golden =
      "{\"schema\":2,\"protocol\":\"KMJ_NATIVE_OWNER_SESSION_V2\",\"kind\":\"request\","
      "\"operation\":\"observe\",\"transactionId\":\"01234567-89ab-cdef-0123-456789abcdef\","
      "\"launchId\":\"fedcba98-7654-3210-fedc-ba9876543210\","
      "\"nonce\":\"" + std::string(64, 'a') + "\",\"requestId\":1,"
      "\"tenant\":\"kmjtechno\",\"device\":\"p520-native\",\"project\":\"codebridge\","
      "\"projectSetSha256\":\"" + std::string(64, '9') + "\",\"sequence\":63,"
      "\"revision\":\"" + std::string(40, 'b') + "\","
      "\"releaseManifestSha256\":\"" + std::string(64, 'c') + "\","
      "\"nativePairManifestSha256\":\"" + std::string(64, 'd') + "\","
      "\"journalSha256\":\"" + std::string(64, 'e') + "\","
      "\"gatewayChallenge\":\"" + std::string(64, 'f') + "\"}";
  CHECK(encode(req) == golden);
  roundtrip(req);
  for (const std::string& invalid : {
      golden + "\n", " " + golden,
      replace(golden, "\"schema\":2", "\"schema\":2,\"schema\":2"),
      replace(golden, "\"schema\":2", "\"schema\":02"),
      replace(golden, "\"schema\":2", "\"schema\":1"),
      replace(golden, "\"requestId\":1", "\"requestId\":1.0"),
      replace(golden, "\"requestId\":1", "\"requestId\":1e0"),
      replace(golden, "\"requestId\":1", "\"requestId\":-0"),
      replace(golden, "\"requestId\":1", "\"requestId\":9007199254740992"),
      replace(golden, "\"requestId\":1", "\"requestId\":18446744073709551616"),
      replace(golden, "p520-native", "p520-\\u006eative"),
      replace(golden, "\"kind\":\"request\",\"operation\":\"observe\"",
          "\"operation\":\"observe\",\"kind\":\"request\""),
      replace(golden, "\"schema\":2", "\"schema\":2,\"authenticated\":true"),
      replace(golden, "\"tenant\":\"kmjtechno\"", "\"tenant\":\"../tenant\""),
      std::string(1, static_cast<char>(0xff)) + golden,
      std::string(kNativeOwnerSessionFrameMax + 1, 'x'), std::string{}})
    rejects(invalid);
  auto nul = golden;
  nul.insert(nul.begin() + 5, '\0'); rejects(nul);
  auto limits = req;
  limits.transcript.request_id = 9007199254740991ull;
  limits.transcript.binding.sequence = 9007199254740991ull;
  roundtrip(limits);
  limits.transcript.binding.sequence += 1; rejects_message(limits);
  auto wrong_enum = req;
  wrong_enum.transcript.operation = static_cast<NativeSessionOperation>(999);
  rejects_message(wrong_enum);
}
void closed_responses_and_drain() {
  for (auto op : {NativeSessionOperation::observe, NativeSessionOperation::close_admission,
                 NativeSessionOperation::reopen_admission}) {
    const auto req = request(op);
    roundtrip(req); roundtrip(observation(req));
    CHECK(native_owner_session_response_matches(req, observation(req)));
    for (int index = 0; index < 8; ++index) {
      NativeSessionFailure failure{req.transcript, static_cast<NativeSessionFailureCode>(index)};
      roundtrip(failure); CHECK(native_owner_session_response_matches(req, failure));
    }
  }
  const auto stop = request(NativeSessionOperation::stop_committed_predecessor);
  roundtrip(stop); roundtrip(NativeSessionStopAck{stop.transcript});
  CHECK(native_owner_session_response_matches(stop, NativeSessionStopAck{stop.transcript}));
  rejects_message(observation(stop));
  auto stop_challenge = stop;
  stop_challenge.gateway_challenge = std::string(64, 'f'); rejects_message(stop_challenge);
  rejects_message(NativeSessionStopAck{request().transcript});

  const auto drained = observation(request(NativeSessionOperation::close_admission));
  for (auto field : {&NativeSessionObservation::active_requests,
       &NativeSessionObservation::pending_responses, &NativeSessionObservation::active_jobs,
       &NativeSessionObservation::queued_jobs}) {
    auto changed = drained; changed.*field = 1; rejects_message(changed);
    changed.state = NativeSessionObservationState::draining; roundtrip(changed);
  }
  auto busy = drained;
  busy.workers_idle = false; rejects_message(busy);
  busy.state = NativeSessionObservationState::busy_unchanged;
  busy.admission = NativeSessionAdmission::open; roundtrip(busy);
  busy.workers_idle = true; rejects_message(busy);
  auto open = drained; open.admission = NativeSessionAdmission::open; rejects_message(open);

  auto resumed = observation(request(NativeSessionOperation::reopen_admission));
  resumed.active_jobs = 1; resumed.workers_idle = false; roundtrip(resumed);
  resumed.admission = NativeSessionAdmission::closed; rejects_message(resumed);
  auto maxima = observation(request());
  maxima.agent_pid = maxima.active_requests = maxima.pending_responses =
      maxima.active_jobs = maxima.queued_jobs = std::numeric_limits<std::uint32_t>::max();
  roundtrip(maxima);
  rejects(replace(encode(maxima), "\"agentPid\":4294967295", "\"agentPid\":4294967296"));
  rejects(replace(encode(maxima), "\"activeJobs\":4294967295", "\"activeJobs\":-1"));
  maxima.agent_pid = 0; rejects_message(maxima);
}
void exact_correlation() {
  const auto req = request();
  const std::vector<std::function<void(NativeSessionTranscript&)>> changes{
      [](auto& t) { t.binding.transaction_id = t.binding.launch_id; },
      [](auto& t) { t.binding.launch_id = t.binding.transaction_id; },
      [](auto& t) { t.binding.nonce = std::string(64, '0'); },
      [](auto& t) { t.binding.tenant = "other"; },
      [](auto& t) { t.binding.device = "other"; },
      [](auto& t) { t.binding.project = "other"; },
      [](auto& t) { t.binding.project_set_sha256 = std::string(64, '0'); },
      [](auto& t) { t.binding.sequence = 64; },
      [](auto& t) { t.binding.revision = std::string(40, '0'); },
      [](auto& t) { t.binding.release_manifest_sha256 = std::string(64, '0'); },
      [](auto& t) { t.binding.native_pair_manifest_sha256 = std::string(64, '0'); },
      [](auto& t) { t.request_id = 2; },
      [](auto& t) { t.journal_sha256 = std::string(64, '0'); }};
  for (const auto& change : changes) {
    auto altered = observation(req); change(altered.transcript);
    CHECK(!native_owner_session_response_matches(req, altered));
  }
  auto wrong_challenge = observation(req);
  wrong_challenge.gateway_challenge = std::string(64, '0');
  CHECK(!native_owner_session_response_matches(req, wrong_challenge));
  CHECK(!native_owner_session_response_matches(req, req));
}
void replay_and_phase_changes() {
  const auto first = request();
  NativeOwnerSessionRequestSequence good(first.transcript.binding);
  CHECK(good.admit(first)); CHECK(good.finish(observation(first)));
  auto second = request(NativeSessionOperation::close_admission);
  second.transcript.request_id = 2;
  second.transcript.journal_sha256 = std::string(64, '3');
  second.gateway_challenge = std::string(64, '2');
  CHECK(good.admit(second)); CHECK(good.finish(observation(second)));
  auto stop = request(NativeSessionOperation::stop_committed_predecessor);
  stop.transcript.request_id = 3;
  CHECK(good.admit(stop)); CHECK(good.finish(NativeSessionStopAck{stop.transcript}));

  for (int failure = 0; failure < 5; ++failure) {
    NativeOwnerSessionRequestSequence sequence(first.transcript.binding);
    CHECK(sequence.admit(first));
    if (failure != 0) CHECK(sequence.finish(observation(first)));
    auto next = second;
    switch (failure) {
      case 1: next.transcript.request_id = 1; break;
      case 2: next.transcript.request_id = 3; break;
      case 3: next.gateway_challenge = first.gateway_challenge; break;
      case 4: next.transcript.binding.nonce = std::string(64, '0'); break;
    }
    CHECK(!sequence.admit(next)); CHECK(sequence.failed());
    CHECK(!sequence.admit(first)); CHECK(!sequence.finish(observation(first)));
  }
  NativeOwnerSessionRequestSequence wrong(first.transcript.binding);
  CHECK(wrong.admit(first));
  auto reply = observation(first); reply.transcript.request_id = 2;
  CHECK(!wrong.finish(reply)); CHECK(wrong.failed());
  NativeOwnerSessionRequestSequence bounded(first.transcript.binding);
  for (std::uint64_t id = 1; id <= kNativeOwnerSessionRequestLimit; ++id) {
    auto req = first; req.transcript.request_id = id;
    const auto digits = std::to_string(id);
    req.gateway_challenge = std::string(64 - digits.size(), '0') + digits;
    CHECK(bounded.admit(req));
    CHECK(bounded.finish(NativeSessionFailure{req.transcript, NativeSessionFailureCode::gateway_unavailable}));
  }
  auto overflow = first; overflow.transcript.request_id = kNativeOwnerSessionRequestLimit + 1;
  CHECK(!bounded.admit(overflow)); CHECK(bounded.failed());
}
}  // namespace

int main() {
  golden_and_encodings();
  closed_responses_and_drain();
  exact_correlation();
  replay_and_phase_changes();
  std::cout << "native owner-session canonical protocol checks passed\n";
}
