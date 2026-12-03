#include "native_journal_signed_candidate.hpp"
#include <array>
#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>

using namespace kmj::supervisor;
namespace {
void require(bool good) {
  if(!good)throw std::runtime_error("NATIVE_SIGNED_CANDIDATE_TEST_FAILED");
}
std::string manifest() {
  return
    "{\"schema\":1,\"keyId\":\"kmj-release-2026\",\"platform\":"
    "\"win32-x64\",\"sequence\":62,\"revision\":\""+
    std::string(40,'b')+"\",\"components\":{\"runtimeArchive\":"
    "{\"sha256\":\""+std::string(64,'a')+
    "\",\"bytes\":512},\"supervisorExe\":{\"sha256\":\""+
    std::string(64,'c')+"\",\"bytes\":800},\"ownerControlExe\":"
    "{\"sha256\":\""+std::string(64,'d')+"\",\"bytes\":900}}}";
}
std::span<const std::uint8_t> view(const std::string& value) {
  return {reinterpret_cast<const std::uint8_t*>(value.data()),value.size()};
}
}  // namespace
int main() {
  try {
    std::array<std::uint8_t,64> decoded{};
    require(decode_native_pair_signature(std::string(86,'A'),decoded));
    require(decoded==std::array<std::uint8_t,64>{});
    require(decode_native_pair_signature(std::string(85,'_')+"w",decoded));
    for(const auto byte:decoded)require(byte==255);
    require(!decode_native_pair_signature(std::string(85,'A')+"B",decoded));
    require(decoded==std::array<std::uint8_t,64>{});
    require(!decode_native_pair_signature(std::string(85,'A')+"=",decoded));
    require(!decode_native_pair_signature(std::string(87,'A'),decoded));
    require(!decode_native_pair_signature(std::string(85,'A')+"+",decoded));
    const std::string raw=manifest();
    ParsedNativePairManifest parsed{};
    require(parse_canonical_native_pair(view(raw),parsed));
    const std::string revision(40,'b');
    const std::string release_raw="{\n  \"schema\": 1,\n  \"product\": \"KMJ CodeBridge\","
        "\n  \"channel\": \"stable\",\n  \"sequence\": 62,\n  \"version\": \"0.3.2\","
        "\n  \"revision\": \""+revision+"\",\n  \"archive\": \"https://kmjtechno.com"
        "/codebridge/releases/stable/"+revision+"/kmj-codebridge-0.3.2-"+
        revision.substr(0,12)+".tar.gz\",\n  \"sha256\": \""+std::string(64,'a')+
        "\",\n  \"bytes\": 512,\n  \"nodeMajor\": 24,\n  \"publishedAt\": "
        "\"2026-12-03T11:00:00.000Z\",\n  \"keyId\": \"kmj-release-2026\"\n}\n";
    require(native_runtime_manifest_matches_pair(view(release_raw),parsed));
    auto wrong=parsed;
    wrong.sequence++;
    require(!native_runtime_manifest_matches_pair(view(release_raw),wrong));
    wrong=parsed;
    wrong.runtime_archive.bytes++;
    require(!native_runtime_manifest_matches_pair(view(release_raw),wrong));
    wrong=parsed;
    wrong.runtime_archive.sha256[0]^=1;
    require(!native_runtime_manifest_matches_pair(view(release_raw),wrong));
    require(!native_runtime_manifest_matches_pair(view(release_raw+" "),parsed));
    auto wrong_url=release_raw;
    wrong_url.replace(wrong_url.find("kmjtechno.com"),13,"example.org");
    require(!native_runtime_manifest_matches_pair(view(wrong_url),parsed));
    const std::array<std::uint8_t,64> untrusted_release_signature{};
    const std::array<std::uint8_t,32> untrusted_release_key{};
    require(!verify_native_runtime_manifest(view(release_raw),
        untrusted_release_signature,untrusted_release_key,parsed));
    NativeJournalLedgerObservation ledger{};
    ledger.state=NativeJournalState::pending;
    ledger.active_sequence=61;
    ledger.highest_accepted_sequence=62;
    ledger.candidate_sequence=62;
    ledger.candidate_revision=std::string(40,'b');
    ledger.candidate_archive_sha256=std::string(64,'a');
    ledger.candidate_archive_bytes=512;
    ledger.candidate_manifest_sha256=std::string(64,'f');
    ledger.candidate_native_pair_slot="candidate-"+std::string(40,'b')+"-Abc123";
    ledger.candidate_native_runtime_slot="candidate-"+std::string(40,'b')+"-Def456";
    ledger.candidate_native_pair_manifest_sha256=
        "9847b218997065f47ecd192cb091b02749eb29d3191ef07691e9fa603ed85d59";
    ledger.canonical_state_transitions_verified=true;
    require(matching_native_journal_candidate_bytes(
        ledger,parsed,view(raw)));
    const auto pair_hash=ledger.candidate_native_pair_manifest_sha256;
    ledger.candidate_native_pair_manifest_sha256.clear();
    ledger.candidate_manifest_sha256=pair_hash;
    require(!matching_native_journal_candidate_bytes(ledger,parsed,view(raw)));
    ledger.candidate_manifest_sha256=std::string(64,'f');
    ledger.candidate_native_pair_manifest_sha256=pair_hash;
    ledger.candidate_native_pair_manifest_sha256[0]='1';
    require(!matching_native_journal_candidate_bytes(
        ledger,parsed,view(raw)));
    ledger.candidate_native_pair_manifest_sha256[0]='9';
    ledger.candidate_archive_bytes=513;
    require(!matching_native_journal_candidate_bytes(
        ledger,parsed,view(raw)));
    ledger.candidate_archive_bytes=512;
    ledger.candidate_archive_sha256[0]='b';
    require(!matching_native_journal_candidate_bytes(
        ledger,parsed,view(raw)));
    ledger.candidate_archive_sha256[0]='a';
    ledger.highest_accepted_sequence=63;
    require(!matching_native_journal_candidate_bytes(
        ledger,parsed,view(raw)));
    ledger.highest_accepted_sequence=62;
    ledger.state=NativeJournalState::rolled_back;
    require(!matching_native_journal_candidate_bytes(
        ledger,parsed,view(raw)));
    ledger.state=NativeJournalState::pending;
    ledger.canonical_state_transitions_verified=false;
    require(!matching_native_journal_candidate_bytes(
        ledger,parsed,view(raw)));
    ledger.canonical_state_transitions_verified=true;
    // No signature fixture/private Elite key in CI. An unrelated zero
    // signature/key can NEVER mint an accepted signed candidate.
    const std::array<std::uint8_t,64> bad_sig{};
    const std::array<std::uint8_t,32> bad_key{};
    require(observe_native_signed_pending_candidate(
        ledger,view(raw),bad_sig,bad_key,{}) ==
        NativeJournalSignedCandidateResult::signature_manifest_or_file_mismatch);
    ledger.state=NativeJournalState::ready;
    require(observe_native_signed_pending_candidate(
        ledger,view(raw),bad_sig,bad_key,{}) ==
        NativeJournalSignedCandidateResult::no_eligible_pending_candidate);
    NativeJournalLedgerObservation active{};
    active.state=NativeJournalState::ready;
    active.active_sequence=62;
    active.highest_accepted_sequence=62;
    active.active_revision=std::string(40,'b');
    active.active_native_pair_manifest_sha256=pair_hash;
    active.active_archive_bytes=512;
    active.active_archive_sha256=std::string(64,'a');
    active.canonical_state_transitions_verified=true;
    require(matching_native_journal_active_bytes(active,parsed,view(raw)));
    active.active_archive_bytes=513;
    require(!matching_native_journal_active_bytes(active,parsed,view(raw)));
    active.active_archive_bytes=512;
    active.active_archive_sha256=std::string(64,'b');
    require(!matching_native_journal_active_bytes(active,parsed,view(raw)));
    active.active_archive_sha256=std::string(64,'a');
    active.active_native_pair_manifest_sha256.clear();
    require(!matching_native_journal_active_bytes(active,parsed,view(raw)));
    active.active_native_pair_manifest_sha256=pair_hash;
    active.active_revision=std::string(40,'a');
    require(!matching_native_journal_active_bytes(active,parsed,view(raw)));
    active.active_revision=std::string(40,'b');
    active.highest_accepted_sequence=63;
    require(!matching_native_journal_active_bytes(active,parsed,view(raw)));
    active.highest_accepted_sequence=62;
    active.state=NativeJournalState::pending;
    require(!matching_native_journal_active_bytes(active,parsed,view(raw)));
    active.state=NativeJournalState::ready;
    require(!matching_native_journal_active_bytes(active,parsed,view(raw+" ")));
    active.activation_authorized=true;
    require(!matching_native_journal_active_bytes(active,parsed,view(raw)));
    std::cout<<"NATIVE_SIGNED_PENDING_JOURNAL_BINDING=PASS\n";
    return 0;
  } catch (...) {
    std::cerr<<"NATIVE_SIGNED_PENDING_JOURNAL_BINDING=FAIL\n";
    return 1;
  }
}
