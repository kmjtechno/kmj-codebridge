#include "native_maintenance_intent_file_custody.hpp"
#include "native_maintenance_intent_review.hpp"
#include "native_journal_file_custody.hpp"
#include "native_update_root_acl.hpp"
#include "native_service_install.hpp"
#include <aclapi.h>
#include <bcrypt.h>
#include <string>
#include <string_view>
#include <vector>

namespace kmj::supervisor {
namespace {
struct File final {
  HANDLE h = INVALID_HANDLE_VALUE;
  explicit File(HANDLE value) : h(value) {}
  ~File() { if(h != INVALID_HANDLE_VALUE && h) CloseHandle(h); }
  File(const File&) = delete;
  File& operator=(const File&) = delete;
};
struct Security final {
  PSECURITY_DESCRIPTOR descriptor = nullptr;
  ~Security() { if(descriptor) LocalFree(descriptor); }
};
struct Provider final {
  BCRYPT_ALG_HANDLE h = nullptr;
  ~Provider() { if(h) BCryptCloseAlgorithmProvider(h, 0); }
};
struct Hash final {
  BCRYPT_HASH_HANDLE h = nullptr;
  ~Hash() { if(h) BCryptDestroyHash(h); }
};
bool same_name(std::wstring_view a, std::wstring_view b) noexcept {
  return a.size()==b.size() &&
         CompareStringOrdinal(a.data(), static_cast<int>(a.size()),
                              b.data(), static_cast<int>(b.size()),TRUE)==CSTR_EQUAL;
}
bool same_file(const BY_HANDLE_FILE_INFORMATION& a,
               const BY_HANDLE_FILE_INFORMATION& b) noexcept {
  return a.dwVolumeSerialNumber==b.dwVolumeSerialNumber &&
         a.nFileIndexHigh==b.nFileIndexHigh &&
         a.nFileIndexLow==b.nFileIndexLow &&
         a.nNumberOfLinks==b.nNumberOfLinks &&
         a.dwFileAttributes==b.dwFileAttributes &&
         a.nFileSizeHigh==b.nFileSizeHigh &&
         a.nFileSizeLow==b.nFileSizeLow &&
         a.ftLastWriteTime.dwHighDateTime==b.ftLastWriteTime.dwHighDateTime &&
         a.ftLastWriteTime.dwLowDateTime==b.ftLastWriteTime.dwLowDateTime;
}
std::wstring fixed_maintenance_file() {
  constexpr std::wstring_view suffix=L"\\KMJ\\kmj-supervisor-v2.exe";
  std::wstring path=fixed_native_service_image_path();
  if(path.size()<=suffix.size() || !path.ends_with(suffix))return {};
  path.resize(path.size()-suffix.size());
  path+=L"\\KMJ-CodeBridge-SignedUpdate\\maintenance-intent.jsonl";
  return path;
}
bool held_path(HANDLE file,std::wstring_view expected) {
  std::vector<wchar_t> buffer(32768);
  const DWORD length=GetFinalPathNameByHandleW(
      file,buffer.data(),static_cast<DWORD>(buffer.size()),FILE_NAME_NORMALIZED);
  if(!length || length>=buffer.size())return false;
  std::wstring_view path(buffer.data(),length);
  if(path.starts_with(L"\\\\?\\"))path.remove_prefix(4);
  return same_name(path,expected);
}
bool protected_file_acl(HANDLE file) noexcept {
  PSECURITY_DESCRIPTOR raw=nullptr;
  PSID owner=nullptr;
  PACL dacl=nullptr;
  const DWORD error=GetSecurityInfo(file,SE_FILE_OBJECT,
      OWNER_SECURITY_INFORMATION|DACL_SECURITY_INFORMATION,
      &owner,nullptr,&dacl,nullptr,&raw);
  Security security{raw};
  return error==ERROR_SUCCESS &&
         valid_native_journal_file_acl(security.descriptor);
}
bool hash_held_bytes(std::string_view data,
                     std::array<std::uint8_t,32>& digest) {
  Provider provider{};
  if(!BCRYPT_SUCCESS(BCryptOpenAlgorithmProvider(
      &provider.h,BCRYPT_SHA256_ALGORITHM,nullptr,0)))return false;
  DWORD object_size=0,hash_size=0,returned=0;
  if(!BCRYPT_SUCCESS(BCryptGetProperty(provider.h,BCRYPT_OBJECT_LENGTH,
      reinterpret_cast<PUCHAR>(&object_size),sizeof(object_size),&returned,0)) ||
     object_size==0 || object_size>8192 ||
     !BCRYPT_SUCCESS(BCryptGetProperty(provider.h,BCRYPT_HASH_LENGTH,
      reinterpret_cast<PUCHAR>(&hash_size),sizeof(hash_size),&returned,0)) ||
     hash_size!=digest.size())return false;
  std::vector<UCHAR> buffer(object_size);
  Hash hasher{};
  if(!BCRYPT_SUCCESS(BCryptCreateHash(provider.h,&hasher.h,
      buffer.data(),object_size,nullptr,0,0)) ||
     !BCRYPT_SUCCESS(BCryptHashData(hasher.h,
      reinterpret_cast<PUCHAR>(const_cast<char*>(data.data())),
      static_cast<ULONG>(data.size()),0)) ||
     !BCRYPT_SUCCESS(BCryptFinishHash(hasher.h,
      digest.data(),static_cast<ULONG>(digest.size()),0)))return false;
  return true;
}
}  // namespace

NativeMaintenanceFileCustody observe_native_maintenance_intent_file_custody(
    NativeMaintenanceFileObservation& output) noexcept {
  using Result=NativeMaintenanceFileCustody;
  output=NativeMaintenanceFileObservation{};
  try {
    if(observe_native_update_root_acl()!=
       NativeUpdateRootAclObservation::existing_protected_acl_only)
      return Result::unavailable_or_untrusted;
    const std::wstring path=fixed_maintenance_file();
    if(path.empty())return Result::unavailable_or_untrusted;
    // Preserve ordinary read-only observers, but forbid concurrent writes,
    // deletion and relink while the opened handle is retained.
    File file(CreateFileW(path.c_str(),
        FILE_READ_DATA|FILE_READ_ATTRIBUTES|READ_CONTROL,
        FILE_SHARE_READ,nullptr,OPEN_EXISTING,
        FILE_ATTRIBUTE_NORMAL|FILE_FLAG_OPEN_REPARSE_POINT,nullptr));
    if(file.h==INVALID_HANDLE_VALUE) {
      const DWORD error=GetLastError();
      return error==ERROR_FILE_NOT_FOUND || error==ERROR_PATH_NOT_FOUND ?
          Result::absent_read_only : Result::unavailable_or_untrusted;
    }
    BY_HANDLE_FILE_INFORMATION before{},after{};
    if(GetFileType(file.h)!=FILE_TYPE_DISK ||
       !GetFileInformationByHandle(file.h,&before) ||
       !valid_native_maintenance_file_metadata(before) ||
       !held_path(file.h,path) || !protected_file_acl(file.h))
      return Result::unavailable_or_untrusted;
    const std::uint64_t length =
        (static_cast<std::uint64_t>(before.nFileSizeHigh)<<32) |
        before.nFileSizeLow;
    LARGE_INTEGER start{};
    if(!SetFilePointerEx(file.h,start,nullptr,FILE_BEGIN))
      return Result::unavailable_or_untrusted;
    std::string raw(static_cast<std::size_t>(length),'\0');
    std::size_t offset=0;
    while(offset<raw.size()) {
      const std::size_t remaining=raw.size()-offset;
      const DWORD requested=static_cast<DWORD>(
          remaining>65536?65536:remaining);
      DWORD count=0;
      if(!ReadFile(file.h,raw.data()+offset,requested,&count,nullptr) ||
         count==0 || count>requested)
        return Result::unavailable_or_untrusted;
      offset+=count;
    }
    NativeMaintenanceIntentReview parsed{};
    NativeMaintenanceFileObservation result{};
    if(!inspect_native_maintenance_intent_review(raw,parsed) ||
       !hash_held_bytes(raw,result.sha256) ||
       !protected_file_acl(file.h) ||
       !GetFileInformationByHandle(file.h,&after) ||
       !valid_native_maintenance_file_metadata(after) ||
       !same_file(before,after) || !held_path(file.h,path) ||
       observe_native_update_root_acl()!=
           NativeUpdateRootAclObservation::existing_protected_acl_only)
      return Result::unavailable_or_untrusted;
    // Expose bounded, non-secret canonical metadata only. Even a protected
    // observation is NOT signed consumption or durable rollback authority.
    result.bytes=length;
    result.rows=parsed.rows;
    result.last_sequence=parsed.last_sequence;
    result.pending=parsed.pending;
    output=result;
    return Result::canonical_protected_bytes_only;
  } catch (...) {
    output=NativeMaintenanceFileObservation{};
    return Result::unavailable_or_untrusted;
  }
}
}  // namespace kmj::supervisor
