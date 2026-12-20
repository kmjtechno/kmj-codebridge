#include "native_pair_component_handles.hpp"
#include <array>
#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>

using namespace kmj::supervisor;
namespace {
void require(bool ok) {
  if (!ok) throw std::runtime_error("PAIR_OPEN_HANDLE_TEST_FAILED");
}
std::array<std::uint8_t,32> from_hex(std::string_view hex) {
  require(hex.size()==64);
  std::array<std::uint8_t,32> digest{};
  for (std::size_t i=0;i<digest.size();++i) {
    const auto nibble=[](char c)->int{
      if(c>='0'&&c<='9')return c-'0';
      if(c>='a'&&c<='f')return c-'a'+10;
      return -1;
    };
    const int a=nibble(hex[i*2]),b=nibble(hex[i*2+1]);
    require(a>=0&&b>=0);
    digest[i]=static_cast<std::uint8_t>((a<<4)|b);
  }
  return digest;
}
class TemporaryFile final {
 public:
  explicit TemporaryFile(std::string_view content) {
    wchar_t directory[MAX_PATH]{},filename[MAX_PATH]{};
    const DWORD size=GetTempPathW(MAX_PATH,directory);
    require(size>0&&size<MAX_PATH);
    require(GetTempFileNameW(directory,L"KJ2",0,filename)!=0);
    path_=filename;
    handle_=CreateFileW(path_.c_str(), GENERIC_READ|GENERIC_WRITE,
        FILE_SHARE_READ,nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
    require(handle_!=INVALID_HANDLE_VALUE);
    DWORD written=0;
    require(WriteFile(handle_,content.data(),
                      static_cast<DWORD>(content.size()),&written,nullptr) &&
            written==content.size() && FlushFileBuffers(handle_));
  }
  ~TemporaryFile() {
    if(handle_!=INVALID_HANDLE_VALUE)CloseHandle(handle_);
    if(!path_.empty())DeleteFileW(path_.c_str());
  }
  TemporaryFile(const TemporaryFile&)=delete;
  TemporaryFile& operator=(const TemporaryFile&)=delete;
  HANDLE get() const noexcept { return handle_; }
  void tamper(std::string_view data) {
    LARGE_INTEGER start{};
    require(SetFilePointerEx(handle_,start,nullptr,FILE_BEGIN));
    DWORD written=0;
    require(WriteFile(handle_,data.data(),static_cast<DWORD>(data.size()),
                      &written,nullptr) && written==data.size());
    require(FlushFileBuffers(handle_));
  }
 private:
  std::wstring path_;
  HANDLE handle_=INVALID_HANDLE_VALUE;
};
}  // namespace

int main() {
  try {
    TemporaryFile runtime("runtime-archive-payload");
    TemporaryFile supervisor("supervisor-exe-payload");
    TemporaryFile control("owner-control-exe-payload");
    ParsedNativePairManifest manifest{};
    manifest.sequence=62;
    manifest.revision=std::string(40,'a');
    manifest.runtime_archive = {
      from_hex("44ecf0a40624c5b099f600da3ac26c854583d6b896d3a5b2604799e445011efd"),23};
    manifest.supervisor_exe = {
      from_hex("affb2e6cdff409e26a17840ca0b0a136b3416743be5635f954a8082302eb1f22"),22};
    manifest.owner_control_exe = {
      from_hex("cbcb6af3a560101647d1d175c72b7e05ed38c02201326433a45ec1b324023ad7"),25};
    const NativePairOpenHandles files{
      runtime.get(),supervisor.get(),control.get()};
    require(observe_native_pair_open_handles(manifest,files) ==
            NativePairBytesObservation::bytes_match_only);
    require(observe_native_pair_open_handles(manifest,
        {runtime.get(),supervisor.get(),supervisor.get()}) ==
            NativePairBytesObservation::custody_unavailable);
    require(observe_native_pair_open_handles(manifest,
        {runtime.get(),INVALID_HANDLE_VALUE,control.get()}) ==
            NativePairBytesObservation::custody_unavailable);
    require(observe_native_pair_open_handles(manifest,
        {control.get(),supervisor.get(),runtime.get()}) ==
            NativePairBytesObservation::digest_or_size_mismatch);
    manifest.supervisor_exe.sha256[0]^=0x80;
    require(observe_native_pair_open_handles(manifest,files) ==
            NativePairBytesObservation::digest_or_size_mismatch);
    manifest.supervisor_exe.sha256[0]^=0x80;
    manifest.runtime_archive.bytes=22;
    require(observe_native_pair_open_handles(manifest,files) ==
            NativePairBytesObservation::digest_or_size_mismatch);
    manifest.runtime_archive.bytes=23;
    runtime.tamper("runtime-archive-payloae");
    require(observe_native_pair_open_handles(manifest,files) ==
            NativePairBytesObservation::digest_or_size_mismatch);
    std::cout<<"NATIVE_PAIR_THREE_HELD_HANDLES_BYTES_ONLY=PASS\n";
    return 0;
  } catch (...) {
    std::cerr<<"NATIVE_PAIR_THREE_HELD_HANDLES_BYTES_ONLY=FAIL\n";
    return 1;
  }
}
