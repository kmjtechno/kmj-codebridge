#include "native_maintenance_grant_intent_binding.hpp"
#include "native_maintenance_intent_review.hpp"
#include <array>
#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>

using namespace kmj::supervisor;
namespace {
void require(bool condition, const char* name) {
  if (!condition) throw std::runtime_error(name);
}
std::span<const std::uint8_t> bytes(const std::string& s) {
  return {reinterpret_cast<const std::uint8_t*>(s.data()),s.size()};
}
std::string grant_text() {
  const std::string hash(64,'a'),rev(40,'f');
  return "{\"schema\":1,\"keyId\":\"kmj-release-2026\","
         "\"purpose\":\"native-clean-reinstall-maintenance-v1\","
         "\"device\":\"p520\",\"project\":\"kmj-codebridge\","
         "\"ownerSid\":\"S-1-5-21-1-2-3-1001\","
         "\"enrollmentId\":\"" + std::string(32,'c') +
         "\",\"sequence\":61,\"revision\":\"" + rev +
         "\",\"serviceName\":\"KMJ-CodeBridge-SupervisorV2\","
         "\"originalJournalSha256\":\"" + hash +
         "\",\"stoppedServicePreimageSha256\":\"" + hash +
         "\",\"predecessorBackupSha256\":\"" + hash +
         "\",\"replacementPairSha256\":\"" + hash +
         "\",\"installerSha256\":\"" + hash +
         "\",\"grantId\":\"" + std::string(32,'d') +
         "\",\"issuedAt\":1000,\"expiresAt\":1300}";
}
std::string genesis() {
  return "{\"schema\":1,\"kind\":\"genesis\",\"device\":\"p520\","
         "\"project\":\"kmj-codebridge\","
         "\"ownerSid\":\"S-1-5-21-1-2-3-1001\","
         "\"enrollmentId\":\"" + std::string(32,'c') +
         "\",\"protectedRootSha256\":\"" + std::string(64,'b') +
         "\",\"createdAt\":900}\n";
}
std::string altered(std::string text, std::string_view old_value,
                    std::string_view new_value) {
  const auto i=text.find(old_value);
  require(i!=std::string::npos,"fixture fragment");
  text.replace(i,old_value.size(),new_value);
  return text;
}
}  // namespace
int main() {
  try {
    const std::string grant=grant_text(),ledger=genesis();
    NativeMaintenanceGrant parsed{};
    require(parse_canonical_native_maintenance_grant(bytes(grant),parsed),
            "canonical maintenance grant fixture");
    const auto row=plan_native_maintenance_signed_intent_review(
        ledger,bytes(grant),parsed);
    require(!row.empty(),"canonical review row built");
    require(row.starts_with("{\"schema\":1,\"kind\":\"intent\","),
            "intent domain");
    require(row.find("\"grantId\":\""+std::string(32,'d')+"\"") !=
            std::string::npos,"grant-id exact");
    require(row.find("\"sequence\":61,") != std::string::npos,
            "monotonic grant sequence");
    require(classify_native_maintenance_append_review(ledger,row)==
            NativeMaintenanceAppendReview::intent_review_only,
            "existing C++ next-row parser accepts exact review");
    require(plan_native_maintenance_signed_intent_review(
            ledger+row,bytes(grant),parsed).empty(),
            "pending ledger rejects duplicate grant");
    require(plan_native_maintenance_signed_intent_review(
            altered(ledger,"\"device\":\"p520\"","\"device\":\"other\""),
            bytes(grant),parsed).empty(),"device swap rejected");
    require(plan_native_maintenance_signed_intent_review(
            altered(ledger,"\"ownerSid\":\"S-1-5-21-1-2-3-1001\"",
                    "\"ownerSid\":\"S-1-5-21-1-2-3-1002\""),
            bytes(grant),parsed).empty(),"owner swap rejected");
    require(plan_native_maintenance_signed_intent_review(
            altered(ledger,"\"enrollmentId\":\""+std::string(32,'c')+"\"",
                    "\"enrollmentId\":\""+std::string(32,'e')+"\""),
            bytes(grant),parsed).empty(),"enrollment swap rejected");
    require(plan_native_maintenance_signed_intent_review(
            altered(ledger,"\"createdAt\":900","\"createdAt\":1100"),
            bytes(grant),parsed).empty(),"issued-before-ledger rejected");
    NativeMaintenanceGrant wrong=parsed;
    ++wrong.sequence;
    require(plan_native_maintenance_signed_intent_review(
            ledger,bytes(grant),wrong).empty(),"expected independent tuple");
    wrong=parsed;wrong.predecessor_backup_sha256[0]^=1;
    require(plan_native_maintenance_signed_intent_review(
            ledger,bytes(grant),wrong).empty(),"preimage swap rejected");
    const auto changedGrant=altered(grant,
            "\"sequence\":61","\"sequence\":62");
    require(plan_native_maintenance_signed_intent_review(
            ledger,bytes(changedGrant),parsed).empty(),
            "raw grant mutation rejected by independently expected tuple");
    // No private owner keys or signatures are present in source/CI.
    // Even a perfectly canonical row cannot become an approval with a
    // forged/zero signature or substituted public key.
    std::array<std::uint8_t,64> invalid_signature{};
    std::array<std::uint8_t,32> hostile_key{};
    require(verify_native_maintenance_signed_intent_binding(
            ledger,bytes(grant),invalid_signature,hostile_key,1100,
            parsed,row)==NativeMaintenanceSignedIntentBinding::rejected,
            "unverified Ed25519 cannot authorize even matching row");
    require(verify_native_maintenance_signed_intent_binding(
            ledger,bytes(grant),invalid_signature,hostile_key,1100,
            parsed,altered(row,"\"sequence\":61","\"sequence\":62"))==
            NativeMaintenanceSignedIntentBinding::rejected,
            "row changed after parsing is never accepted");
    require(verify_native_maintenance_signed_intent_binding(
            ledger,bytes(grant),invalid_signature,hostile_key,1500,
            parsed,row)==NativeMaintenanceSignedIntentBinding::rejected,
            "expired grant rejected");
    std::cout<<"NATIVE_MAINTENANCE_SIGNED_INTENT_BINDING_REVIEW=PASS\n";
    return 0;
  } catch (const std::exception& e) {
    std::cerr<<"NATIVE_MAINTENANCE_SIGNED_INTENT_BINDING_REVIEW=FAIL "
             <<e.what()<<'\n';
    return 1;
  }
}
