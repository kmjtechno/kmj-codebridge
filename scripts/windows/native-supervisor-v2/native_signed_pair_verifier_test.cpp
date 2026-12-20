#include "native_signed_pair_verifier.hpp"
#include <array>
#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>

using namespace kmj::supervisor;
namespace {
unsigned check_count=0;
void require(bool yes) { if (!yes) throw std::runtime_error("SIGNED_PAIR_PARSE_TEST_FAILED_CHECK_"+std::to_string(check_count)); ++check_count; }
std::span<const std::uint8_t> bytes(const std::string& text) {
  return {reinterpret_cast<const std::uint8_t*>(text.data()),text.size()};
}
}  // namespace

int main() {
  try {
    const std::string sha(64,'a');
    const std::string rev(40,'b');
    const std::string manifest =
        "{\"schema\":1,\"keyId\":\"kmj-release-2026\","
        "\"platform\":\"win32-x64\",\"sequence\":61,\"revision\":\"" +
        rev + "\",\"components\":{\"runtimeArchive\":{\"sha256\":\"" +
        sha + "\",\"bytes\":1024},\"supervisorExe\":{\"sha256\":\"" +
        sha + "\",\"bytes\":93000},\"ownerControlExe\":{\"sha256\":\"" +
        sha + "\",\"bytes\":18000}}}";
    ParsedNativePairManifest parsed{};
    require(parse_canonical_native_pair(bytes(manifest),parsed));
    require(parsed.sequence==61 && parsed.revision==rev);
    require(parsed.supervisor_exe.bytes==93000 && parsed.runtime_archive.bytes==1024);
    require(!parse_canonical_native_pair(bytes(" "+manifest),parsed));
    // A false parse MUST clear a stale previously successful manifest.
    require(parsed.sequence==0 && parsed.revision.empty() &&
            parsed.supervisor_exe.bytes==0);
    require(parse_canonical_native_pair(bytes(manifest),parsed));
    require(parsed.sequence==61);
    require(!parse_canonical_native_pair(bytes(manifest+" "),parsed));
    require(parsed.sequence==0 && parsed.revision.empty());
    require(!parse_canonical_native_pair(bytes(manifest+"\n"),parsed));
    std::string modified=manifest;
    modified.replace(modified.find("\"sequence\":61"),13,"\"sequence\":061");
    require(!parse_canonical_native_pair(bytes(modified),parsed));
    modified=manifest;
    modified.replace(modified.find("\"schema\":1"),10,"\"schema\":2");
    require(!parse_canonical_native_pair(bytes(modified),parsed));
    modified=manifest;
    modified.replace(modified.find("\"kmj-release-2026\""),18,
                     "\"kmj-release-2027\"");
    require(!parse_canonical_native_pair(bytes(modified),parsed));
    modified=manifest;
    modified.replace(modified.find("\"bytes\":93000"),13,"\"bytes\":999999999");
    require(!parse_canonical_native_pair(bytes(modified),parsed));
    // No public key supplied by an RPC caller can forge a trust anchor.
    const std::array<std::uint8_t,32> hostile_key{};
    const std::array<std::uint8_t,64> invalid_signature{};
    require(parse_canonical_native_pair(bytes(manifest),parsed));
    require(parsed.sequence==61);
    require(!NativeSignedPairVerifier::verify(bytes(manifest),invalid_signature,
                                              hostile_key,parsed));
    // A failed signature MUST NOT expose old successfully parsed fields.
    require(parsed.sequence==0 && parsed.revision.empty() &&
            parsed.runtime_archive.bytes==0);
    require(!parse_canonical_native_pair(
        bytes(std::string(16385,'A')),parsed));
    const std::string grant=
        "{\"schema\":1,\"keyId\":\"kmj-release-2026\","
        "\"purpose\":\"native-owner-enrollment-v1\",\"device\":\"p520\","
        "\"project\":\"codebridge\",\"ownerSid\":\"S-1-5-21-1-2-3-1001\","
        "\"enrollmentId\":\""+std::string(32,'a')+"\",\"sequence\":61,"
        "\"revision\":\""+rev+"\",\"issuedAt\":1000,\"expiresAt\":2000}";
    NativeOwnerEnrollmentGrant owner{};
    require(parse_canonical_native_owner_enrollment(bytes(grant),owner));
    require(native_owner_enrollment_matches(owner,"p520","codebridge",61,rev,1000));
    require(!native_owner_enrollment_matches(owner,"p720","codebridge",61,rev,1000));
    require(!native_owner_enrollment_matches(owner,"p520","other",61,rev,1000));
    require(!native_owner_enrollment_matches(owner,"p520","codebridge",62,rev,1000));
    require(!native_owner_enrollment_matches(owner,"p520","codebridge",61,std::string(40,'a'),1000));
    require(!native_owner_enrollment_matches(owner,"p520","codebridge",61,rev,999));
    require(!native_owner_enrollment_matches(owner,"p520","codebridge",61,rev,2000));
    require(!parse_canonical_native_owner_enrollment(bytes(grant+"\n"),owner));
    require(owner.owner_sid.empty() && owner.sequence==0);
    auto bad_grant=grant;
    bad_grant.replace(bad_grant.find("S-1-5-21-1-2-3-1001"),18,"S-1-5-32-544");
    require(!parse_canonical_native_owner_enrollment(bytes(bad_grant),owner));
    bad_grant=grant;
    bad_grant.replace(bad_grant.find("2000}"),5,"90000}");
    require(!parse_canonical_native_owner_enrollment(bytes(bad_grant),owner));
    require(!parse_canonical_native_owner_enrollment(bytes(manifest),owner));
    require(parse_canonical_native_owner_enrollment(bytes(grant),owner));
    require(!verify_native_owner_enrollment(bytes(grant),invalid_signature,hostile_key,owner));
    require(owner.owner_sid.empty() && owner.sequence==0);
    // Separate short-lived first-activation grant cannot be substituted with
    // the historical enrollment, a native-pair manifest or a stale MSI.
    const std::string activation =
        "{\"schema\":1,\"keyId\":\"kmj-release-2026\","
        "\"purpose\":\"native-scm-activation-installer-v1\","
        "\"device\":\"p520\",\"project\":\"codebridge\","
        "\"ownerSid\":\"S-1-5-21-1-2-3-1001\",\"sequence\":61,"
        "\"revision\":\""+rev+"\",\"journalSha256\":\""+sha+"\","
        "\"nativePairManifestSha256\":\""+sha+"\",\"msiSha256\":\""+sha+"\","
        "\"msiBytes\":2048,\"issuedAt\":1000,\"expiresAt\":1300}";
    NativeFirstActivationGrant activation_output{};
    require(parse_canonical_native_first_activation_grant(
        bytes(activation),activation_output));
    require(activation_output.sequence==61 &&
            activation_output.revision==rev &&
            activation_output.msi_bytes==2048);
    const auto invalid_activation=[&](std::string altered) {
      require(!parse_canonical_native_first_activation_grant(
          bytes(altered),activation_output));
      require(activation_output.sequence==0 &&
              activation_output.revision.empty() &&
              activation_output.owner_sid.empty());
    };
    invalid_activation(activation+"\n");
    invalid_activation(" "+activation);
    invalid_activation(activation+" ");
    modified=activation;
    modified.replace(modified.find("native-scm-activation-installer-v1"),
                     34,"native-owner-enrollment-v1");
    invalid_activation(modified);
    modified=activation;
    modified.replace(modified.find("\"msiBytes\":2048"),15,
                     "\"msiBytes\":1");
    invalid_activation(modified);
    modified=activation;
    modified.replace(modified.find("\"expiresAt\":1300"),16,
                     "\"expiresAt\":5000");
    invalid_activation(modified);
    modified=activation;
    modified.replace(modified.find("\"ownerSid\":\"S-1-5-21-1-2-3-1001\""),
                     35,"\"ownerSid\":\"S-1-5-18\"");
    invalid_activation(modified);
    modified=activation;
    modified.replace(modified.find("\"sequence\":61"),13,"\"sequence\":061");
    invalid_activation(modified);
    modified=activation;
    modified.replace(modified.find("\"sequence\":61"),13,
                     "\"sequence\":0");
    invalid_activation(modified);
    modified=activation;
    modified.replace(modified.find("\"issuedAt\":1000"),15,
                     "\"issuedAt\":0");
    invalid_activation(modified);
    // Each Windows 10/11 PC has an independently scoped activation intent.
    // Parsing the canonical data never signs or activates a foreign device.
    modified=activation;
    modified.replace(modified.find("\"device\":\"p520\""),15,
                     "\"device\":\"windows11-owner-b\"");
    require(parse_canonical_native_first_activation_grant(
        bytes(modified),activation_output));
    require(activation_output.device=="windows11-owner-b" &&
            activation_output.project=="codebridge");
    // A zero digest never identifies the protected READY journal, pair or
    // fixed MSI, even if the bytes remain canonical JSON.
    for(const auto* field:{"journalSha256","nativePairManifestSha256",
                           "msiSha256"}) {
      modified=activation;
      const std::string pattern=std::string("\"")+field+"\":\""+sha+"\"";
      const auto offset=modified.find(pattern);
      require(offset!=std::string::npos);
      const std::string zero=std::string("\"")+field+"\":\""+
                             std::string(64,'0')+"\"";
      modified.replace(offset,pattern.size(),zero);
      invalid_activation(modified);
    }
    // Pinned Elite key plus real detached signature are mandatory. No fake
    // signer, expired signed intent or previous owner enrollment is accepted.
    require(!verify_native_first_activation_grant(bytes(activation),
        invalid_signature,hostile_key,1100,activation_output));
    require(activation_output.sequence==0 &&
            activation_output.owner_sid.empty());
    // Maintenance is a distinct single-use, 10-minute maximum domain,
    // never an alias for owner enrollment or an activation MSI grant.
    const std::string maintenance=
        "{\"schema\":1,\"keyId\":\"kmj-release-2026\","
        "\"purpose\":\"native-clean-reinstall-maintenance-v1\","
        "\"device\":\"p520\",\"project\":\"kmj-codebridge\","
        "\"ownerSid\":\"S-1-5-21-1-2-3-1001\","
        "\"enrollmentId\":\""+std::string(32,'c')+"\",\"sequence\":61,"
        "\"revision\":\""+rev+"\","
        "\"serviceName\":\"KMJ-CodeBridge-SupervisorV2\","
        "\"originalJournalSha256\":\""+sha+"\","
        "\"stoppedServicePreimageSha256\":\""+sha+"\","
        "\"predecessorBackupSha256\":\""+sha+"\","
        "\"replacementPairSha256\":\""+sha+"\","
        "\"installerSha256\":\""+sha+"\","
        "\"grantId\":\""+std::string(32,'d')+"\","
        "\"issuedAt\":1000,\"expiresAt\":1300}";
    NativeMaintenanceGrant maintenance_output{};
    require(parse_canonical_native_maintenance_grant(
        bytes(maintenance),maintenance_output));
    require(maintenance_output.device=="p520" &&
            maintenance_output.project=="kmj-codebridge" &&
            maintenance_output.sequence==61 &&
            maintenance_output.revision==rev);
    const NativeMaintenanceGrant admitted=maintenance_output;
    require(native_maintenance_grant_matches_expected(admitted,admitted));
    const auto mismatched=[&](auto change) {
      NativeMaintenanceGrant wrong=admitted;
      change(wrong);
      require(!native_maintenance_grant_matches_expected(admitted,wrong));
    };
    mismatched([](auto& v){v.device="other-p520";});
    mismatched([](auto& v){v.project="other-project";});
    mismatched([](auto& v){v.owner_sid="S-1-5-21-1-2-3-1002";});
    mismatched([](auto& v){v.enrollment_id[0]='f';});
    mismatched([](auto& v){v.sequence+=1;});
    mismatched([](auto& v){v.revision[0]='0';});
    mismatched([](auto& v){v.original_journal_sha256[0]^=1;});
    mismatched([](auto& v){v.stopped_service_preimage_sha256[0]^=1;});
    mismatched([](auto& v){v.predecessor_backup_sha256[0]^=1;});
    mismatched([](auto& v){v.replacement_pair_sha256[0]^=1;});
    mismatched([](auto& v){v.installer_sha256[0]^=1;});
    mismatched([](auto& v){v.grant_id[0]='e';});
    mismatched([](auto& v){v.issued_at+=1;});
    mismatched([](auto& v){v.expires_at-=1;});
    require(!parse_canonical_native_maintenance_grant(bytes(grant),
                                                      maintenance_output));
    require(!parse_canonical_native_maintenance_grant(bytes(activation),
                                                      maintenance_output));
    const auto invalid_maintenance=[&](const std::string& candidate) {
      require(!parse_canonical_native_maintenance_grant(
          bytes(candidate),maintenance_output));
      require(maintenance_output.sequence==0 &&
              maintenance_output.owner_sid.empty() &&
              maintenance_output.grant_id.empty());
    };
    const auto replace_fragment=[](std::string text,
                                   std::string_view search,
                                   std::string_view replacement) {
      const auto position=text.find(search);
      if(position==std::string::npos)
        throw std::runtime_error("MAINTENANCE_TEST_BAD_FIXTURE");
      text.replace(position,search.size(),replacement);
      return text;
    };
    invalid_maintenance(maintenance+"\n");
    invalid_maintenance(" "+maintenance);
    invalid_maintenance(replace_fragment(maintenance,
        "\"schema\":1", "\"schema\":1,\"schema\":1"));
    invalid_maintenance(replace_fragment(maintenance,
        "native-clean-reinstall-maintenance-v1", "native-owner-enrollment-v1"));
    invalid_maintenance(replace_fragment(maintenance,
        "KMJ-CodeBridge-SupervisorV2", "KMJ-CodeBridge-Supervisor-P520"));
    invalid_maintenance(replace_fragment(maintenance,
        "\"sequence\":61", "\"sequence\":061"));
    invalid_maintenance(replace_fragment(maintenance,
        "\"expiresAt\":1300", "\"expiresAt\":1801"));
    invalid_maintenance(replace_fragment(maintenance,
        "\"originalJournalSha256\":\""+sha+"\"",
        "\"originalJournalSha256\":\""+std::string(64,'0')+"\""));
    invalid_maintenance(replace_fragment(maintenance,
        "\"grantId\":\""+std::string(32,'d')+"\"",
        "\"grantId\":\""+std::string(32,'0')+"\""));
    invalid_maintenance(replace_fragment(maintenance,
        "\"ownerSid\":\"S-1-5-21-1-2-3-1001\"",
        "\"ownerSid\":\"S-1-5-18\""));
    require(!verify_native_maintenance_grant(
        bytes(maintenance),invalid_signature,hostile_key,1100,
        admitted,maintenance_output));
    require(maintenance_output.sequence==0 &&
            maintenance_output.grant_id.empty());
    require(!verify_native_maintenance_grant(
        bytes(maintenance),invalid_signature,hostile_key,999,
        admitted,maintenance_output));
    require(!verify_native_maintenance_grant(
        bytes(maintenance),invalid_signature,hostile_key,1300,
        admitted,maintenance_output));
    std::cout << "NATIVE_CANONICAL_SIGNED_PAIR_NEGATIVE=PASS\n";
    return 0;
  } catch (const std::exception& e) {
    std::cerr << "NATIVE_CANONICAL_SIGNED_PAIR_NEGATIVE=FAIL "
              << e.what() << "\n";
    return 1;
  }
}
