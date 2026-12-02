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
} // namespace kmj::supervisor
