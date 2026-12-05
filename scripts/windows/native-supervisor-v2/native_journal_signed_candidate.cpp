#include "native_journal_signed_candidate.hpp"
#include <bcrypt.h>
#include <array>
#include <cstdint>
#include <span>
#include <string>
#include <string_view>
#include <vector>

namespace kmj::supervisor {
namespace {
class Provider final {
 public:
  ~Provider() { if(handle) BCryptCloseAlgorithmProvider(handle,0); }
  BCRYPT_ALG_HANDLE handle=nullptr;
};
class Hasher final {
 public:
  ~Hasher() { if(handle) BCryptDestroyHash(handle); }
  BCRYPT_HASH_HANDLE handle=nullptr;
};
bool hash_exact_manifest(std::span<const std::uint8_t> raw,
                         std::array<std::uint8_t,32>& out) {
  if(raw.empty() || raw.size()>65536)return false;
  Provider provider;
  if(!BCRYPT_SUCCESS(BCryptOpenAlgorithmProvider(
      &provider.handle,BCRYPT_SHA256_ALGORITHM,nullptr,0)))
    return false;
  DWORD object_length=0,hash_length=0,returned=0;
  if(!BCRYPT_SUCCESS(BCryptGetProperty(provider.handle,BCRYPT_OBJECT_LENGTH,
      reinterpret_cast<PUCHAR>(&object_length),sizeof(object_length),
      &returned,0)) ||
     !BCRYPT_SUCCESS(BCryptGetProperty(provider.handle,BCRYPT_HASH_LENGTH,
      reinterpret_cast<PUCHAR>(&hash_length),sizeof(hash_length),
      &returned,0)) ||
     object_length==0 || object_length>8192 || hash_length!=32)
    return false;
  std::vector<UCHAR> state(object_length);
  Hasher hash;
  if(!BCRYPT_SUCCESS(BCryptCreateHash(provider.handle,&hash.handle,
      state.data(),object_length,nullptr,0,0)) ||
     !BCRYPT_SUCCESS(BCryptHashData(hash.handle,
      const_cast<PUCHAR>(raw.data()),static_cast<ULONG>(raw.size()),0)))
    return false;
  return BCRYPT_SUCCESS(BCryptFinishHash(hash.handle,out.data(),32,0));
}
std::string to_hex(std::span<const std::uint8_t> digest) {
  constexpr char kDigits[]="0123456789abcdef";
  std::string result;
  result.reserve(digest.size()*2);
  for(const auto byte:digest) {
    result.push_back(kDigits[byte>>4]);
    result.push_back(kDigits[byte&15]);
  }
  return result;
}
}  // namespace

bool decode_native_pair_signature(
    std::string_view encoded, std::array<std::uint8_t,64>& output) noexcept {
  output.fill(0);
  if(encoded.size()!=86)return false;
  std::array<std::uint8_t,64> decoded{};
  unsigned int accumulator=0, bits=0;
  std::size_t offset=0;
  for(const unsigned char ch:encoded) {
    unsigned int value;
    if(ch>='A' && ch<='Z')value=ch-'A';
    else if(ch>='a' && ch<='z')value=ch-'a'+26;
    else if(ch>='0' && ch<='9')value=ch-'0'+52;
    else if(ch=='-')value=62;
    else if(ch=='_')value=63;
    else return false;
    accumulator=(accumulator<<6)|value;
    bits+=6;
    if(bits>=8) {
      bits-=8;
      if(offset>=decoded.size())return false;
      decoded[offset++]=static_cast<std::uint8_t>(accumulator>>bits);
      accumulator&=(1u<<bits)-1u;
    }
  }
  if(offset!=decoded.size() || bits!=4 || accumulator!=0)return false;
  output=decoded;
  return true;
}

bool observe_native_retained_runtime_manifest(
    std::string_view expected_sha256,
    std::span<const std::uint8_t> raw,
    std::string_view encoded_signature,
    std::span<const std::uint8_t,32> owner_public_key,
    const ParsedNativePairManifest& pair) noexcept {
  try {
    std::array<std::uint8_t,32> digest{};
    std::array<std::uint8_t,64> signature{};
    return hash_exact_manifest(raw,digest) &&
        expected_sha256==to_hex(digest) &&
        decode_native_pair_signature(encoded_signature,signature) &&
        verify_native_runtime_manifest(raw,signature,owner_public_key,pair);
  } catch (...) {return false;}
}

bool matching_native_journal_candidate_bytes(
    const NativeJournalLedgerObservation& journal,
    const ParsedNativePairManifest& parsed,
    std::span<const std::uint8_t> exact_manifest_bytes) noexcept {
  try {
    if(!journal.canonical_state_transitions_verified ||
       journal.state!=NativeJournalState::pending ||
       journal.durable || journal.activation_authorized ||
       !journal.candidate_sequence ||
       journal.candidate_sequence!=journal.highest_accepted_sequence ||
       journal.candidate_sequence<=journal.active_sequence ||
       parsed.sequence!=journal.candidate_sequence ||
       parsed.revision!=journal.candidate_revision ||
       parsed.runtime_archive.bytes!=journal.candidate_archive_bytes ||
       journal.candidate_archive_sha256!=to_hex(parsed.runtime_archive.sha256))
      return false;
    std::array<std::uint8_t,32> hashed{};
    if(!hash_exact_manifest(exact_manifest_bytes,hashed))return false;
    // Runtime-feed manifest and native-pair manifest are different signed objects.
    // A legacy runtime-only record can never authorize a native pair.
    return !journal.candidate_native_pair_manifest_sha256.empty() &&
        !journal.candidate_native_pair_slot.empty() &&
        !journal.candidate_native_runtime_slot.empty() &&
        journal.candidate_native_pair_manifest_sha256==to_hex(hashed);
  } catch (...) {
    return false;
  }
}

bool matching_native_journal_active_bytes(
    const NativeJournalLedgerObservation& journal,
    const ParsedNativePairManifest& parsed,
    std::span<const std::uint8_t> exact_manifest_bytes) noexcept {
  try {
    if(!journal.canonical_state_transitions_verified ||
       journal.state!=NativeJournalState::ready ||
       journal.durable || journal.activation_authorized ||
       journal.active_sequence==0 ||
       journal.active_sequence!=journal.highest_accepted_sequence ||
       parsed.sequence!=journal.active_sequence ||
       parsed.revision!=journal.active_revision ||
       journal.active_native_pair_manifest_sha256.size()!=64 ||
       journal.active_archive_bytes!=parsed.runtime_archive.bytes ||
       journal.active_archive_sha256!=to_hex(parsed.runtime_archive.sha256))
      return false;
    std::array<std::uint8_t,32> hashed{};
    return hash_exact_manifest(exact_manifest_bytes,hashed) &&
        journal.active_native_pair_manifest_sha256==to_hex(hashed);
  } catch (...) {
    return false;
  }
}

NativeJournalSignedCandidateResult observe_native_signed_pending_candidate(
    const NativeJournalLedgerObservation& journal,
    std::span<const std::uint8_t> exact_manifest_bytes,
    std::span<const std::uint8_t,64> detached_signature,
    std::span<const std::uint8_t,32> owner_public_key,
    NativePairOpenHandles component_handles) noexcept {
  using Result=NativeJournalSignedCandidateResult;
  if(!journal.canonical_state_transitions_verified ||
     journal.state!=NativeJournalState::pending)
    return Result::no_eligible_pending_candidate;
  ParsedNativePairManifest parsed{};
  if(!NativeSignedPairVerifier::verify(
      exact_manifest_bytes,detached_signature,owner_public_key,parsed) ||
     !matching_native_journal_candidate_bytes(
         journal,parsed,exact_manifest_bytes) ||
     observe_native_pair_open_handles(parsed,component_handles)!=
        NativePairBytesObservation::bytes_match_only)
    return Result::signature_manifest_or_file_mismatch;
  // NOT an activation receipt. File root ACL, owner TokenUser, signed
  // release provenance, durable locked journal, drain and rollback still
  // require independent validation before any trusted installation.
  return Result::matched_signature_and_open_component_bytes_only;
}
}  // namespace kmj::supervisor
