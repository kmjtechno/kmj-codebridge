#include "native_journal_snapshot.hpp"
#include "native_journal_state_machine.hpp"
#include <array>
#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>

using namespace kmj::supervisor;
namespace {
void require(bool condition) {
  if (!condition) throw std::runtime_error("NATIVE_JOURNAL_SNAPSHOT_TEST_FAILED");
}
class TemporaryJournal final {
 public:
  TemporaryJournal() {
    wchar_t directory[MAX_PATH]{},filename[MAX_PATH]{};
    const DWORD n=GetTempPathW(MAX_PATH,directory);
    require(n>0&&n<MAX_PATH);
    require(GetTempFileNameW(directory,L"KJ2",0,filename)!=0);
    path_=filename;
    file_=CreateFileW(path_.c_str(),GENERIC_READ|GENERIC_WRITE,
        FILE_SHARE_READ,nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
    require(file_!=INVALID_HANDLE_VALUE);
  }
  ~TemporaryJournal() {
    if(file_!=INVALID_HANDLE_VALUE)CloseHandle(file_);
    if(!path_.empty())DeleteFileW(path_.c_str());
  }
  TemporaryJournal(const TemporaryJournal&)=delete;
  TemporaryJournal& operator=(const TemporaryJournal&)=delete;
  HANDLE handle()const noexcept{return file_;}
  void replace(std::string_view text) {
    LARGE_INTEGER start{};
    require(SetFilePointerEx(file_,start,nullptr,FILE_BEGIN));
    DWORD written=0;
    require(WriteFile(file_,text.data(),static_cast<DWORD>(text.size()),
                      &written,nullptr) &&
            written==text.size());
    require(SetEndOfFile(file_) && FlushFileBuffers(file_));
  }
 private:
  std::wstring path_;
  HANDLE file_=INVALID_HANDLE_VALUE;
};
std::string hex(const std::array<std::uint8_t,32>& data) {
  constexpr char digits[]="0123456789abcdef";
  std::string value;
  value.reserve(64);
  for(const auto b:data) {
    value.push_back(digits[b>>4]);
    value.push_back(digits[b&15]);
  }
  return value;
}
}  // namespace

int main() {
  try {
    TemporaryJournal file;
    NativeJournalSnapshot snapshot{};
    file.replace("{\"state\":\"READY\"}\n");
    require(read_native_journal_snapshot(file.handle(),snapshot) ==
            NativeJournalSnapshotState::framing_and_hash_only);
    require(snapshot.bytes==18 && snapshot.records==1 &&
            !snapshot.schema_verified && !snapshot.durable);
    require(hex(snapshot.sha256) ==
        "a06039b1464f6ba561c038be4c5c208c40a651fe6f84f183eb90257d05b9e50b");
    file.replace("{\"state\":\"READY\"}\n{\"state\":\"PENDING\"}\n");
    require(read_native_journal_snapshot(file.handle(),snapshot) ==
            NativeJournalSnapshotState::framing_and_hash_only &&
            snapshot.records==2);
    for (const std::string bad : {
        std::string("{}"), std::string("{}\n\n"),
        std::string("[]\n"), std::string("{\r}\n"),
        std::string("{\0}\n",4), std::string("{\xc0\xaf}\n",5),
        std::string("{}\n[]\n"), std::string("")}) {
      file.replace(bad);
      require(read_native_journal_snapshot(file.handle(),snapshot) ==
              NativeJournalSnapshotState::unavailable_or_untrusted);
      require(snapshot.bytes==0 && snapshot.records==0);
    }
    // Integration: hash, canonical parse and sequence transition must
    // all refer to the SAME held file bytes, not a second pathname read.
    const std::string ready =
        "{\"schema\":1,\"device\":\"p520\",\"project\":\"codebridge\","
        "\"active\":{\"sequence\":61,\"revision\":\"" +
        std::string(40,'a') +
        "\"},\"highestAcceptedSequence\":61,\"state\":\"READY\"}\n";
    const std::string pending =
        "{\"schema\":1,\"device\":\"p520\",\"project\":\"codebridge\","
        "\"active\":{\"sequence\":61,\"revision\":\"" +
        std::string(40,'a') +
        "\"},\"highestAcceptedSequence\":62,\"state\":\"PENDING\","
        "\"candidate\":{\"sequence\":62,\"revision\":\"" +
        std::string(40,'b') +
        "\",\"archiveSha256\":\"" + std::string(64,'a') +
        "\",\"manifestSha256\":\"" + std::string(64,'b') +
        "\",\"archiveBytes\":512}}\n";
    NativeJournalLedgerObservation ledger{};
    file.replace(ready+pending);
    require(read_native_journal_canonical_snapshot(
        file.handle(),snapshot,ledger) ==
        NativeJournalSnapshotState::canonical_state_transitions_only);
    require(snapshot.schema_verified && !snapshot.durable &&
        snapshot.records==2 && ledger.records==2 &&
        ledger.state==NativeJournalState::pending &&
        ledger.highest_accepted_sequence==62 &&
        !ledger.activation_authorized && !ledger.durable);
    // Existing framed-only read must NOT independently claim schema proof.
    require(read_native_journal_snapshot(file.handle(),snapshot) ==
        NativeJournalSnapshotState::framing_and_hash_only);
    require(!snapshot.schema_verified);
    // A valid JSONL frame with an invalid state transition must fail
    // without retaining an earlier approved ledger or SHA256 receipt.
    file.replace(ready+ready);
    require(read_native_journal_canonical_snapshot(
        file.handle(),snapshot,ledger) ==
        NativeJournalSnapshotState::unavailable_or_untrusted);
    require(!snapshot.schema_verified && snapshot.bytes==0 &&
        ledger.records==0 && ledger.active_sequence==0 &&
        !ledger.canonical_state_transitions_verified);
        file.replace(std::string(1024*1024+1,'a'));
    require(read_native_journal_snapshot(file.handle(),snapshot) ==
            NativeJournalSnapshotState::unavailable_or_untrusted);
    require(read_native_journal_snapshot(INVALID_HANDLE_VALUE,snapshot) ==
            NativeJournalSnapshotState::unavailable_or_untrusted);
    std::cout << "NATIVE_JOURNAL_FRAMING_HASH_ONLY=PASS\n";
    return 0;
  } catch (...) {
    std::cerr << "NATIVE_JOURNAL_FRAMING_HASH_ONLY=FAIL\n";
    return 1;
  }
}
