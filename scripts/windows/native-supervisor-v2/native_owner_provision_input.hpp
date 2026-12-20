#pragma once
#include <array>
#include <cstdint>
#include <span>
#include <string>
#include <string_view>
#include <istream>
#include <utility>

namespace kmj::supervisor {

// Owner-local dormant provisioning input. No path, executable, service name,
// device or project argument is accepted. All release fields are untrusted
// until the actual protected journal and pinned signatures are verified.
struct DormantProvisionInput {
  std::uint64_t sequence=0,archive_bytes=0;
  std::string revision,archive_sha256,manifest_sha256,pair_sha256;
  std::string pair_slot,runtime_slot;
  std::array<std::uint8_t,32> public_key{};
};

inline bool parse_dormant_provision_input(
    std::span<const std::wstring_view> args,
    DormantProvisionInput& output) noexcept {
  output={};
  try {
    if(args.size()!=9)return false;
    DormantProvisionInput parsed{};
    const auto number=[](std::wstring_view in,std::uint64_t max,
                         std::uint64_t& value) {
      if(in.empty() || in.size()>16 || in.front()<L'1' || in.front()>L'9')
        return false;
      std::uint64_t n=0;
      for(const auto ch:in) {
        if(ch<L'0' || ch>L'9')return false;
        const auto digit=static_cast<std::uint64_t>(ch-L'0');
        if(n>(max-digit)/10)return false;
        n=n*10+digit;
      }
      value=n;
      return n>0 && n<=max;
    };
    const auto hex=[](wchar_t c) {
      return c>=L'0' && c<=L'9'?int(c-L'0'):
          c>=L'a' && c<=L'f'?int(c-L'a'+10):-1;
    };
    const auto digest=[&](std::wstring_view in,std::size_t size,
                         std::string& target) {
      if(in.size()!=size)return false;
      for(const auto ch:in)if(hex(ch)<0)return false;
      target.assign(in.begin(),in.end());
      return true;
    };
    if(!number(args[0],9007199254740991ULL,parsed.sequence) ||
       !digest(args[1],40,parsed.revision) ||
       !digest(args[2],64,parsed.archive_sha256) ||
       !digest(args[3],64,parsed.manifest_sha256) ||
       !digest(args[4],64,parsed.pair_sha256) ||
       !number(args[7],64ULL*1024*1024,parsed.archive_bytes) ||
       args[8].size()!=64)return false;
    const std::wstring prefix=L"candidate-"+std::wstring(
        parsed.revision.begin(),parsed.revision.end())+L"-";
    const auto slot=[&](std::wstring_view in,std::string& target) {
      if(in.size()!=57 || !in.starts_with(prefix))return false;
      for(const auto ch:in.substr(prefix.size()))
        if(!((ch>=L'0' && ch<=L'9') || (ch>=L'a' && ch<=L'z') ||
             (ch>=L'A' && ch<=L'Z')))return false;
      target.assign(in.begin(),in.end());
      return true;
    };
    if(!slot(args[5],parsed.pair_slot) || !slot(args[6],parsed.runtime_slot))
      return false;
    const auto fold=[](char ch) {
      return ch>='A' && ch<='Z'?char(ch-'A'+'a'):ch;
    };
    bool distinct=false;
    for(std::size_t i=0;i<parsed.pair_slot.size();++i)
      if(fold(parsed.pair_slot[i])!=fold(parsed.runtime_slot[i]))distinct=true;
    if(!distinct)return false;
    for(std::size_t i=0;i<parsed.public_key.size();++i) {
      const int a=hex(args[8][2*i]),b=hex(args[8][2*i+1]);
      if(a<0 || b<0)return false;
      parsed.public_key[i]=static_cast<std::uint8_t>((a<<4)|b);
    }
    output=std::move(parsed);
    return true;
  } catch (...) {output={};return false;}
}
// The grant is supplied as two bounded ASCII lines on local stdin.
// No caller path or command interpretation; no grant/SID is logged.
// Cryptographic admission remains exclusively in the locked native backend.
inline bool read_dormant_owner_grant(std::istream& input,
    std::string& grant,std::string& signature) noexcept {
  grant.clear();
  signature.clear();
  try {
    std::string raw,sig;
    const auto line=[&](std::string& out,std::size_t limit) {
      for(;;) {
        const auto ch=input.get();
        if(ch=='\n')return !out.empty();
        if(ch<32 || ch>126 || out.size()>=limit)return false;
        out.push_back(static_cast<char>(ch));
      }
    };
    if(!line(raw,2048) || !line(sig,86) || sig.size()!=86 ||
       input.get()!=std::istream::traits_type::eof() || !input.eof())
      return false;
    for(const auto ch:sig)
      if(!((ch>='A' && ch<='Z') || (ch>='a' && ch<='z') ||
           (ch>='0' && ch<='9') || ch=='-' || ch=='_'))return false;
    grant=std::move(raw);
    signature=std::move(sig);
    return true;
  } catch (...) {grant.clear();signature.clear();return false;}
}
} // namespace kmj::supervisor
