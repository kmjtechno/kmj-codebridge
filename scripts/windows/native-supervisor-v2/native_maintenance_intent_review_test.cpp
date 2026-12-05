#include "native_maintenance_intent_review.hpp"
#include <iostream>
#include <stdexcept>
#include <string>

using kmj::supervisor::NativeMaintenanceIntentReview;
using kmj::supervisor::inspect_native_maintenance_intent_review;

namespace {
void require_at(bool cond, int line) {
  if (!cond) throw std::runtime_error("NATIVE_MAINTENANCE_INTENT_REVIEW_FAIL line=" + std::to_string(line));
}
#define require(cond) require_at((cond), __LINE__)
const std::string a64(64, 'a'), b64(64, 'b'), c64(64, 'c'),
    d64(64, 'd'), e64(64, 'e'), f64(64, 'f');
const std::string id1(32, '1'), id2(32, '2');
std::string genesis() {
  return "{\"schema\":1,\"kind\":\"genesis\",\"device\":\"p520\",\"project\":\"kmj-codebridge\",\"ownerSid\":\"S-1-5-21-1-2-3-1001\",\"enrollmentId\":\"" +
      id1 + "\",\"protectedRootSha256\":\"" + a64 +
      "\",\"createdAt\":900}\n";
}
std::string intent(std::string id = id2, int sequence = 61, int issued = 1000,
                   int expires = 1300) {
  return "{\"schema\":1,\"kind\":\"intent\",\"grantId\":\"" + id +
      "\",\"grantSha256\":\"" + a64 +
      "\",\"sequence\":" + std::to_string(sequence) +
      ",\"revision\":\"" + std::string(40,'f') +
      "\",\"originalJournalSha256\":\"" + b64 +
      "\",\"stoppedServicePreimageSha256\":\"" + c64 +
      "\",\"predecessorBackupSha256\":\"" + d64 +
      "\",\"replacementPairSha256\":\"" + e64 +
      "\",\"installerSha256\":\"" + f64 +
      "\",\"issuedAt\":" + std::to_string(issued) +
      ",\"expiresAt\":" + std::to_string(expires) + "}\n";
}
std::string terminal(std::string id = id2, int when = 1400,
                     std::string outcome = "restored") {
  return "{\"schema\":1,\"kind\":\"terminal\",\"grantId\":\"" +
      id + "\",\"outcome\":\"" + outcome +
      "\",\"receiptSha256\":\"" + f64 +
      "\",\"completedAt\":" + std::to_string(when) + "}\n";
}
std::string replace_one(std::string text, const std::string& old_text,
                        const std::string& replacement) {
  const auto at = text.find(old_text);
  require(at != std::string::npos);
  text.replace(at, old_text.size(), replacement);
  return text;
}
void reject(const std::string& bytes) {
  NativeMaintenanceIntentReview observation{};
  observation.device = "WRONG_STALE_OUTPUT";
  require(!inspect_native_maintenance_intent_review(bytes, observation));
  require(observation.device.empty());
  require(observation.rows == 0 && !observation.pending);
  require(!observation.activation_authorized &&
          !observation.mutation_authorized &&
          !observation.grant_consumed &&
          !observation.protected_ledger_verified);
}
void approve_review_only(const std::string& bytes, bool pending, int rows,
                         int sequence, int last_completed) {
  NativeMaintenanceIntentReview observation{};
  require(inspect_native_maintenance_intent_review(bytes, observation));
  require(observation.device == "p520" && observation.project == "kmj-codebridge");
  require(observation.owner_sid == "S-1-5-21-1-2-3-1001");
  require(observation.rows == static_cast<std::size_t>(rows));
  require(observation.pending == pending);
  require(observation.last_sequence == static_cast<std::uint64_t>(sequence));
  require(observation.last_completed_at == static_cast<std::uint64_t>(last_completed));
  require(observation.pending_grant_id.empty() == !pending);
  require(!observation.activation_authorized &&
          !observation.mutation_authorized &&
          !observation.grant_consumed &&
          !observation.protected_ledger_verified);
}
} // namespace

