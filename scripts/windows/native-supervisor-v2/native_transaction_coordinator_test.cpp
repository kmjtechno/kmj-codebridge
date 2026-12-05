#include "native_transaction_coordinator.hpp"
#include <stdexcept>
#include <string>
using namespace kmj::supervisor;
namespace {
void require(bool value) { if (!value) throw std::runtime_error("transaction test"); }
struct Fixture final : NativeTransactionBackend {
  std::string calls;
  NativePreflight preflight=NativePreflight::admitted_candidate;
  NativeDrain drain=NativeDrain::drained;
  NativeReservation reservation=NativeReservation::durable_pending;
  NativeActivation activation=NativeActivation::verified_candidate;
  bool rollback=true, terminal=true, release=true, reopen=true;
  bool terminalFresh=true, terminalSigned=true, terminalClosed=true, terminalIdle=true;
  bool throws=false, terminalThrows=false;
  NativePreflight inspect_under_lock() override {calls+="I";return preflight;}
  NativeDrain close_admission_and_drain() override {calls+="D";return drain;}
  NativeReservation reserve_exact_candidate() override {calls+="P";return reservation;}
  NativeActivation activate_and_verify_candidate() override {
    calls+="A"; if(throws)throw std::runtime_error("fault"); return activation;
  }
  bool restore_and_verify_predecessor() override {calls+="R";return rollback;}
  bool finalize_activated() override {calls+="T";return terminal;}
  bool finalize_rolled_back() override {calls+="B";return terminal;}
  bool verify_terminal_closed_state(NativeTerminal expected) override {
    calls+=expected==NativeTerminal::activated ? "V" : "W";
    if(terminalThrows)throw std::runtime_error("terminal readback");
    return terminalFresh && terminalSigned && terminalClosed && terminalIdle;
  }
  bool release_completed_fence() override {calls+="L";return release;}
  bool reopen_verified_admission() override {calls+="O";return reopen;}
  void retain_recovery_fence() noexcept override {calls+="F";}
};
void check(Fixture& f,Outcome expected,const char* calls) {
  require(run_native_transaction(f)==expected && f.calls==calls);
}
}
int main() {
  {Fixture f;check(f,Outcome::activated,"IDPATVOL");}
  {Fixture f;f.preflight=NativePreflight::verified_current;check(f,Outcome::current,"IL");}
  {Fixture f;f.preflight=NativePreflight::busy;check(f,Outcome::deferred,"IL");}
  {Fixture f;f.preflight=NativePreflight::blocked;check(f,Outcome::recovery_required,"IF");}
  {Fixture f;f.drain=NativeDrain::busy_unchanged;check(f,Outcome::deferred,"IDL");}
  {Fixture f;f.drain=NativeDrain::uncertain;check(f,Outcome::recovery_required,"IDF");}
  {Fixture f;f.reservation=NativeReservation::rejected;check(f,Outcome::recovery_required,"IDPF");}
  {Fixture f;f.reservation=NativeReservation::uncertain;check(f,Outcome::recovery_required,"IDPF");}
  {Fixture f;f.activation=NativeActivation::uncertain;check(f,Outcome::recovery_required,"IDPAF");}
  {Fixture f;f.activation=static_cast<NativeActivation>(99);check(f,Outcome::recovery_required,"IDPAF");}
  {Fixture f;f.activation=NativeActivation::failed_reconcilable;check(f,Outcome::recovery_required,"IDPARBWOL");}
  {Fixture f;f.activation=NativeActivation::failed_reconcilable;f.rollback=false;check(f,Outcome::recovery_required,"IDPARF");}
  {Fixture f;f.activation=NativeActivation::failed_reconcilable;f.terminal=false;check(f,Outcome::recovery_required,"IDPARBF");}
  {Fixture f;f.terminal=false;check(f,Outcome::recovery_required,"IDPATF");}
  // The first readback AFTER a durable terminal is mandatory: an old status,
  // untrusted signed identity, open gate or nonzero jobs must retain the fence.
  // The same fail-closed requirement applies to successful candidate and
  // independently reconcilable predecessor restoration.
  for (int fault=0;fault<5;++fault) {
    const auto poison = [fault](Fixture& f) {
      switch(fault) {
        case 0: f.terminalFresh=false; break;
        case 1: f.terminalSigned=false; break;
        case 2: f.terminalClosed=false; break;
        case 3: f.terminalIdle=false; break;
        default: f.terminalThrows=true; break;
      }
    };
    Fixture activated;poison(activated);
    check(activated,Outcome::recovery_required,"IDPATVF");
    Fixture restored;restored.activation=NativeActivation::failed_reconcilable;poison(restored);
    check(restored,Outcome::recovery_required,"IDPARBWF");
  }
  {Fixture f;f.release=false;check(f,Outcome::recovery_required,"IDPATVOLF");}
  {Fixture f;f.reopen=false;check(f,Outcome::recovery_required,"IDPATVOF");}
  {Fixture f;f.throws=true;check(f,Outcome::recovery_required,"IDPAF");}
}
