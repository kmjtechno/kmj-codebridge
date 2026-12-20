#include "native_signed_pair_verifier.hpp"
#include "native_ed25519_verify.hpp"
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <bcrypt.h>
#include <sddl.h>
#include <array>
#include <cstring>
#include <limits>
#include <string_view>
#include <vector>
#include <utility>

namespace kmj::supervisor {
namespace {
constexpr std::array<std::uint8_t, 32> kOwnerSpkiSha256 = {0x2c,0x49,0xc1,0xce,0xa0,0x1c,0x66,0x24,0x16,0xfd,0x6b,0x6b,0xb4,0xf1,0xeb,0x1d,0x66,0x61,0x65,0xc5,0xfc,0xb5,0x8b,0xeb,0xc4,0x36,0xc7,0xe6,0x41,0x6c,0x51,0xf8};
constexpr std::array<std::uint8_t, 12> kEd25519SpkiPrefix = {
    0x30,0x2a,0x30,0x05,0x06,0x03,0x2b,0x65,0x70,0x03,0x21,0x00};

bool take(std::string_view& remaining, std::string_view exact) noexcept {
  if (!remaining.starts_with(exact)) return false;
  remaining.remove_prefix(exact.size());
  return true;
}
bool parse_number(std::string_view& in, std::uint64_t max,
                  std::uint64_t& result) noexcept {
  if (in.empty() || in[0] < '1' || in[0] > '9') return false;
  std::uint64_t count = 0;
  std::size_t index = 0;
  while (index < in.size() && in[index] >= '0' && in[index] <= '9') {
    const unsigned int digit = static_cast<unsigned int>(in[index]-'0');
    if (count > (max - digit) / 10) return false;
    count = count * 10 + digit;
    ++index;
  }
  if (index == 0 || count == 0 || count > max) return false;
  in.remove_prefix(index);
  result = count;
  return true;
}
int hex(char value) noexcept {
  if (value >= '0' && value <= '9') return value-'0';
  if (value >= 'a' && value <= 'f') return value-'a'+10;
  return -1;
}
bool parse_digest(std::string_view& remaining,
                  std::array<std::uint8_t,32>& out) noexcept {
  if (remaining.size() < 64) return false;
  for (std::size_t i = 0; i < 32; ++i) {
    const int a = hex(remaining[2*i]), b = hex(remaining[2*i+1]);
    if (a < 0 || b < 0) return false;
    out[i] = static_cast<std::uint8_t>((a << 4) | b);
  }
  remaining.remove_prefix(64);
  return true;
}
bool component(std::string_view& in, NativePairComponent& out,
               std::uint64_t limit) noexcept {
  if (!take(in, "{\"sha256\":\"") ||
      !parse_digest(in, out.sha256) ||
      !take(in, "\",\"bytes\":") ||
      !parse_number(in, limit, out.bytes) ||
      !take(in, "}"))
    return false;
  return true;
}
bool pinned_owner_public_key(
    std::span<const std::uint8_t,32> public_key) noexcept {
  BCRYPT_ALG_HANDLE provider = nullptr;
  BCRYPT_HASH_HANDLE hash = nullptr;
  try {
    if (!BCRYPT_SUCCESS(BCryptOpenAlgorithmProvider(
        &provider, BCRYPT_SHA256_ALGORITHM, nullptr, 0))) return false;
    DWORD hash_length=0, object_length=0, returned=0;
    if (!BCRYPT_SUCCESS(BCryptGetProperty(provider, BCRYPT_HASH_LENGTH,
            reinterpret_cast<PUCHAR>(&hash_length), sizeof(hash_length),
            &returned, 0)) ||
        hash_length != 32 ||
        !BCRYPT_SUCCESS(BCryptGetProperty(provider, BCRYPT_OBJECT_LENGTH,
            reinterpret_cast<PUCHAR>(&object_length), sizeof(object_length),
            &returned, 0)) ||
        object_length == 0 || object_length > 8192) {
      BCryptCloseAlgorithmProvider(provider, 0);
      return false;
    }
    std::vector<UCHAR> object(object_length);
    if (!BCRYPT_SUCCESS(BCryptCreateHash(
        provider, &hash, object.data(), object_length,
        nullptr, 0, 0))) {
      BCryptCloseAlgorithmProvider(provider, 0);
      return false;
    }
    std::array<UCHAR, 44> der{};
    std::memcpy(der.data(), kEd25519SpkiPrefix.data(), 12);
    std::memcpy(der.data()+12, public_key.data(), 32);
    std::array<UCHAR, 32> digest{};
    const bool okay =
        BCRYPT_SUCCESS(BCryptHashData(hash, der.data(),
                                     static_cast<ULONG>(der.size()), 0)) &&
        BCRYPT_SUCCESS(BCryptFinishHash(hash, digest.data(),
                                       static_cast<ULONG>(digest.size()), 0));
    BCryptDestroyHash(hash);
    BCryptCloseAlgorithmProvider(provider, 0);
    if (!okay) return false;
    unsigned int delta = 0;
    for (std::size_t i = 0; i < digest.size(); ++i)
      delta |= static_cast<unsigned int>(digest[i] ^ kOwnerSpkiSha256[i]);
    return delta == 0;
  } catch (...) {
    if (hash) BCryptDestroyHash(hash);
    if (provider) BCryptCloseAlgorithmProvider(provider, 0);
    return false;
  }
}
bool quoted_field(std::string_view& in,std::string& out,
                  std::size_t min,std::size_t max,bool scope) {
  const auto end=in.find('"');
  if(end==std::string_view::npos || end<min || end>max)return false;
  const auto value=in.substr(0,end);
  for(const char ch:value) {
    const bool alnum=(ch>='A'&&ch<='Z')||(ch>='a'&&ch<='z')||
        (ch>='0'&&ch<='9');
    if(scope ? !(alnum || ch=='_' || ch=='-') :
        !((ch>='0'&&ch<='9')||ch=='-'||ch=='S'))return false;
  }
  out.assign(value);
  in.remove_prefix(end+1);
  return true;
}
bool canonical_owner_account(std::string_view value) {
  if(!(value.starts_with("S-1-5-21-")||value.starts_with("S-1-12-1-")))
    return false;
  const std::wstring wide(value.begin(),value.end());
  PSID sid=nullptr;
  if(!ConvertStringSidToSidW(wide.c_str(),&sid))return false;
  LPWSTR canonical=nullptr;
  const bool valid=IsValidSid(sid) && *GetSidSubAuthorityCount(sid)==5 &&
      ConvertSidToStringSidW(sid,&canonical) && wide==canonical;
  if(canonical)LocalFree(canonical);
  LocalFree(sid);
  return valid;
}
bool quoted_hex(std::string_view& in,std::string& out,std::size_t length) {
  if(in.size()<=length || in[length]!='"')return false;
  for(std::size_t i=0;i<length;++i)if(hex(in[i])<0)return false;
  out.assign(in.substr(0,length));
  in.remove_prefix(length+1);
  return true;
}
}  // namespace

bool parse_canonical_native_owner_enrollment(
    std::span<const std::uint8_t> raw,
    NativeOwnerEnrollmentGrant& output) noexcept {
  output=NativeOwnerEnrollmentGrant{};
  try {
    if(raw.empty() || raw.size()>2048)return false;
    std::string_view in(reinterpret_cast<const char*>(raw.data()),raw.size());
    NativeOwnerEnrollmentGrant grant{};
    if(!take(in,"{\"schema\":1,\"keyId\":\"kmj-release-2026\","
        "\"purpose\":\"native-owner-enrollment-v1\",\"device\":\"") ||
       !quoted_field(in,grant.device,1,64,true) ||
       !take(in,",\"project\":\"") ||
       !quoted_field(in,grant.project,1,64,true) ||
       !take(in,",\"ownerSid\":\"") ||
       !quoted_field(in,grant.owner_sid,1,184,false) ||
       !canonical_owner_account(grant.owner_sid) ||
       !take(in,",\"enrollmentId\":\"") ||
       !quoted_hex(in,grant.enrollment_id,32) ||
       grant.enrollment_id==std::string(32,'0') ||
       !take(in,",\"sequence\":") ||
       !parse_number(in,9007199254740991ULL,grant.sequence) ||
       !take(in,",\"revision\":\"") ||
       !quoted_hex(in,grant.revision,40) ||
       !take(in,",\"issuedAt\":") ||
       !parse_number(in,253402300799ULL,grant.issued_at) ||
       !take(in,",\"expiresAt\":") ||
       !parse_number(in,253402300799ULL,grant.expires_at) ||
       !take(in,"}") || !in.empty() ||
       grant.expires_at<=grant.issued_at ||
       grant.expires_at-grant.issued_at>86400)
      return false;
    output=std::move(grant);
    return true;
  } catch (...) {return false;}
}

bool native_owner_enrollment_matches(
    const NativeOwnerEnrollmentGrant& grant,
    std::string_view device,std::string_view project,
    std::uint64_t sequence,std::string_view revision,
    std::uint64_t now) noexcept {
  return !device.empty() && !project.empty() && sequence>0 &&
      revision.size()==40 && grant.device==device && grant.project==project &&
      grant.sequence==sequence && grant.revision==revision &&
      grant.issued_at>0 && now>=grant.issued_at &&
      now<grant.expires_at && grant.expires_at>grant.issued_at &&
      grant.expires_at-grant.issued_at<=86400;
}

bool verify_native_owner_enrollment(
    std::span<const std::uint8_t> raw,
    std::span<const std::uint8_t,64> signature,
    std::span<const std::uint8_t,32> public_key,
    NativeOwnerEnrollmentGrant& output) noexcept {
  output=NativeOwnerEnrollmentGrant{};
  NativeOwnerEnrollmentGrant grant{};
  if(!parse_canonical_native_owner_enrollment(raw,grant) ||
      !pinned_owner_public_key(public_key) ||
      !verify_ed25519_strict(raw,signature,public_key))return false;
  output=std::move(grant);
  return true;
}

bool parse_canonical_native_first_activation_grant(
    std::span<const std::uint8_t> raw,
    NativeFirstActivationGrant& output) noexcept {
  output=NativeFirstActivationGrant{};
  try {
    if(raw.empty() || raw.size()>4096)return false;
    std::string_view in(reinterpret_cast<const char*>(raw.data()),raw.size());
    NativeFirstActivationGrant grant{};
    if(!take(in,"{\"schema\":1,\"keyId\":\"kmj-release-2026\","
       "\"purpose\":\"native-scm-activation-installer-v1\","
       "\"device\":\"") ||
       !quoted_field(in,grant.device,1,64,true) ||
       !take(in,",\"project\":\"") ||
       !quoted_field(in,grant.project,1,64,true) ||
       !take(in,",\"ownerSid\":\"") ||
       !quoted_field(in,grant.owner_sid,1,184,false) ||
       !canonical_owner_account(grant.owner_sid) ||
       !take(in,",\"sequence\":") ||
       !parse_number(in,9007199254740991ULL,grant.sequence) ||
       grant.sequence<1 ||
       !take(in,",\"revision\":\"") ||
       !quoted_hex(in,grant.revision,40) ||
       !take(in,",\"journalSha256\":\"") ||
       !parse_digest(in,grant.journal_sha256) ||
       !take(in,"\",\"nativePairManifestSha256\":\"") ||
       !parse_digest(in,grant.native_pair_sha256) ||
       !take(in,"\",\"msiSha256\":\"") ||
       !parse_digest(in,grant.msi_sha256) ||
       !take(in,"\",\"msiBytes\":") ||
       !parse_number(in,32ULL*1024*1024,grant.msi_bytes) ||
       grant.msi_bytes<1024 ||
       !take(in,",\"issuedAt\":") ||
       !parse_number(in,253402300799ULL,grant.issued_at) ||
       grant.issued_at<1 ||
       !take(in,",\"expiresAt\":") ||
       !parse_number(in,253402300799ULL,grant.expires_at) ||
       !take(in,"}") || !in.empty() ||
       grant.expires_at<=grant.issued_at ||
       grant.expires_at-grant.issued_at>3600)
      return false;
    // A zero digest cannot represent a protected READY journal, signed
    // native pair or fixed MSI. Reject the intent before signature use.
    const auto nonzero=[](const std::array<std::uint8_t,32>& digest) {
      for(const auto byte:digest)if(byte!=0)return true;
      return false;
    };
    if(!nonzero(grant.journal_sha256) ||
       !nonzero(grant.native_pair_sha256) ||
       !nonzero(grant.msi_sha256))
      return false;
    output=std::move(grant);
    return true;
  } catch (...) {return false;}
}

bool verify_native_first_activation_grant(
    std::span<const std::uint8_t> raw,
    std::span<const std::uint8_t,64> signature,
    std::span<const std::uint8_t,32> public_key,
    std::uint64_t now,
    NativeFirstActivationGrant& output) noexcept {
  output=NativeFirstActivationGrant{};
  NativeFirstActivationGrant grant{};
  if(!parse_canonical_native_first_activation_grant(raw,grant) ||
     now<grant.issued_at || now>=grant.expires_at ||
     !pinned_owner_public_key(public_key) ||
     !verify_ed25519_strict(raw,signature,public_key))return false;
  output=std::move(grant);
  return true;
}

bool parse_canonical_native_maintenance_grant(
    std::span<const std::uint8_t> raw,
    NativeMaintenanceGrant& output) noexcept {
  output=NativeMaintenanceGrant{};
  try {
    if(raw.empty() || raw.size()>4096)return false;
    std::string_view in(reinterpret_cast<const char*>(raw.data()),raw.size());
    NativeMaintenanceGrant grant{};
    if(!take(in,"{\"schema\":1,\"keyId\":\"kmj-release-2026\","
       "\"purpose\":\"native-clean-reinstall-maintenance-v1\","
       "\"device\":\"") ||
       !quoted_field(in,grant.device,1,64,true) ||
       !take(in,",\"project\":\"") ||
       !quoted_field(in,grant.project,1,64,true) ||
       !take(in,",\"ownerSid\":\"") ||
       !quoted_field(in,grant.owner_sid,1,184,false) ||
       !canonical_owner_account(grant.owner_sid) ||
       !take(in,",\"enrollmentId\":\"") ||
       !quoted_hex(in,grant.enrollment_id,32) ||
       grant.enrollment_id==std::string(32,'0') ||
       !take(in,",\"sequence\":") ||
       !parse_number(in,9007199254740991ULL,grant.sequence) ||
       !take(in,",\"revision\":\"") ||
       !quoted_hex(in,grant.revision,40) ||
       !take(in,",\"serviceName\":\"KMJ-CodeBridge-SupervisorV2\","
                "\"originalJournalSha256\":\"") ||
       !parse_digest(in,grant.original_journal_sha256) ||
       !take(in,"\",\"stoppedServicePreimageSha256\":\"") ||
       !parse_digest(in,grant.stopped_service_preimage_sha256) ||
       !take(in,"\",\"predecessorBackupSha256\":\"") ||
       !parse_digest(in,grant.predecessor_backup_sha256) ||
       !take(in,"\",\"replacementPairSha256\":\"") ||
       !parse_digest(in,grant.replacement_pair_sha256) ||
       !take(in,"\",\"installerSha256\":\"") ||
       !parse_digest(in,grant.installer_sha256) ||
       !take(in,"\",\"grantId\":\"") ||
       !quoted_hex(in,grant.grant_id,32) ||
       grant.grant_id==std::string(32,'0') ||
       !take(in,",\"issuedAt\":") ||
       !parse_number(in,253402300799ULL,grant.issued_at) ||
       !take(in,",\"expiresAt\":") ||
       !parse_number(in,253402300799ULL,grant.expires_at) ||
       !take(in,"}") || !in.empty() ||
       grant.expires_at<=grant.issued_at ||
       grant.expires_at-grant.issued_at>600)
      return false;
    // A syntactically valid zero digest can never identify the predecessor,
    // protected ledger, fixed installer or signed replacement.
    const auto has_nonzero=[](const std::array<std::uint8_t,32>& digest) {
      for(const auto value:digest)if(value!=0)return true;
      return false;
    };
    if(!has_nonzero(grant.original_journal_sha256) ||
       !has_nonzero(grant.stopped_service_preimage_sha256) ||
       !has_nonzero(grant.predecessor_backup_sha256) ||
       !has_nonzero(grant.replacement_pair_sha256) ||
       !has_nonzero(grant.installer_sha256))
      return false;
    output=std::move(grant);
    return true;
  } catch (...) {return false;}
}

bool native_maintenance_grant_matches_expected(
    const NativeMaintenanceGrant& parsed,
    const NativeMaintenanceGrant& expected) noexcept {
  // The independent expected tuple is created only after protected local
  // journal/service/backup/installer readback. A pinned signature for another
  // device, service preimage or predecessor is not enough for P520 custody.
  return parsed.sequence>0 && parsed.device==expected.device &&
      parsed.project==expected.project &&
      parsed.owner_sid==expected.owner_sid &&
      parsed.enrollment_id==expected.enrollment_id &&
      parsed.sequence==expected.sequence &&
      parsed.revision==expected.revision &&
      parsed.original_journal_sha256==expected.original_journal_sha256 &&
      parsed.stopped_service_preimage_sha256==
          expected.stopped_service_preimage_sha256 &&
      parsed.predecessor_backup_sha256==expected.predecessor_backup_sha256 &&
      parsed.replacement_pair_sha256==expected.replacement_pair_sha256 &&
      parsed.installer_sha256==expected.installer_sha256 &&
      parsed.grant_id==expected.grant_id &&
      parsed.issued_at==expected.issued_at &&
      parsed.expires_at==expected.expires_at;
}

bool verify_native_maintenance_grant(
    std::span<const std::uint8_t> raw,
    std::span<const std::uint8_t,64> signature,
    std::span<const std::uint8_t,32> public_key,
    std::uint64_t now,
    const NativeMaintenanceGrant& expected,
    NativeMaintenanceGrant& output) noexcept {
  output=NativeMaintenanceGrant{};
  NativeMaintenanceGrant grant{};
  if(!parse_canonical_native_maintenance_grant(raw,grant) ||
     !native_maintenance_grant_matches_expected(grant,expected) ||
     now<grant.issued_at || now>=grant.expires_at ||
     !pinned_owner_public_key(public_key) ||
     !verify_ed25519_strict(raw,signature,public_key))
    return false;
  output=std::move(grant);
  return true;
}

bool parse_canonical_native_pair(
    std::span<const std::uint8_t> raw,
    ParsedNativePairManifest& output) noexcept {
  // Never retain a previously verified manifest after a malformed refresh.
  // A caller inspecting output despite a false return sees no old release.
  output = ParsedNativePairManifest{};
  try {
    if (raw.empty() || raw.size() > 16384) return false;
    std::string_view text(
        reinterpret_cast<const char*>(raw.data()), raw.size());
    ParsedNativePairManifest candidate{};
    if (!take(text,
        "{\"schema\":1,\"keyId\":\"kmj-release-2026\","
        "\"platform\":\"win32-x64\",\"sequence\":") ||
        !parse_number(text, 9007199254740991ULL, candidate.sequence) ||
        !take(text, ",\"revision\":\"") ||
        text.size() < 40)
      return false;
    for (std::size_t i=0; i<40; ++i)
      if (hex(text[i]) < 0) return false;
    candidate.revision.assign(text.substr(0,40));
    text.remove_prefix(40);
    if (!take(text, "\",\"components\":{\"runtimeArchive\":") ||
        !component(text, candidate.runtime_archive, 64ull*1024*1024) ||
        !take(text, ",\"supervisorExe\":") ||
        !component(text, candidate.supervisor_exe, 1024ull*1024) ||
        !take(text, ",\"ownerControlExe\":") ||
        !component(text, candidate.owner_control_exe, 1024ull*1024) ||
        !take(text, "}}") || !text.empty())
      return false;
    // Manifest data is not trusted until its detached signature is verified.
    output = candidate;
    return true;
  } catch (...) {
    return false;
  }
}

bool native_runtime_manifest_matches_pair(
    std::span<const std::uint8_t> raw,
    const ParsedNativePairManifest& pair) noexcept {
  try {
    if(raw.empty() || raw.size()>65536 || pair.sequence==0 ||
       pair.revision.size()!=40 || pair.runtime_archive.bytes==0)return false;
    std::string_view in(reinterpret_cast<const char*>(raw.data()),raw.size());
    std::uint64_t sequence=0,bytes=0;
    std::string revision,version;
    std::array<std::uint8_t,32> digest{};
    if(!take(in,"{\n  \"schema\": 1,\n  \"product\": \"KMJ CodeBridge\","
        "\n  \"channel\": \"stable\",\n  \"sequence\": ") ||
       !parse_number(in,9007199254740991ULL,sequence) ||
       sequence!=pair.sequence ||
       !take(in,",\n  \"version\": \""))return false;
    const auto version_end=in.find('"');
    if(version_end==std::string_view::npos || version_end==0 ||
       version_end>128)return false;
    version.assign(in.substr(0,version_end));
    for(const auto ch:version)
      if(!((ch>='a' && ch<='z') || (ch>='A' && ch<='Z') ||
           (ch>='0' && ch<='9') || ch=='.' || ch=='-'))return false;
    in.remove_prefix(version_end+1);
    if(!take(in,",\n  \"revision\": \"") ||
       !quoted_hex(in,revision,40) || revision!=pair.revision ||
       !take(in,",\n  \"archive\": \""))return false;
    const std::string url="https://kmjtechno.com/codebridge/releases/stable/"+
        revision+"/kmj-codebridge-"+version+"-"+revision.substr(0,12)+".tar.gz";
    if(!take(in,url) || !take(in,"\",\n  \"sha256\": \"") ||
       !parse_digest(in,digest) || digest!=pair.runtime_archive.sha256 ||
       !take(in,"\",\n  \"bytes\": ") ||
       !parse_number(in,64ULL*1024*1024,bytes) ||
       bytes!=pair.runtime_archive.bytes ||
       !take(in,",\n  \"nodeMajor\": 24,\n  \"publishedAt\": \""))return false;
    // The signed publisher validates the ISO timestamp. Restrict the native
    // grammar further to an ASCII date/time string with no escape syntax.
    const auto end=in.find('"');
    if(end==std::string_view::npos || end<20 || end>40)return false;
    for(const auto ch:in.substr(0,end))
      if(!((ch>='0' && ch<='9') || ch=='T' || ch=='Z' ||
           ch=='+' || ch=='-' || ch=='.' || ch==':'))return false;
    in.remove_prefix(end+1);
    return take(in,",\n  \"keyId\": \"kmj-release-2026\"\n}\n") &&
        in.empty();
  } catch (...) {return false;}
}

bool verify_native_runtime_manifest(
    std::span<const std::uint8_t> raw,
    std::span<const std::uint8_t,64> signature,
    std::span<const std::uint8_t,32> public_key,
    const ParsedNativePairManifest& pair) noexcept {
  return native_runtime_manifest_matches_pair(raw,pair) &&
      pinned_owner_public_key(public_key) &&
      verify_ed25519_strict(raw,signature,public_key);
}

bool NativeSignedPairVerifier::verify(
    std::span<const std::uint8_t> raw,
    std::span<const std::uint8_t, 64> detached_signature,
    std::span<const std::uint8_t, 32> public_key,
    ParsedNativePairManifest& output) noexcept {
  // Do not let an invalid signature leave a prior accepted release behind.
  output = ParsedNativePairManifest{};
  ParsedNativePairManifest parsed{};
  if (!parse_canonical_native_pair(raw, parsed) ||
      !pinned_owner_public_key(public_key) ||
      !verify_ed25519_strict(raw, detached_signature, public_key))
    return false;
  output = parsed;
  return true;
}
}  // namespace kmj::supervisor
