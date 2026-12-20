#include "native_pair_component_handles.hpp"
#include "native_component_digest.hpp"
#include <array>
#include <cstdint>

namespace kmj::supervisor {
namespace {
bool observe_regular(HANDLE handle, BY_HANDLE_FILE_INFORMATION& out) noexcept {
  return handle != INVALID_HANDLE_VALUE && handle != nullptr &&
      GetFileType(handle) == FILE_TYPE_DISK &&
      GetFileInformationByHandle(handle, &out) != FALSE &&
      out.nNumberOfLinks == 1 &&
      (out.dwFileAttributes &
       (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DIRECTORY)) == 0;
}
bool same_file(const BY_HANDLE_FILE_INFORMATION& a,
               const BY_HANDLE_FILE_INFORMATION& b) noexcept {
  return a.dwVolumeSerialNumber == b.dwVolumeSerialNumber &&
         a.nFileIndexHigh == b.nFileIndexHigh &&
         a.nFileIndexLow == b.nFileIndexLow;
}
bool unchanged(const BY_HANDLE_FILE_INFORMATION& a,
               const BY_HANDLE_FILE_INFORMATION& b) noexcept {
  return same_file(a,b) &&
         a.nNumberOfLinks == b.nNumberOfLinks &&
         a.dwFileAttributes == b.dwFileAttributes &&
         a.nFileSizeHigh == b.nFileSizeHigh &&
         a.nFileSizeLow == b.nFileSizeLow &&
         a.ftLastWriteTime.dwHighDateTime == b.ftLastWriteTime.dwHighDateTime &&
         a.ftLastWriteTime.dwLowDateTime == b.ftLastWriteTime.dwLowDateTime;
}
}  // namespace

NativePairBytesObservation observe_native_pair_open_handles(
    const ParsedNativePairManifest& manifest,
    NativePairOpenHandles handles) noexcept {
  using Result = NativePairBytesObservation;
  // Explicit role separation: never allow the runtime and native control
  // binary to be satisfied by the SAME file handle or hardlinked file ID.
  const std::array<HANDLE,3> list{
      handles.runtime_archive, handles.supervisor_exe,
      handles.owner_control_exe};
  std::array<BY_HANDLE_FILE_INFORMATION,3> before{},after{};
  for (std::size_t i=0; i<list.size(); ++i)
    if (!observe_regular(list[i],before[i])) return Result::custody_unavailable;
  for (std::size_t i=0; i<list.size(); ++i)
    for (std::size_t j=i+1; j<list.size(); ++j)
      if (same_file(before[i],before[j])) return Result::custody_unavailable;

  const std::array<const NativePairComponent*,3> components{
      &manifest.runtime_archive,&manifest.supervisor_exe,
      &manifest.owner_control_exe};
  constexpr std::array<std::uint64_t,3> limits{
      64ull*1024*1024, 1024ull*1024, 1024ull*1024};
  bool mismatch = false;
  for (std::size_t i=0; i<list.size(); ++i) {
    const auto verified = verify_native_component_sha256(
        list[i], components[i]->sha256, components[i]->bytes, limits[i]);
    if (verified == NativeComponentDigestResult::custody_unavailable)
      return Result::custody_unavailable;
    if (verified == NativeComponentDigestResult::digest_mismatch)
      mismatch = true;
  }
  for (std::size_t i=0; i<list.size(); ++i)
    if (!observe_regular(list[i],after[i]) ||
        !unchanged(before[i],after[i]))
      return Result::custody_unavailable;

  // A matching SHA-256 does not establish owner signature, Windows ACL,
  // installed path, rollback health or authority to register/start SCM.
  return mismatch ? Result::digest_or_size_mismatch :
                    Result::bytes_match_only;
}
}  // namespace kmj::supervisor
