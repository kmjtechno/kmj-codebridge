#include "native_clean_reinstall.hpp"
#include <algorithm>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

using namespace kmj::supervisor;
using A = CleanReinstallAdmission;
using S = CleanReinstallStep;
using O = CleanReinstallOutcome;
struct Fixture final : NativeCleanReinstallBackend {
  A admission = A::exact_dormant_replacement;
  S remove = S::verified, install = S::verified, verify = S::verified;
  std::string fail_at, throw_at;
  int ledger_checks = 0, fail_ledger_at = 0;
  bool terminalFresh = true, terminalSigned = true;
  bool terminalStopped = true, terminalClosed = true, terminalIdle = true;
  bool terminalExpected = true;
  bool deferredOriginalSigned = true, deferredServiceStopped = true;
  bool deferredOwnerMatches = true, deferredFenceHeld = true;
  bool deferredNoMutation = true, deferredSameReason = true;
  std::vector<std::string> calls;
  bool seen(const std::string& name) const {
    return std::find(calls.begin(), calls.end(), name) != calls.end();
  }
  bool note(const std::string& name) {
    calls.push_back(name);
    if (throw_at == name) throw std::runtime_error("injected");
    return fail_at != name;
  }
  A admit_exact_dormant_replacement() override { note("admit"); return admission; }
  bool backup_and_verify_predecessor() override { return note("backup"); }
  bool consume_grant_and_record_intent() override { return note("intent"); }
  bool verify_original_ledger_unchanged() override {
    ++ledger_checks;
    return note("ledger") && ledger_checks != fail_ledger_at;
  }
  bool verify_unchanged_deferral_fenced(A expected) override {
    // Fixture-only simulated independent readback. Production backend must
    // perform actual signed host/SCM/owner checks under the held lock.
    return note("deferral") &&
           (expected == A::busy_unchanged || expected == A::blocked_unchanged) &&
           deferredOriginalSigned && deferredServiceStopped &&
           deferredOwnerMatches && deferredFenceHeld &&
           deferredNoMutation && deferredSameReason;
  }
  S remove_fixed_dormant_installation() override { note("remove"); return remove; }
  S reinstall_exact_dormant_pair() override { note("install"); return install; }
  S verify_reinstalled_dormant_pair() override { note("verify"); return verify; }
  bool restore_and_verify_dormant_predecessor() override { return note("restore"); }
  bool finalize_reinstalled() override { return note("finalize"); }
  bool finalize_restored() override { return note("restored"); }
  bool verify_terminal_dormant_closed_state(
      NativeDormantTerminal expected) override {
    // The fixture rejects a wrong terminal even when the journal is intact.
    const bool matches = expected == (seen("restore") ?
        NativeDormantTerminal::restored : NativeDormantTerminal::reinstalled);
    return note("terminal") && matches && terminalExpected &&
           terminalFresh && terminalSigned && terminalStopped &&
           terminalClosed && terminalIdle;
  }
  bool release_completed_fence() override { return note("release"); }
  void retain_recovery_fence() noexcept override { calls.push_back("retain"); }
};
void require(bool condition, const char* name) {
  if (!condition) throw std::runtime_error(name);
}
int main() {
  try {
    {
      Fixture f;
      require(run_native_clean_reinstall(f) == O::dormant_reinstalled, "success");
      require(f.calls == std::vector<std::string>{"admit","backup","ledger","intent","ledger","remove","ledger","install","ledger","verify","ledger","finalize","ledger","terminal","release"}, "success order");
    }
    for (const auto admission : {A::busy_unchanged, A::blocked_unchanged}) {
      Fixture f; f.admission = admission;
      require(run_native_clean_reinstall(f) == (admission == A::busy_unchanged ? O::deferred : O::blocked), "no mutation");
      require(f.calls == std::vector<std::string>{"admit","ledger","deferral","ledger","release"}, "no mutation fresh-deferral order");
      // The ledger is independently rechecked even when there is no
      // teardown or replacement. Drift must retain the recovery fence.
      // A fresh signed dormant service, owner, exact deferral reason and the
      // still-held transaction fence are required even for no-mutation paths.
      for (int fault = 0; fault < 6; ++fault) {
        Fixture inconsistent; inconsistent.admission = admission;
        switch (fault) {
          case 0: inconsistent.deferredOriginalSigned = false; break;
          case 1: inconsistent.deferredServiceStopped = false; break;
          case 2: inconsistent.deferredOwnerMatches = false; break;
          case 3: inconsistent.deferredFenceHeld = false; break;
          case 4: inconsistent.deferredNoMutation = false; break;
          default: inconsistent.deferredSameReason = false; break;
        }
        require(run_native_clean_reinstall(inconsistent) == O::recovery_required &&
                inconsistent.calls == std::vector<std::string>{
                  "admit","ledger","deferral","retain"} &&
                !inconsistent.seen("remove") && !inconsistent.seen("release"),
                "deferred/blocked signed state drift retains fence");
      }
      Fixture deferralFailure; deferralFailure.admission = admission;
      deferralFailure.fail_at = "deferral";
      require(run_native_clean_reinstall(deferralFailure) == O::recovery_required &&
              deferralFailure.calls == std::vector<std::string>{
                "admit","ledger","deferral","retain"},
              "deferred/blocked explicit failed readback retains fence");
      Fixture deferralException; deferralException.admission = admission;
      deferralException.throw_at = "deferral";
      require(run_native_clean_reinstall(deferralException) == O::recovery_required &&
              deferralException.calls == std::vector<std::string>{
                "admit","ledger","deferral","retain"},
              "deferred/blocked readback exception retains fence");
      Fixture ledgerChangedLater; ledgerChangedLater.admission = admission;
      ledgerChangedLater.fail_ledger_at = 2;
      require(run_native_clean_reinstall(ledgerChangedLater) == O::recovery_required &&
              ledgerChangedLater.calls == std::vector<std::string>{
                "admit","ledger","deferral","ledger","retain"} &&
              !ledgerChangedLater.seen("release"),
              "deferred/blocked post-readback journal drift retains fence");
      Fixture ledgerExceptionLater; ledgerExceptionLater.admission = admission;
      ledgerExceptionLater.fail_at = "ledger"; ledgerExceptionLater.fail_ledger_at = 2;
      // Per-step fail_at is immediate on the first ledger call; the separate
      // second-readback drift case above covers the late-failure path.
      require(run_native_clean_reinstall(ledgerExceptionLater) == O::recovery_required &&
              !ledgerExceptionLater.seen("release") &&
              ledgerExceptionLater.seen("retain"),
              "deferred/blocked failed ledger callback retains fence");
      Fixture drift; drift.admission = admission; drift.fail_ledger_at = 1;
      require(run_native_clean_reinstall(drift) == O::recovery_required &&
              drift.calls == std::vector<std::string>{"admit","ledger","retain"} &&
              !drift.seen("backup") && !drift.seen("remove"),
              "deferred/blocked ledger drift retains fence");
      Fixture broken; broken.admission = admission; broken.throw_at = "ledger";
      require(run_native_clean_reinstall(broken) == O::recovery_required &&
              broken.calls == std::vector<std::string>{"admit","ledger","retain"},
              "deferred/blocked ledger read exception retains fence");
    }
    {
      Fixture f; f.admission = A::uncertain;
      require(run_native_clean_reinstall(f) == O::recovery_required && f.calls == std::vector<std::string>{"admit","retain"}, "ambiguous admission");
    }
    for (const auto* step : {"backup","intent"}) {
      Fixture f; f.fail_at = step;
      require(run_native_clean_reinstall(f) == O::recovery_required && !f.seen("remove") && f.seen("retain"), "pre-mutation failure");
    }
    for (int at = 1; at <= 5; ++at) {
      Fixture f; f.fail_ledger_at = at;
      require(run_native_clean_reinstall(f) == O::recovery_required && !f.seen("restore") && !f.seen("finalize") && !f.seen("release") && f.seen("retain"), "ledger drift fenced");
      if (at <= 2) require(!f.seen("remove"), "ledger precondition before removal");
    }
    {
      Fixture f; f.fail_ledger_at = 6;
      require(run_native_clean_reinstall(f) == O::recovery_required &&
              f.seen("finalize") && f.seen("retain") &&
              !f.seen("release") && !f.seen("restore"),
              "post-finalize ledger drift retains fence");
    }
    for (int at = 0; at < 3; ++at) {
      Fixture f;
      if (at == 0) f.remove = S::failed_reconcilable;
      if (at == 1) f.install = S::failed_reconcilable;
      if (at == 2) f.verify = S::failed_reconcilable;
      require(run_native_clean_reinstall(f) == O::dormant_predecessor_restored && f.seen("restore") && f.seen("restored") && f.seen("release") && !f.seen("finalize"), "known failure rollback");
      if (at == 0) require(!f.seen("install"), "no install after failed removal");
      require(f.calls.size() >= 4 && f.calls[f.calls.size() - 4] == "restored" &&
              f.calls[f.calls.size() - 3] == "ledger" &&
              f.calls[f.calls.size() - 2] == "terminal" &&
              f.calls.back() == "release", "rollback final receipt and dormant state rechecked");
    }
    for (int at = 0; at < 3; ++at) {
      Fixture f;
      if (at == 0) f.remove = S::failed_reconcilable;
      if (at == 1) f.install = S::failed_reconcilable;
      if (at == 2) f.verify = S::failed_reconcilable;
      f.fail_ledger_at = 5 + at;
      require(run_native_clean_reinstall(f) == O::recovery_required &&
              f.seen("restore") && f.seen("restored") && f.seen("retain") &&
              !f.seen("release") && !f.seen("finalize"),
              "post-rollback-receipt ledger drift retains fence");
    }
    for (int at = 0; at < 3; ++at) {
      Fixture f;
      if (at == 0) f.remove = S::uncertain;
      if (at == 1) f.install = S::uncertain;
      if (at == 2) f.verify = S::uncertain;
      require(run_native_clean_reinstall(f) == O::recovery_required && f.seen("retain") && !f.seen("restore") && !f.seen("release"), "uncertain mutation never blindly reversed");
      if (at == 0) require(!f.seen("install"), "no install while deletion uncertain");
    }
    for (const auto* step : {"restore","restored"}) {
      Fixture f; f.install = S::failed_reconcilable; f.fail_at = step;
      require(run_native_clean_reinstall(f) == O::recovery_required && f.seen("retain") && !f.seen("release"), "rollback failure fenced");
    }
    // After terminal receipt, an unsigned, stale, started, reopened, busy
    // or mismatched service must NOT clear the recovery fence. Exercise
    // both replacement and predecessor restoration with each fault.
    for (int rollback = 0; rollback < 2; ++rollback) {
      for (int fault = 0; fault < 6; ++fault) {
        Fixture f;
        if (rollback) f.install = S::failed_reconcilable;
        switch (fault) {
          case 0: f.terminalFresh = false; break;
          case 1: f.terminalSigned = false; break;
          case 2: f.terminalStopped = false; break;
          case 3: f.terminalClosed = false; break;
          case 4: f.terminalIdle = false; break;
          default: f.terminalExpected = false; break;
        }
        require(run_native_clean_reinstall(f) == O::recovery_required &&
                f.seen("terminal") && f.seen("retain") &&
                !f.seen("release"), "bad terminal state retains fence");
      }
      Fixture f;
      if (rollback) f.install = S::failed_reconcilable;
      f.throw_at = "terminal";
      require(run_native_clean_reinstall(f) == O::recovery_required &&
              f.seen("terminal") && f.seen("retain") &&
              !f.seen("release"), "terminal readback exception retains fence");
    }
    for (const auto* step : {"finalize","terminal","release"}) {
      Fixture f; f.fail_at = step;
      require(run_native_clean_reinstall(f) == O::recovery_required && f.seen("retain") && !f.seen("restore"), "ambiguous terminal fenced");
    }
    for (const auto* step : {"admit","backup","intent","remove","install","verify","finalize","terminal","release"}) {
      Fixture f; f.throw_at = step;
      require(run_native_clean_reinstall(f) == O::recovery_required && f.seen("retain") && !f.seen("restore"), "exception fail closed");
    }
    std::cout << "NATIVE_CLEAN_REINSTALL_TRANSACTION_TEST=PASS\n";
    return 0;
  } catch (const std::exception& e) {
    std::cerr << "NATIVE_CLEAN_REINSTALL_TRANSACTION_TEST=FAIL " << e.what() << '\n';
    return 1;
  }
}
