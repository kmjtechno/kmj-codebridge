#include "native_signed_pair_verifier.hpp"
#include <array>
#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <string>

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
    // Pinned Elite key plus real detached signature are mandatory. No fake
    // signer, expired signed intent or previous owner enrollment is accepted.
    require(!verify_native_first_activation_grant(bytes(activation),
        invalid_signature,hostile_key,1100,activation_output));
    require(activation_output.sequence==0 &&
            activation_output.owner_sid.empty());
    std::cout << "NATIVE_CANONICAL_SIGNED_PAIR_NEGATIVE=PASS\n";
    return 0;
  } catch (const std::exception& e) {
    std::cerr << "NATIVE_CANONICAL_SIGNED_PAIR_NEGATIVE=FAIL "
              << e.what() << "\n";
    return 1;
  }
}
