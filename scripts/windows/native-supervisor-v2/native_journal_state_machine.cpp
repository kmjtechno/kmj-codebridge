#include "native_journal_state_machine.hpp"
#include <algorithm>
#include <cstdint>
#include <string_view>
#include <utility>

namespace kmj::supervisor {
namespace {
constexpr std::uint64_t kMaxSafeInteger = 9007199254740991ull;
constexpr std::uint32_t kMaxRecords = 4096;
constexpr std::size_t kMaxBytes = 1024 * 1024;
constexpr std::uint64_t kMaxArchiveBytes = 64 * 1024 * 1024;

struct Release {
  std::uint64_t sequence = 0;
  std::string_view revision;
  std::string_view native_pair_sha256;
};
bool same(Release a, Release b) noexcept {
  return a.sequence == b.sequence && a.revision == b.revision &&
      a.native_pair_sha256 == b.native_pair_sha256;
}
struct Candidate {
  Release release;
  std::string_view archive_sha256;
  std::string_view manifest_sha256;
  std::string_view native_pair_slot, native_runtime_slot;
  std::uint64_t archive_bytes = 0;
};
bool same(Candidate a, Candidate b) noexcept {
  return same(a.release,b.release) &&
      a.archive_sha256 == b.archive_sha256 &&
      a.manifest_sha256 == b.manifest_sha256 &&
      a.native_pair_slot == b.native_pair_slot &&
      a.native_runtime_slot == b.native_runtime_slot &&
      a.archive_bytes == b.archive_bytes;
}
struct Row {
  NativeJournalState state = NativeJournalState::ready;
  std::string_view device, project;
  Release active;
  Candidate candidate;
  // First signed native install only: record the exact pair/runtime slots.
  // Parsing is not signature verification or installation authorization.
  Candidate bootstrap;
  std::uint64_t high = 0;
};

bool scope_char(char c) noexcept {
  return (c >= 'a' && c <= 'z') ||
         (c >= 'A' && c <= 'Z') ||
         (c >= '0' && c <= '9') || c == '_' || c == '-';
}
bool hex_char(char c) noexcept {
  return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
}
class Reader {
 public:
  explicit Reader(std::string_view raw) : rest_(raw) {}
  bool take(std::string_view prefix) noexcept {
    if (!rest_.starts_with(prefix)) return false;
    rest_.remove_prefix(prefix.size());
    return true;
  }
  bool number(std::uint64_t max, std::uint64_t& out) noexcept {
    if (rest_.empty() || rest_.front() < '1' || rest_.front() > '9')
      return false;
    std::size_t n=0;
    std::uint64_t value=0;
    for (; n<rest_.size(); ++n) {
      const char c=rest_[n];
      if (c<'0' || c>'9') break;
      const auto digit=static_cast<std::uint64_t>(c-'0');
      if (digit>max || value>(max-digit)/10) return false;
      value=value*10+digit;
    }
    if (!n || value==0) return false;
    out=value;
    rest_.remove_prefix(n);
    return true;
  }
  bool token(std::size_t exact, bool (*valid)(char),
             std::string_view& out) noexcept {
    if (rest_.size()<exact) return false;
    auto value=rest_.substr(0,exact);
    if (!std::all_of(value.begin(),value.end(),valid)) return false;
    out=value;
    rest_.remove_prefix(exact);
    return true;
  }
  bool scope(std::string_view& out) noexcept {
    std::size_t n=0;
    while (n<rest_.size() && scope_char(rest_[n]) && n<65) ++n;
    if (n==0 || n>64) return false;
    out=rest_.substr(0,n);
    rest_.remove_prefix(n);
    return true;
  }
  bool finished() const noexcept { return rest_.empty(); }
 private:
  std::string_view rest_;
};
bool slot_char(char c) noexcept {
  return (c>='a' && c<='z') || (c>='A' && c<='Z') ||
      (c>='0' && c<='9');
}
bool same_slot_windows(std::string_view a,std::string_view b) noexcept {
  const auto fold=[](char v){return v>='A' && v<='Z' ? static_cast<char>(v-'A'+'a') : v;};
  return a.size()==b.size() && std::equal(a.begin(),a.end(),b.begin(),
      [&](char x,char y){return fold(x)==fold(y);});
}
bool parse_release_prefix(Reader& r, Release& out) noexcept {
  if (!r.take("{\"sequence\":") ||
      !r.number(kMaxSafeInteger,out.sequence) ||
      !r.take(",\"revision\":\"") ||
      !r.token(40,hex_char,out.revision) || !r.take("\"")) return false;
  if (r.take(",\"nativePairManifestSha256\":\""))
    return r.token(64,hex_char,out.native_pair_sha256) && r.take("\"");
  return true;
}
bool parse_release(Reader& r, Release& out) noexcept {
  return parse_release_prefix(r,out) && r.take("}");
}
bool parse_slot(Reader& r,std::string_view revision,std::string_view& suffix) noexcept {
  return r.take("candidate-") && r.take(revision) && r.take("-") &&
      r.token(6,slot_char,suffix) && r.take("\"");
}
bool parse_candidate(Reader& r,Candidate& out) noexcept {
  if (!parse_release_prefix(r,out.release) ||
      !r.take(",\"archiveSha256\":\"") ||
      !r.token(64,hex_char,out.archive_sha256) ||
      !r.take("\",\"manifestSha256\":\"") ||
      !r.token(64,hex_char,out.manifest_sha256) || !r.take("\""))
    return false;
  if (!out.release.native_pair_sha256.empty()) {
    if (!r.take(",\"nativePairCandidateName\":\"") ||
        !parse_slot(r,out.release.revision,out.native_pair_slot) ||
        !r.take(",\"nativeRuntimeCandidateName\":\"") ||
        !parse_slot(r,out.release.revision,out.native_runtime_slot) ||
        same_slot_windows(out.native_pair_slot,out.native_runtime_slot))
      return false;
  }
  return r.take(",\"archiveBytes\":") &&
      r.number(kMaxArchiveBytes,out.archive_bytes) && r.take("}");
}
bool parse_row(std::string_view line, Row& out) noexcept {
  Reader r(line);
  if (!r.take("{\"schema\":1,\"device\":\"") ||
      !r.scope(out.device) ||
      !r.take("\",\"project\":\"") ||
      !r.scope(out.project) ||
      !r.take("\",\"active\":") ||
      !parse_release(r,out.active) ||
      !r.take(",\"highestAcceptedSequence\":") ||
      !r.number(kMaxSafeInteger,out.high) ||
      !r.take(",\"state\":\""))
    return false;
  if (r.take("READY\"")) {
    out.state=NativeJournalState::ready;
    if (r.take(",\"nativeBootstrap\":")) {
      if (!parse_candidate(r,out.bootstrap) ||
          out.active.native_pair_sha256.empty() ||
          !same(out.bootstrap.release,out.active))return false;
    }
    if (!r.take("}") || !r.finished() ||
        out.high!=out.active.sequence)
      return false;
    return true;
  }
  if (r.take("PENDING\"")) out.state=NativeJournalState::pending;
  else if (r.take("ROLLED_BACK\""))
    out.state=NativeJournalState::rolled_back;
  else return false;
  return r.take(",\"candidate\":") &&
      parse_candidate(r,out.candidate) &&
      r.take("}") && r.finished() &&
      out.high==out.candidate.release.sequence &&
      out.high>out.active.sequence &&
      out.candidate.release.revision!=out.active.revision &&
      (out.active.native_pair_sha256.empty() ||
       !out.candidate.release.native_pair_sha256.empty());
}
bool transition(const Row& a,const Row& b) noexcept {
  if (a.device!=b.device || a.project!=b.project) return false;
  if (a.state==NativeJournalState::ready &&
      b.state==NativeJournalState::pending)
    return same(a.active,b.active) && a.high==a.active.sequence &&
        b.candidate.release.sequence>a.high;
  if (a.state==NativeJournalState::pending &&
      b.state==NativeJournalState::ready)
    return same(a.candidate.release,b.active) &&
        b.high==a.high;
  if (a.state==NativeJournalState::pending &&
      b.state==NativeJournalState::rolled_back)
    return same(a.active,b.active) && same(a.candidate,b.candidate) &&
        a.high==b.high;
  // A rollback is terminal; no sequence retry, silent reset or append.
  return false;
}
}  // namespace

bool validate_native_journal_canonical_state(
    std::string_view raw,
    NativeJournalLedgerObservation& output) noexcept {
  output = NativeJournalLedgerObservation{};
  try {
    if (raw.empty() || raw.size()>kMaxBytes || raw.back()!='\n')
      return false;
    Row previous{};
    Candidate active_history{};
    bool has_previous=false;
    std::uint32_t count=0;
    while (!raw.empty()) {
      const auto end=raw.find('\n');
      if (end==std::string_view::npos || end==0 || ++count>kMaxRecords)
        return false;
      const auto line=raw.substr(0,end);
      Row current{};
      if (!parse_row(line,current) ||
          (has_previous ? !transition(previous,current) :
            current.state!=NativeJournalState::ready))
        return false;
      // The native first-install evidence can exist only in the first
      // READY record. Never let a later READY reset retained custody.
      if (has_previous && current.bootstrap.release.sequence) return false;
      if (!has_previous && current.bootstrap.release.sequence)
        active_history=current.bootstrap;
      // Keep the actual accepted stage, not the most recent pending
      // candidate. Rollback preserves the previously active stage.
      if(has_previous && previous.state==NativeJournalState::pending &&
         current.state==NativeJournalState::ready)
        active_history=previous.candidate;
      previous=current;
      has_previous=true;
      raw.remove_prefix(end+1);
    }
    if (!count) return false;
    NativeJournalLedgerObservation result{};
    result.state=previous.state;
    result.active_sequence=previous.active.sequence;
    result.active_revision=std::string(previous.active.revision);
    result.active_native_pair_manifest_sha256=std::string(previous.active.native_pair_sha256);
    if(!active_history.release.native_pair_sha256.empty() &&
       same(active_history.release,previous.active)) {
      const auto prefix="candidate-"+result.active_revision+"-";
      result.active_native_pair_slot=prefix+std::string(active_history.native_pair_slot);
      result.active_native_runtime_slot=prefix+std::string(active_history.native_runtime_slot);
      result.active_archive_sha256=std::string(active_history.archive_sha256);
      result.active_runtime_manifest_sha256=std::string(active_history.manifest_sha256);
      result.active_archive_bytes=active_history.archive_bytes;
    }
    result.highest_accepted_sequence=previous.high;
    if (previous.state!=NativeJournalState::ready) {
      result.candidate_sequence=previous.candidate.release.sequence;
      result.candidate_revision=std::string(
          previous.candidate.release.revision);
      result.candidate_archive_sha256=std::string(
          previous.candidate.archive_sha256);
      result.candidate_manifest_sha256=std::string(
          previous.candidate.manifest_sha256);
      result.candidate_archive_bytes=previous.candidate.archive_bytes;
      result.candidate_native_pair_manifest_sha256=std::string(previous.candidate.release.native_pair_sha256);
      if(!previous.candidate.release.native_pair_sha256.empty()) {
        const auto prefix="candidate-"+result.candidate_revision+"-";
        result.candidate_native_pair_slot=prefix+std::string(previous.candidate.native_pair_slot);
        result.candidate_native_runtime_slot=prefix+std::string(previous.candidate.native_runtime_slot);
      }
    }
    result.records=count;
    result.device=std::string(previous.device);
    result.project=std::string(previous.project);
    result.canonical_state_transitions_verified=true;
    output=std::move(result);
    return true;
  } catch (...) {
    output=NativeJournalLedgerObservation{};
    return false;
  }
}

bool plan_native_journal_initial_ready(
    std::string_view device, std::string_view project,
    const NativeJournalReservationCandidate& c,
    std::string& proposed_genesis) noexcept {
  proposed_genesis.clear();
  try {
    const auto scope_ok=[](std::string_view text) {
      return !text.empty() && text.size()<=64 &&
          std::all_of(text.begin(),text.end(),scope_char);
    };
    const auto hex_ok=[](std::string_view text,std::size_t size) {
      return text.size()==size &&
          std::all_of(text.begin(),text.end(),hex_char);
    };
    const auto slot_ok=[&](std::string_view slot) {
      const auto prefix=std::string("candidate-")+std::string(c.revision)+"-";
      return slot.size()==57 && slot.starts_with(prefix) &&
          std::all_of(slot.begin()+static_cast<std::ptrdiff_t>(prefix.size()),
              slot.end(),slot_char);
    };
    if(!scope_ok(device) || !scope_ok(project) || !c.sequence ||
       c.sequence>kMaxSafeInteger || !hex_ok(c.revision,40) ||
       !hex_ok(c.archive_sha256,64) || !hex_ok(c.manifest_sha256,64) ||
       !hex_ok(c.native_pair_manifest_sha256,64) ||
       !slot_ok(c.native_pair_slot) || !slot_ok(c.native_runtime_slot) ||
       same_slot_windows(c.native_pair_slot,c.native_runtime_slot) ||
       !c.archive_bytes || c.archive_bytes>kMaxArchiveBytes)
      return false;
    std::string row="{\"schema\":1,\"device\":\""+std::string(device)+
        "\",\"project\":\""+std::string(project)+"\",\"active\":{\"sequence\":"+
        std::to_string(c.sequence)+",\"revision\":\""+std::string(c.revision)+
        "\",\"nativePairManifestSha256\":\""+
        std::string(c.native_pair_manifest_sha256)+
        "\"},\"highestAcceptedSequence\":"+std::to_string(c.sequence)+
        ",\"state\":\"READY\",\"nativeBootstrap\":{\"sequence\":"+
        std::to_string(c.sequence)+",\"revision\":\""+std::string(c.revision)+
        "\",\"nativePairManifestSha256\":\""+
        std::string(c.native_pair_manifest_sha256)+
        "\",\"archiveSha256\":\""+std::string(c.archive_sha256)+
        "\",\"manifestSha256\":\""+std::string(c.manifest_sha256)+
        "\",\"nativePairCandidateName\":\""+std::string(c.native_pair_slot)+
        "\",\"nativeRuntimeCandidateName\":\""+
        std::string(c.native_runtime_slot)+"\",\"archiveBytes\":"+
        std::to_string(c.archive_bytes)+"}}\n";
    NativeJournalLedgerObservation proof{};
    if(!validate_native_journal_canonical_state(row,proof) ||
       proof.records!=1 || proof.state!=NativeJournalState::ready ||
       proof.active_sequence!=c.sequence ||
       proof.active_revision!=c.revision ||
       proof.active_native_pair_manifest_sha256!=c.native_pair_manifest_sha256 ||
       proof.active_native_pair_slot!=c.native_pair_slot ||
       proof.active_native_runtime_slot!=c.native_runtime_slot ||
       proof.active_archive_sha256!=c.archive_sha256 ||
       proof.active_runtime_manifest_sha256!=c.manifest_sha256 ||
       proof.active_archive_bytes!=c.archive_bytes ||
       proof.durable || proof.activation_authorized)return false;
    proposed_genesis=std::move(row);
    return true;
  } catch (...) {
    proposed_genesis.clear();
    return false;
  }
}

bool plan_native_journal_reservation(
    std::string_view raw, std::string_view device, std::string_view project,
    const NativeJournalReservationCandidate& c,
    std::string& proposed_append) noexcept {
  try {
    NativeJournalLedgerObservation prior{};
    if (!validate_native_journal_canonical_state(raw,prior) ||
        prior.state!=NativeJournalState::ready ||
        prior.device!=device || prior.project!=project ||
        prior.records>kMaxRecords-2 ||
        c.sequence<=prior.highest_accepted_sequence ||
        c.sequence>kMaxSafeInteger || c.revision.size()!=40 ||
        c.revision==prior.active_revision ||
        c.archive_sha256.size()!=64 || c.manifest_sha256.size()!=64 ||
        c.native_pair_manifest_sha256.size()!=64 ||
        c.native_pair_slot.size()!=57 || c.native_runtime_slot.size()!=57 ||
        !c.archive_bytes || c.archive_bytes>kMaxArchiveBytes) {
      proposed_append.clear(); return false;
    }
    std::string row="{\"schema\":1,\"device\":\""+prior.device+
        "\",\"project\":\""+prior.project+
        "\",\"active\":{\"sequence\":"+std::to_string(prior.active_sequence)+
        ",\"revision\":\""+prior.active_revision+"\"";
    if(!prior.active_native_pair_manifest_sha256.empty())
      row+=",\"nativePairManifestSha256\":\""+
          prior.active_native_pair_manifest_sha256+"\"";
    row+="},\"highestAcceptedSequence\":"+std::to_string(c.sequence)+
        ",\"state\":\"PENDING\",\"candidate\":{\"sequence\":"+
        std::to_string(c.sequence)+",\"revision\":\""+std::string(c.revision)+
        "\",\"nativePairManifestSha256\":\""+std::string(c.native_pair_manifest_sha256)+
        "\",\"archiveSha256\":\""+std::string(c.archive_sha256)+
        "\",\"manifestSha256\":\""+std::string(c.manifest_sha256)+
        "\",\"nativePairCandidateName\":\""+std::string(c.native_pair_slot)+
        "\",\"nativeRuntimeCandidateName\":\""+std::string(c.native_runtime_slot)+
        "\",\"archiveBytes\":"+std::to_string(c.archive_bytes)+"}}\n";
    if(row.size()>kMaxBytes-raw.size()) {
      proposed_append.clear(); return false;
    }
    std::string combined(raw);
    combined+=row;
    NativeJournalLedgerObservation after{};
    if(!validate_native_journal_canonical_state(combined,after) ||
       after.records!=prior.records+1 ||
       after.state!=NativeJournalState::pending ||
       after.active_sequence!=prior.active_sequence ||
       after.active_revision!=prior.active_revision ||
       after.active_native_pair_manifest_sha256!=prior.active_native_pair_manifest_sha256 ||
       after.candidate_sequence!=c.sequence ||
       after.highest_accepted_sequence!=c.sequence ||
       after.candidate_revision!=c.revision ||
       after.candidate_archive_sha256!=c.archive_sha256 ||
       after.candidate_manifest_sha256!=c.manifest_sha256 ||
       after.candidate_native_pair_manifest_sha256!=c.native_pair_manifest_sha256 ||
       after.candidate_native_pair_slot!=c.native_pair_slot ||
       after.candidate_native_runtime_slot!=c.native_runtime_slot ||
       after.candidate_archive_bytes!=c.archive_bytes) {
      proposed_append.clear(); return false;
    }
    // Match the JS storage contract: never consume a sequence unless
    // BOTH possible terminal records fit the bounded journal. In particular,
    // ROLLED_BACK retains the larger complete reserved candidate identity.
    std::string terminal;
    if(!plan_native_journal_finalization(combined,
          NativeJournalFinalization::activated,device,project,
          c.sequence,c.revision,terminal) ||
       !plan_native_journal_finalization(combined,
          NativeJournalFinalization::rolled_back,device,project,
          prior.active_sequence,prior.active_revision,terminal)) {
      proposed_append.clear(); return false;
    }
    proposed_append=std::move(row);
    return true;
  } catch (...) {
    proposed_append.clear(); return false;
  }
}

bool plan_native_journal_finalization(
    std::string_view raw, NativeJournalFinalization outcome,
    std::string_view device, std::string_view project,
    std::uint64_t sequence, std::string_view revision,
    std::string& proposed_append) noexcept {
  // Build a local proposal first. Never publish bytes on partial validation.
  try {
    NativeJournalLedgerObservation prior{};
    if (!validate_native_journal_canonical_state(raw,prior) ||
        prior.state!=NativeJournalState::pending ||
        prior.device!=device || prior.project!=project ||
        prior.records>=kMaxRecords) {
      proposed_append.clear(); return false;
    }
    // Extract the final record only after the full journal has been verified.
    const auto start=raw.rfind('\n',raw.size()-2);
    if (start==std::string_view::npos) {
      proposed_append.clear(); return false;
    }
    Row pending{};
    if (!parse_row(raw.substr(start+1,raw.size()-start-2),pending) ||
        pending.state!=NativeJournalState::pending) {
      proposed_append.clear(); return false;
    }
    std::string row;
    if (outcome==NativeJournalFinalization::activated) {
      if (sequence!=pending.candidate.release.sequence ||
          revision!=pending.candidate.release.revision) {
        proposed_append.clear(); return false;
      }
      row="{\"schema\":1,\"device\":\""+prior.device+
          "\",\"project\":\""+prior.project+
          "\",\"active\":{\"sequence\":"+std::to_string(sequence)+
          ",\"revision\":\""+std::string(pending.candidate.release.revision)+"\"";
      if(!pending.candidate.release.native_pair_sha256.empty())
        row+=",\"nativePairManifestSha256\":\""+
            std::string(pending.candidate.release.native_pair_sha256)+"\"";
      row+="},\"highestAcceptedSequence\":"+
          std::to_string(prior.highest_accepted_sequence)+
          ",\"state\":\"READY\"}\n";
    } else if (outcome==NativeJournalFinalization::rolled_back) {
      if (sequence!=prior.active_sequence || revision!=prior.active_revision) {
        proposed_append.clear(); return false;
      }
      // The previously validated canonical pending row contains the full
      // reserved candidate identity. Preserve it byte-for-byte.
      row=std::string(raw.substr(start+1));
      constexpr std::string_view from="\"state\":\"PENDING\"";
      const auto at=row.find(from);
      if (at==std::string::npos) {
        proposed_append.clear(); return false;
      }
      row.replace(at,from.size(),"\"state\":\"ROLLED_BACK\"");
    } else {
      proposed_append.clear(); return false;
    }
    if (row.size()>kMaxBytes-raw.size()) {
      proposed_append.clear(); return false;
    }
    std::string combined(raw);
    combined+=row;
    NativeJournalLedgerObservation after{};
    if (!validate_native_journal_canonical_state(combined,after) ||
        after.records!=prior.records+1 ||
        after.highest_accepted_sequence!=prior.highest_accepted_sequence ||
        after.active_sequence!=sequence || after.active_revision!=revision ||
        after.state!=(outcome==NativeJournalFinalization::activated ?
          NativeJournalState::ready : NativeJournalState::rolled_back)) {
      proposed_append.clear(); return false;
    }
    proposed_append=std::move(row);
    return true;
  } catch (...) {
    proposed_append.clear();
    return false;
  }
}
}  // namespace kmj::supervisor
