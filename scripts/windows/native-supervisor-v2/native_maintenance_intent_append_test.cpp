#include "native_maintenance_intent_append.hpp"
#include <iostream>
#include <stdexcept>
#include <string>

using namespace kmj::supervisor;
namespace {
void require(bool value) {
  if (!value) throw std::runtime_error("NATIVE_MAINTENANCE_APPEND_TEST_FAILED");
}
struct Fixture final {
  wchar_t path[MAX_PATH]{};
  HANDLE handle = INVALID_HANDLE_VALUE;
  explicit Fixture(const std::string& bytes) {
    wchar_t root[MAX_PATH]{};
    const DWORD length = GetTempPathW(MAX_PATH, root);
    require(length > 0 && length < MAX_PATH);
    require(GetTempFileNameW(root, L"kmj", 0, path) != 0);
    reopen(GENERIC_READ | GENERIC_WRITE);
    DWORD written = 0;
    require(WriteFile(handle, bytes.data(), static_cast<DWORD>(bytes.size()),
                      &written, nullptr) && written == bytes.size() &&
            FlushFileBuffers(handle));
  }
  Fixture(const Fixture&) = delete;
  Fixture& operator=(const Fixture&) = delete;
  void reopen(DWORD rights) {
    if (handle != INVALID_HANDLE_VALUE) {
      require(CloseHandle(handle));
      handle = INVALID_HANDLE_VALUE;
    }
    handle = CreateFileW(path, rights, 0, nullptr, OPEN_EXISTING,
                         FILE_ATTRIBUTE_NORMAL, nullptr);
    require(handle != INVALID_HANDLE_VALUE);
  }
  ~Fixture() {
    if (handle != INVALID_HANDLE_VALUE) CloseHandle(handle);
    if (path[0]) DeleteFileW(path);
  }
};
std::string genesis() {
  return "{\"schema\":1,\"kind\":\"genesis\",\"device\":\"p520\",\"project\":\"kmj-codebridge\",\"ownerSid\":\"S-1-5-21-1-2-3-1001\",\"enrollmentId\":\"" +
         std::string(32,'1') + "\",\"protectedRootSha256\":\"" +
         std::string(64,'a') + "\",\"createdAt\":900}\n";
}
std::string intent(char id='2', unsigned sequence=61, unsigned issued=1000) {
  return "{\"schema\":1,\"kind\":\"intent\",\"grantId\":\"" +
         std::string(32,id) + "\",\"grantSha256\":\"" +
         std::string(64,'a') + "\",\"sequence\":" + std::to_string(sequence) +
         ",\"revision\":\"" + std::string(40,'f') +
         "\",\"originalJournalSha256\":\"" + std::string(64,'a') +
         "\",\"stoppedServicePreimageSha256\":\"" + std::string(64,'b') +
         "\",\"predecessorBackupSha256\":\"" + std::string(64,'c') +
         "\",\"replacementPairSha256\":\"" + std::string(64,'d') +
         "\",\"installerSha256\":\"" + std::string(64,'e') +
         "\",\"issuedAt\":" + std::to_string(issued) +
         ",\"expiresAt\":" + std::to_string(issued+300) + "}\n";
}
std::string terminal() {
  return "{\"schema\":1,\"kind\":\"terminal\",\"grantId\":\"" +
         std::string(32,'2') +
         "\",\"outcome\":\"restored\",\"receiptSha256\":\"" +
         std::string(64,'f') + "\",\"completedAt\":1400}\n";
}
}  // namespace
int main() {
  using A = NativeMaintenanceAppendResult;
  using C = NativeMaintenanceCrashObservation;
  try {
    const std::string g=genesis(), i=intent(), t=terminal();
    require(classify_native_maintenance_crash_bytes(g,g,i)==C::exact_prior_bytes_only);
    require(classify_native_maintenance_crash_bytes(g+i,g,i)==C::exact_complete_record_only);
    for (std::size_t count=1;count<i.size();++count)
      require(classify_native_maintenance_crash_bytes(
                  g+i.substr(0,count),g,i)==C::exact_partial_record_prefix_only);
    require(classify_native_maintenance_crash_bytes(g+i+"x",g,i)==C::unavailable_or_untrusted);
    require(classify_native_maintenance_crash_bytes(g,g,i+t)==C::unavailable_or_untrusted);
    require(observe_native_maintenance_crash_bytes(INVALID_HANDLE_VALUE,g,i)==C::unavailable_or_untrusted);
    Fixture f(g);
    require(observe_native_maintenance_crash_bytes(f.handle,g,i)==C::exact_prior_bytes_only);
    require(append_native_maintenance_intent_record(f.handle,g,t)==A::rejected_before_write);
    require(append_native_maintenance_intent_record(f.handle,g,i)==A::flushed_readback_matches);
    require(observe_native_maintenance_crash_bytes(f.handle,g,i)==C::exact_complete_record_only);
    require(append_native_maintenance_intent_record(f.handle,g,i)==A::rejected_before_write);
    require(append_native_maintenance_intent_record(f.handle,g+i,i)==A::rejected_before_write);
    require(append_native_maintenance_intent_record(f.handle,g+i,t)==A::flushed_readback_matches);
    require(append_native_maintenance_intent_record(f.handle,g+i,t)==A::rejected_before_write);
    require(append_native_maintenance_intent_record(f.handle,g+i+t,t)==A::rejected_before_write);
    const auto next=intent('3',62,1500);
    f.reopen(GENERIC_READ);
    require(append_native_maintenance_intent_record(f.handle,g+i+t,next)==A::recovery_required);
    require(observe_native_maintenance_crash_bytes(f.handle,g+i+t,next)==C::exact_prior_bytes_only);
    require(append_native_maintenance_intent_record(INVALID_HANDLE_VALUE,g,i)==A::rejected_before_write);
    // Disposable torn-write simulation only: the writer must never retry.
    Fixture torn(g);
    LARGE_INTEGER zero{};
    require(SetFilePointerEx(torn.handle,zero,nullptr,FILE_END));
    DWORD written=0;
    const auto partial=i.substr(0,i.size()/2);
    require(WriteFile(torn.handle,partial.data(),static_cast<DWORD>(partial.size()),
                      &written,nullptr) && written==partial.size() &&
            FlushFileBuffers(torn.handle));
    require(observe_native_maintenance_crash_bytes(torn.handle,g,i)==
            C::exact_partial_record_prefix_only);
    require(append_native_maintenance_intent_record(torn.handle,g,i)==
            A::rejected_before_write);
    std::cout<<"NATIVE_MAINTENANCE_APPEND_DISPOSABLE=PASS\n";
    return 0;
  } catch (...) {
    std::cerr<<"NATIVE_MAINTENANCE_APPEND_DISPOSABLE=FAIL\n";
    return 1;
  }
}
