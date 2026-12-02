#include "native_journal_append.hpp"
#include "native_journal_state_machine.hpp"
#include <string>
#include <cstdint>

namespace kmj::supervisor {
namespace {
constexpr std::size_t kMaxBytes=1024*1024;
bool regular(HANDLE h,BY_HANDLE_FILE_INFORMATION& info) noexcept {
  return h && h!=INVALID_HANDLE_VALUE && GetFileType(h)==FILE_TYPE_DISK &&
      GetFileInformationByHandle(h,&info) && info.nNumberOfLinks==1 &&
      !(info.dwFileAttributes&(FILE_ATTRIBUTE_DIRECTORY|FILE_ATTRIBUTE_REPARSE_POINT));
}
bool same_identity(const BY_HANDLE_FILE_INFORMATION& a,
                   const BY_HANDLE_FILE_INFORMATION& b) noexcept {
  return a.dwVolumeSerialNumber==b.dwVolumeSerialNumber &&
      a.nFileIndexHigh==b.nFileIndexHigh && a.nFileIndexLow==b.nFileIndexLow &&
      a.dwFileAttributes==b.dwFileAttributes && a.nNumberOfLinks==b.nNumberOfLinks;
}
std::uint64_t size_of(const BY_HANDLE_FILE_INFORMATION& i) noexcept {
  return (static_cast<std::uint64_t>(i.nFileSizeHigh)<<32)|i.nFileSizeLow;
}
bool matches_bytes(HANDLE h,std::string_view expected) {
  BY_HANDLE_FILE_INFORMATION a{},b{};
  LARGE_INTEGER zero{};
  if(!regular(h,a) || size_of(a)!=expected.size() ||
      !SetFilePointerEx(h,zero,nullptr,FILE_BEGIN))return false;
  char buf[4096];
  std::size_t offset=0;
  while(offset<expected.size()) {
    const auto remain=expected.size()-offset;
    const DWORD count=static_cast<DWORD>(remain>sizeof(buf)?sizeof(buf):remain);
    DWORD got=0;
    if(!ReadFile(h,buf,count,&got,nullptr) || !got || got>count ||
        std::string_view(buf,got)!=expected.substr(offset,got))return false;
    offset+=got;
  }
  return regular(h,b) && same_identity(a,b) && size_of(b)==expected.size() &&
      a.ftLastWriteTime.dwHighDateTime==b.ftLastWriteTime.dwHighDateTime &&
      a.ftLastWriteTime.dwLowDateTime==b.ftLastWriteTime.dwLowDateTime;
}
} // namespace
NativeJournalAppendResult append_native_journal_record(
    HANDLE h,std::string_view before,std::string_view record) noexcept {
  using Result=NativeJournalAppendResult;
  bool attempted=false;
  try {
    if(before.empty() || before.size()>kMaxBytes || record.empty() ||
        record.size()>kMaxBytes-before.size() || record.back()!='\n' ||
        record.find('\n')!=record.size()-1)return Result::rejected_before_write;
    NativeJournalLedgerObservation prior{},next{};
    if(!validate_native_journal_canonical_state(before,prior))
      return Result::rejected_before_write;
    std::string combined(before);
    combined.append(record);
    if(!validate_native_journal_canonical_state(combined,next) ||
        next.records!=prior.records+1)return Result::rejected_before_write;
    // Never consume a sequence when either possible terminal record cannot
    // fit. This must happen before the first write, just as in JS storage.
    if(next.state==NativeJournalState::pending) {
      std::string terminal;
      if(!plan_native_journal_finalization(combined,
          NativeJournalFinalization::activated,next.device,next.project,
          next.candidate_sequence,next.candidate_revision,terminal) ||
         !plan_native_journal_finalization(combined,
          NativeJournalFinalization::rolled_back,next.device,next.project,
          next.active_sequence,next.active_revision,terminal))
        return Result::rejected_before_write;
    }
    BY_HANDLE_FILE_INFORMATION original{},prewrite{},after{};
    if(!regular(h,original) || !matches_bytes(h,before) ||
        !regular(h,prewrite) || !same_identity(original,prewrite) ||
        size_of(prewrite)!=before.size() ||
        original.ftLastWriteTime.dwHighDateTime!=prewrite.ftLastWriteTime.dwHighDateTime ||
        original.ftLastWriteTime.dwLowDateTime!=prewrite.ftLastWriteTime.dwLowDateTime)
      return Result::rejected_before_write;
    LARGE_INTEGER end{};
    end.QuadPart=static_cast<LONGLONG>(before.size());
    if(!SetFilePointerEx(h,end,nullptr,FILE_BEGIN))
      return Result::rejected_before_write;
    DWORD written=0;
    attempted=true;
    // Never retry a short or failed write: a partial tail may exist.
    if(!WriteFile(h,record.data(),static_cast<DWORD>(record.size()),&written,nullptr) ||
        written!=record.size() || !FlushFileBuffers(h))
      return Result::recovery_required;
    if(!matches_bytes(h,combined) || !regular(h,after) ||
        !same_identity(original,after))
      return Result::recovery_required;
    return Result::flushed_readback_matches;
  } catch (...) {
    return attempted?Result::recovery_required:Result::rejected_before_write;
  }
}

NativeJournalCrashObservation classify_native_journal_crash_bytes(
    std::string_view actual,std::string_view before,
    std::string_view record) noexcept {
  using R=NativeJournalCrashObservation;
  try {
    if(before.empty() || before.size()>kMaxBytes || record.empty() ||
        record.size()>kMaxBytes-before.size() || record.back()!='\n' ||
        record.find('\n')!=record.size()-1 ||
        actual.size()>kMaxBytes)return R::unavailable_or_untrusted;
    NativeJournalLedgerObservation a{},b{};
    if(!validate_native_journal_canonical_state(before,a))
      return R::unavailable_or_untrusted;
    std::string after(before);
    after.append(record);
    if(!validate_native_journal_canonical_state(after,b) ||
        b.records!=a.records+1 ||
        !actual.starts_with(before))return R::unavailable_or_untrusted;
    const auto tail=actual.substr(before.size());
    if(tail.empty())return R::exact_prior_bytes_only;
    if(tail==record)return R::exact_complete_record_only;
    if(tail.size()<record.size() && record.starts_with(tail))
      return R::exact_partial_record_prefix_only;
    return R::unavailable_or_untrusted;
  }catch(...){return R::unavailable_or_untrusted;}
}
NativeJournalCrashObservation observe_native_journal_crash_bytes(
    HANDLE h,std::string_view before,std::string_view record) noexcept {
  using R=NativeJournalCrashObservation;
  try {
    BY_HANDLE_FILE_INFORMATION initial{},final{};
    if(!regular(h,initial) || !size_of(initial) ||
        size_of(initial)>kMaxBytes)return R::unavailable_or_untrusted;
    LARGE_INTEGER zero{};
    if(!SetFilePointerEx(h,zero,nullptr,FILE_BEGIN))
      return R::unavailable_or_untrusted;
    std::string actual(static_cast<std::size_t>(size_of(initial)),'\0');
    std::size_t offset=0;
    while(offset<actual.size()){
      const auto left=actual.size()-offset;
      const DWORD wanted=static_cast<DWORD>(left>65536?65536:left);
      DWORD got=0;
      if(!ReadFile(h,actual.data()+offset,wanted,&got,nullptr) ||
          !got || got>wanted)return R::unavailable_or_untrusted;
      offset+=got;
    }
    if(!regular(h,final) || !same_identity(initial,final) ||
        size_of(initial)!=size_of(final) ||
        initial.ftLastWriteTime.dwHighDateTime!=final.ftLastWriteTime.dwHighDateTime ||
        initial.ftLastWriteTime.dwLowDateTime!=final.ftLastWriteTime.dwLowDateTime)
      return R::unavailable_or_untrusted;
    return classify_native_journal_crash_bytes(actual,before,record);
  }catch(...){return R::unavailable_or_untrusted;}
}
} // namespace kmj::supervisor