int main() {
  try {
    const auto g = genesis();
    const auto i = intent();
    const auto t = terminal();
    approve_review_only(g, false, 1, 0, 0);
    approve_review_only(g+i, true, 2, 61, 0);
    approve_review_only(g+i+t, false, 3, 61, 1400);
    approve_review_only(g+i+t+intent(id1,62,1401,1701),true,4,62,1400);
    reject("");
    reject(g.substr(0,g.size()-1));
    reject(g+"\n");
    reject(g+g);
    reject(replace_one(g,"\"schema\":1","\"schema\":1,\"schema\":1"));
    reject(replace_one(g,"\"kind\":\"genesis\"","\"kind\":\"genesis\",\"extra\":1"));
    reject(replace_one(g,"\"device\":\"p520\"","\"device\":520"));
    reject(replace_one(g,"\"project\":\"kmj-codebridge\"","\"project\":123"));
    reject(replace_one(g,"\"ownerSid\":\"S-1-5-21-1-2-3-1001\"","\"ownerSid\":\"S-1-5-21-1-2-3-4294967296\""));
    reject(replace_one(g,"\"ownerSid\":\"S-1-5-21-1-2-3-1001\"","\"ownerSid\":\"S-1-5-21-01-2-3-1001\""));
    reject(replace_one(g,"\"createdAt\":900","\"createdAt\":0900"));
    reject(replace_one(g,"\"createdAt\":900","\"createdAt\":-1"));
    reject(replace_one(g,"\"createdAt\":900","\"createdAt\":253402300800"));
    reject(replace_one(g,"\"schema\":1","\"schema\":1 "));
    reject(replace_one(g,"\"schema\":1","\"schema\":2"));
    reject(replace_one(g,"\"device\":\"p520\"","\"device\":\"p\\u003520\""));
    reject(replace_one(g,"\"enrollmentId\":\""+id1+"\"", "\"enrollmentId\":\""+std::string(32,'0')+"\""));
    reject(replace_one(g,"\"protectedRootSha256\":\""+a64+"\"", "\"protectedRootSha256\":\""+std::string(64,'0')+"\""));
    reject(g+intent(id2,0));
    reject(g+intent(id2,61,1000,1601));
    reject(g+intent(id2,61,1000,1000));
    reject(g+intent(id2,61,800,1100));
    reject(g+intent(id2,61,1000,1300)+intent(id1,62));
    reject(g+i+t+i); // same grant ID replay
    reject(g+i+t+intent(id1,61,1401,1701)); // distinct grant, equal sequence
    reject(g+i+t+intent(id1,60,1401,1701)); // downgrade
    reject(g+i+t+intent(id1,62,1300,1600)); // new issuance predates terminal
    reject(g+i+terminal(id1)); // unpaired terminal
    reject(g+terminal()); // no pending
    reject(g+i+terminal(id2,999)); // completion predates issuance
    reject(g+i+terminal(id2,1400,"activated")); // unsafe terminal label
    reject(g+i+terminal(id2,1400)+terminal()); // double finalize
    reject(g+i+replace_one(t,"\"completedAt\":1400","\"completedAt\":9999999999999999"));
    reject(g+i+replace_one(t,"\"receiptSha256\":\""+f64+"\"", "\"receiptSha256\":\""+std::string(64,'0')+"\""));
    reject(g+i+replace_one(t,"\"kind\":\"terminal\"", "\"kind\":\"terminal\",\"extra\":true"));
    reject(g+i+std::string(t.size()-1,'x')); // partial corrupt tail
    reject(std::string(1024*1024+1,'x'));

    // Review-only next-row checks: never imply signed grant consumption,
    // held NTFS custody or authority to mutate the actual SCM installation.
    using Append = kmj::supervisor::NativeMaintenanceAppendReview;
    const auto classify = kmj::supervisor::classify_native_maintenance_append_review;
    require(classify(g,i) == Append::intent_review_only);
    require(classify(g+i,t) == Append::terminal_review_only);
    require(classify(g,i+t) == Append::rejected); // two rows in one append
    require(classify(g+i,i) == Append::rejected); // overlapping intent
    require(classify(g+i+t,t) == Append::rejected); // duplicate terminal
    require(classify(g+i+t,i) == Append::rejected); // grant replay
    require(classify(g+i+t,intent(id1,61,1401,1701)) == Append::rejected);
    require(classify(g+i+t,intent(id1,62,1300,1600)) == Append::rejected);
    require(classify(g+i,terminal(id1)) == Append::rejected);
    require(classify(g+i,terminal(id2,999)) == Append::rejected);
    require(classify(g,i.substr(0,i.size()-1)) == Append::rejected);
    require(classify(g,i+"\\n") == Append::rejected);
    require(classify(g,replace_one(i,"\"schema\":1", "\"schema\":2")) ==
            Append::rejected);
    require(classify("",i) == Append::rejected);
    require(classify(g,"") == Append::rejected);
    // The 1023-row boundary admits no new grant: doing so would leave no
    // capacity for the terminal receipt even though the intent itself fits.
    const auto sequence_id = [](int sequence) {
      std::string id(32,'0');
      for (int cursor=31;sequence>0 && cursor>=0;--cursor) {
        const int digit=sequence%16;
        id[cursor]=static_cast<char>(digit<10?'0'+digit:'a'+digit-10);
        sequence/=16;
      }
      return id;
    };
    std::string almost_full=g;
    for (int seq=1;seq<=511;++seq) {
      const auto id=sequence_id(seq);
      const auto issued=1000+seq*2;
      almost_full+=intent(id,seq,issued,issued+300);
      almost_full+=terminal(id,issued+1);
    }
    approve_review_only(almost_full,false,1023,511,2023);
    require(classify(almost_full,intent(sequence_id(512),512,2024,2324)) ==
            Append::rejected);
    // Unlike a fresh intent, the sole terminal is allowed at the final
    // 1024th record if it matches the already-consumed pending intent.
    std::string almost_terminal=g;
    for (int seq=1;seq<=510;++seq) {
      const auto id=sequence_id(seq);
      const auto issued=1000+seq*2;
      almost_terminal+=intent(id,seq,issued,issued+300);
      almost_terminal+=terminal(id,issued+1);
    }
    almost_terminal+=intent(sequence_id(511),511,2022,2322);
    approve_review_only(almost_terminal,true,1022,511,2021);
    require(classify(almost_terminal,terminal(sequence_id(511),2023)) ==
            Append::terminal_review_only);
    std::cout << "NATIVE_MAINTENANCE_INTENT_READ_ONLY_NEGATIVES=PASS\n";
    return 0;
  } catch (const std::exception& error) {
    std::cerr << "NATIVE_MAINTENANCE_INTENT_READ_ONLY_NEGATIVES=FAIL: "
              << error.what() << "\n";
    return 1;
  }
}
