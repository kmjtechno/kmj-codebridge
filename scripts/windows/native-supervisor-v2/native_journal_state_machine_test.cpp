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
