#include "native_journal_state_machine.hpp"
#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>
using namespace kmj::supervisor;
namespace {
void require(bool yes) {
  if (!yes) throw std::runtime_error("NATIVE_JOURNAL_TRANSITION_TEST_FAILED");
}
std::string release(std::uint64_t seq,char rev) {
  return "{\"sequence\":"+std::to_string(seq)+",\"revision\":\""+
      std::string(40,rev)+"\"}";
}
std::string candidate(std::uint64_t seq,char rev) {
  return "{\"sequence\":"+std::to_string(seq)+",\"revision\":\""+
      std::string(40,rev)+"\",\"archiveSha256\":\""+
      std::string(64,'a')+"\",\"manifestSha256\":\""+
      std::string(64,'b')+"\",\"archiveBytes\":512}";
}
std::string fields(std::string active,std::uint64_t high,
                   std::string_view state) {
  return "{\"schema\":1,\"device\":\"p520\",\"project\":\"codebridge\","
    "\"active\":"+active+",\"highestAcceptedSequence\":"+
    std::to_string(high)+",\"state\":\""+std::string(state)+"\"";
}
std::string ready(std::uint64_t seq,char rev) {
  return fields(release(seq,rev),seq,"READY")+"}\n";
}
std::string pending(std::uint64_t active,char active_rev,
                    std::uint64_t next,char next_rev,
                    std::uint64_t high=0) {
  return fields(release(active,active_rev),high?high:next,"PENDING")+
      ",\"candidate\":"+candidate(next,next_rev)+"}\n";
}
std::string rollback(std::uint64_t active,char active_rev,
                     std::uint64_t next,char next_rev) {
  return fields(release(active,active_rev),next,"ROLLED_BACK")+
      ",\"candidate\":"+candidate(next,next_rev)+"}\n";
}
void invalid(std::string_view raw,NativeJournalLedgerObservation& out) {
  require(!validate_native_journal_canonical_state(raw,out));
  require(!out.canonical_state_transitions_verified &&
      out.active_sequence==0 && out.records==0 &&
      out.device.empty() && !out.activation_authorized && !out.durable);
}
}  // namespace
int main() {
  try {
    NativeJournalLedgerObservation out{};
    const auto first=ready(61,'a'),r62=ready(62,'b');
    const auto p62=pending(61,'a',62,'b');
    const auto p63=pending(62,'b',63,'c');
    const auto rollback63=rollback(62,'b',63,'c');
    require(validate_native_journal_canonical_state(first,out));
    require(out.records==1 && out.active_sequence==61 &&
        out.highest_accepted_sequence==61 &&
        out.state==NativeJournalState::ready &&
        !out.activation_authorized && !out.durable);
    require(validate_native_journal_canonical_state(first+p62,out));
    require(out.records==2 && out.state==NativeJournalState::pending &&
        out.highest_accepted_sequence==62);
    require(validate_native_journal_canonical_state(first+p62+r62,out));
    require(out.records==3 && out.active_sequence==62);
    require(validate_native_journal_canonical_state(
        first+p62+r62+p63+rollback63,out));
    require(out.records==5 && out.active_sequence==62 &&
        out.highest_accepted_sequence==63 &&
        out.state==NativeJournalState::rolled_back);
    require(out.active_revision==std::string(40,'b'));
    using Final=NativeJournalFinalization;
    std::string append="stale";
    const auto raw=first+p62;
    auto plan=[&](std::string_view bytes,Final action,
                  std::uint64_t seq,char rev,
                  std::string_view device="p520",
                  std::string_view project="codebridge") {
      return plan_native_journal_finalization(bytes,action,device,project,
          seq,std::string(40,rev),append);
    };
    require(plan(raw,Final::activated,62,'b') && append==r62);
    require(plan(raw,Final::rolled_back,61,'a') &&
        append==rollback(61,'a',62,'b'));
    require(!plan(raw,Final::rolled_back,61,'b') && append.empty());
    require(!plan(raw,Final::activated,62,'a') && append.empty());
    require(!plan(raw,Final::activated,61,'a') && append.empty());
    require(!plan(raw,Final::activated,62,'b',"other") && append.empty());
    require(!plan(raw,Final::activated,62,'b',"p520","other") &&
        append.empty());
    require(!plan(first,Final::activated,62,'b') && append.empty());
    require(!plan(raw+r62,Final::activated,62,'b') && append.empty());
    require(!plan(raw+rollback(61,'a',62,'b'),Final::rolled_back,61,'a') &&
        append.empty());
    require(!plan(raw.substr(0,raw.size()-1),Final::activated,62,'b') &&
        append.empty());
    require(!plan(raw,static_cast<Final>(99),62,'b') && append.empty());
    require(plan(first+p62+r62+p63,Final::rolled_back,62,'b') &&
        append==rollback63);
    // Cross-language canonical native-pair shape: runtime manifest and
    // pair manifest are independent hashes; the two slots are distinct.
    auto native=p62;
    const auto revision_field="\"revision\":\""+std::string(40,'b')+"\"";
    const auto pair_digest=std::string(64,'e');
    const auto pair_field=",\"nativePairManifestSha256\":\""+pair_digest+"\"";
    native.insert(native.find(revision_field)+revision_field.size(),pair_field);
    const auto pair_slot="candidate-"+std::string(40,'b')+"-Abc123";
    const auto runtime_slot="candidate-"+std::string(40,'b')+"-Def456";
    native.insert(native.find(",\"archiveBytes\":"),
        ",\"nativePairCandidateName\":\""+pair_slot+
        "\",\"nativeRuntimeCandidateName\":\""+runtime_slot+"\"");
    require(validate_native_journal_canonical_state(first+native,out));
    require(out.candidate_manifest_sha256==std::string(64,'b') &&
        out.candidate_native_pair_manifest_sha256==pair_digest &&
        out.candidate_native_pair_slot==pair_slot &&
        out.candidate_native_runtime_slot==runtime_slot);

    // The planner must emit the exact existing JS-compatible row, and cannot
    // reserve an unsigned, malformed, stale, aliased or wrong-scope candidate.
    const auto revision62=std::string(40,'b');
    const auto archive_digest=std::string(64,'a');
    const auto feed_digest=std::string(64,'b');
    NativeJournalReservationCandidate reservation{
        62,revision62,archive_digest,feed_digest,pair_digest,pair_slot,
        runtime_slot,512};
    // First signed native installation has no preceding native PENDING
    // history. Its owner-verified genesis must pin full immutable slots.
    const auto bootstrap_candidate=
        "{\"sequence\":62,\"revision\":\""+revision62+
        "\",\"nativePairManifestSha256\":\""+pair_digest+
        "\",\"archiveSha256\":\""+archive_digest+
        "\",\"manifestSha256\":\""+feed_digest+
        "\",\"nativePairCandidateName\":\""+pair_slot+
        "\",\"nativeRuntimeCandidateName\":\""+runtime_slot+
        "\",\"archiveBytes\":512}";
    const auto genesis=fields(
        "{\"sequence\":62,\"revision\":\""+revision62+
        "\",\"nativePairManifestSha256\":\""+pair_digest+"\"}",
        62,"READY")+",\"nativeBootstrap\":"+bootstrap_candidate+"}\n";
    require(validate_native_journal_canonical_state(genesis,out));
    require(out.records==1 && out.active_native_pair_slot==pair_slot &&
        out.active_native_runtime_slot==runtime_slot &&
        out.active_archive_sha256==archive_digest &&
        out.active_runtime_manifest_sha256==feed_digest &&
        out.active_archive_bytes==512 && !out.activation_authorized);
    auto bad_genesis=genesis;
    const auto last_digest=bad_genesis.rfind(pair_digest);
    require(last_digest!=std::string::npos);
    bad_genesis.replace(last_digest,64,std::string(64,'f'));
    invalid(bad_genesis,out);
    invalid(genesis+genesis,out);
    invalid(first+native+genesis,out);
    // Original READY+PENDING+READY history remains accepted unmodified.
    auto reserve=[&](std::string_view bytes, const NativeJournalReservationCandidate& c,
                     std::string_view device="p520", std::string_view project="codebridge") {
      return plan_native_journal_reservation(bytes,device,project,c,append);
    };
    require(reserve(first,reservation) && append==native);
    require(!reserve(first+native,reservation) && append.empty());
    require(!reserve(first+p62+rollback(61,'a',62,'b'),reservation) && append.empty());
    require(!reserve(first,reservation,"other") && append.empty());
    require(!reserve(first,reservation,"p520","other") && append.empty());
    auto bad=reservation;
    bad.sequence=61;
    require(!reserve(first,bad) && append.empty());
    bad=reservation; bad.native_pair_manifest_sha256="";
    require(!reserve(first,bad) && append.empty());
    bad=reservation; bad.native_runtime_slot=pair_slot;
    require(!reserve(first,bad) && append.empty());
    // First native install source record: produce exactly the same
    // canonical UTF-8 JSONL as the independent Windows JS proposal.
    std::string first_native="stale";
    require(plan_native_journal_initial_ready(
        "p520","codebridge",reservation,first_native));
    require(first_native==bootstrap_ready);
    require(validate_native_journal_canonical_state(first_native,out));
    require(out.records==1 && out.active_native_pair_slot==pair_slot &&
        out.active_native_runtime_slot==runtime_slot &&
        !out.durable && !out.activation_authorized);
    auto reject_initial=[&](std::string_view device,std::string_view project,
                            const NativeJournalReservationCandidate& value) {
      first_native="stale";
      require(!plan_native_journal_initial_ready(
          device,project,value,first_native));
      require(first_native.empty());
    };
    reject_initial("../p520","codebridge",reservation);
    reject_initial("p520","../codebridge",reservation);
    auto invalid_initial=reservation;
    invalid_initial.sequence=0;
    reject_initial("p520","codebridge",invalid_initial);
    invalid_initial=reservation;
    invalid_initial.native_pair_manifest_sha256="";
    reject_initial("p520","codebridge",invalid_initial);
    invalid_initial=reservation;
    invalid_initial.native_runtime_slot=pair_slot;
    reject_initial("p520","codebridge",invalid_initial);
    invalid_initial=reservation;
    invalid_initial.archive_bytes=0;
    reject_initial("p520","codebridge",invalid_initial);
    invalid_initial=reservation;
    invalid_initial.archive_bytes=64ull*1024*1024+1;
    reject_initial("p520","codebridge",invalid_initial);
    const auto folded="candidate-"+revision62+"-aBC123";
    bad.native_runtime_slot=folded;
    require(!reserve(first,bad) && append.empty());
    bad=reservation; bad.archive_bytes=0;
    require(!reserve(first,bad) && append.empty());
    bad=reservation; bad.archive_bytes=64ull*1024*1024+1;
    require(!reserve(first,bad) && append.empty());
    bad=reservation; bad.revision="not-a-sha";
    require(!reserve(first,bad) && append.empty());
    bad=reservation; bad.archive_sha256=std::string_view(archive_digest).substr(1);
    require(!reserve(first,bad) && append.empty());

    // A legal, nearly full journal whose next PENDING alone fits but
    // whose rollback record would overflow 1 MiB. Never consume that
    // sequence. Build an actual history, not invalid padding.
    std::string crowded=ready(1,'a');
    for(std::uint64_t seq=2;seq<=1667;++seq) {
      const char next_rev=seq%2?'a':'b';
      const char old_rev=seq%2?'b':'a';
      crowded+=pending(seq-1,old_rev,seq,next_rev);
      crowded+=ready(seq,next_rev);
    }
    require(validate_native_journal_canonical_state(crowded,out));
    require(out.active_sequence==1667 && out.state==NativeJournalState::ready);
    auto crowded_row=native;
    // Substitute only the exact sequence strings, preserving canonical
    // fields, hashes and distinct slots. The final active rev is 'a'.
    const auto active61=release(61,'a');
    crowded_row.replace(crowded_row.find(active61),active61.size(),release(1667,'a'));
    const std::string high62="\"highestAcceptedSequence\":62";
    crowded_row.replace(crowded_row.find(high62),high62.size(),
        "\"highestAcceptedSequence\":1668");
    const std::string seq62="\"sequence\":62";
    crowded_row.replace(crowded_row.find(seq62),seq62.size(),"\"sequence\":1668");
    require(validate_native_journal_canonical_state(crowded+crowded_row,out));
    require(out.state==NativeJournalState::pending);
    require(!plan(crowded+crowded_row,Final::rolled_back,1667,'a') && append.empty());
    auto crowded_candidate=reservation;
    crowded_candidate.sequence=1668;
    require(!reserve(crowded,crowded_candidate) && append.empty());
    require(validate_native_journal_canonical_state(crowded,out));
    require(out.active_sequence==1667 && out.highest_accepted_sequence==1667);

    auto accepted=r62;
    accepted.insert(accepted.find(revision_field)+revision_field.size(),pair_field);
    require(plan(first+native,Final::activated,62,'b') && append==accepted);
    require(validate_native_journal_canonical_state(first+native+accepted,out));
    require(out.active_native_pair_manifest_sha256==pair_digest &&
        out.active_native_pair_slot==pair_slot &&
        out.active_native_runtime_slot==runtime_slot &&
        out.active_archive_sha256==archive_digest &&
        out.active_runtime_manifest_sha256==feed_digest &&
        out.active_archive_bytes==512);
    // An initial READY containing only a digest cannot manufacture a stage.
    require(validate_native_journal_canonical_state(accepted,out));
    require(out.active_native_pair_slot.empty() &&
        out.active_native_runtime_slot.empty() && out.active_archive_bytes==0);
    const auto revision63=std::string(40,'c');
    const auto slot63="candidate-"+revision63+"-Abc789";
    const auto runtime63="candidate-"+revision63+"-Def789";
    const NativeJournalReservationCandidate next{
        63,revision63,archive_digest,feed_digest,pair_digest,slot63,runtime63,512};
    const auto installed=first+native+accepted;
    require(reserve(installed,next));
    const auto pending_next=installed+append;
    require(validate_native_journal_canonical_state(pending_next,out));
    require(out.active_native_pair_slot==pair_slot &&
        out.candidate_native_pair_slot==slot63);
    require(plan(pending_next,Final::rolled_back,62,'b'));
    require(validate_native_journal_canonical_state(pending_next+append,out));
    require(out.active_native_pair_slot==pair_slot &&
        out.active_native_runtime_slot==runtime_slot &&
        out.candidate_native_pair_slot==slot63);
    require(plan(pending_next,Final::activated,63,'c'));
    require(validate_native_journal_canonical_state(pending_next+append,out));
    require(out.active_native_pair_slot==slot63 &&
        out.active_native_runtime_slot==runtime63 &&
        out.candidate_native_pair_slot.empty());
    invalid(first+native+r62,out); // loss of signed pair on READY
    auto alias=native;
    alias.replace(alias.find(runtime_slot),runtime_slot.size(),
        "candidate-"+std::string(40,'b')+"-aBC123");
    invalid(first+alias,out); // case-insensitive Windows slot collision
    auto missing=native;
    const auto runtime_field=",\"nativeRuntimeCandidateName\":\""+runtime_slot+"\"";
    missing.erase(missing.find(runtime_field),runtime_field.size());
    invalid(first+missing,out);
    auto downgrade=p63;
    downgrade.insert(downgrade.find(revision_field)+revision_field.size(),pair_field);
    invalid(first+native+accepted+downgrade,out); // signed pair cannot downgrade
    invalid(first+p62+r62+p63+rollback63+ready(63,'c'),out);
    invalid(first+ready(61,'a'),out); // duplicate record/replay
    invalid(first+pending(61,'a',61,'b'),out); // replay sequence
    invalid(first+pending(60,'a',62,'b'),out); // previous release changes
    invalid(first+pending(61,'a',62,'a'),out); // same revision
    invalid(first+pending(61,'a',62,'b',65),out); // bad watermark
    invalid(first+p62+ready(63,'c'),out); // wrong finalization
    invalid(first+p62+rollback(61,'a',63,'c'),out); // wrong candidate
    invalid(p62,out); // cannot start pending without prior READY
    invalid(first.substr(0,first.size()-1),out); // missing final LF
    invalid(" "+first,out); // noncanonical whitespace
    invalid(std::string("{\"schema\":1,\"schema\":1}")+"\n",out);
    invalid(first+p62+std::string("{\"schema\":1}")+"\n",out);
    auto wrong_scope=p62;wrong_scope.replace(
        wrong_scope.find("\"device\":\"p520\""),15,
        "\"device\":\"other\"");
    invalid(first+wrong_scope,out);
    auto wrong_hash=p62;wrong_hash.replace(
        wrong_hash.find(std::string(64,'a')),64,std::string(64,'z'));
    invalid(first+wrong_hash,out);
    auto unsafe_seq=first;unsafe_seq.replace(
        unsafe_seq.find("\"sequence\":61"),13,
        "\"sequence\":9007199254740992");
    invalid(unsafe_seq,out);
    invalid(std::string(1024*1024+1,'a'),out);
    require(!validate_native_journal_canonical_state("",out));
    std::cout<<"NATIVE_JOURNAL_CANONICAL_TRANSITIONS=PASS\n";
    return 0;
  } catch (...) {
    std::cerr<<"NATIVE_JOURNAL_CANONICAL_TRANSITIONS=FAIL\n";
    return 1;
  }
}
