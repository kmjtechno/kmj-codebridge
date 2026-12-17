#include "supervisor_core.hpp"
#include "scm_startup_policy.hpp"
#include "owner_control.hpp"
#include "native_owner_provision_input.hpp"
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <iostream>
#include <stdexcept>
#include <sstream>
#include <thread>
#include <vector>

using namespace kmj::supervisor;
using namespace std::chrono_literals;

void require(bool ok) {
  if (!ok) throw std::runtime_error("NATIVE_SUPERVISOR_TEST_FAILED");
}

template <typename Predicate>
void eventually(Predicate predicate) {
  const auto deadline = UpdateLoop::Clock::now() + 5s;
  while (!predicate()) {
    if (UpdateLoop::Clock::now() >= deadline) require(false);
    std::this_thread::sleep_for(2ms);
  }
}

struct Fixture {
  std::atomic<int> calls{0};
  std::atomic<int> in_flight{0};
  std::atomic<bool> overlap{false};
  std::mutex mutex;
  std::condition_variable release;
  bool blocked = false;
  std::atomic<Outcome> outcome;
  bool throw_on_call;
  UpdateLoop loop;
  std::thread thread;

  Fixture(UpdateLoop::Clock::duration interval, bool block,
          Outcome result = Outcome::current, bool raise = false)
      : blocked(block), outcome(result), throw_on_call(raise),
        loop([this] {
          if (in_flight.fetch_add(1) != 0) overlap = true;
          ++calls;
          {
            std::unique_lock lock(mutex);
            release.wait(lock, [this] { return !blocked; });
          }
          --in_flight;
          if (throw_on_call) throw std::runtime_error("fixture failure");
          return outcome.load();
        }, interval),
        thread([this] { loop.run(); }) {}

  void unblock() {
    {
      std::lock_guard lock(mutex);
      blocked = false;
    }
    release.notify_all();
  }

  ~Fixture() {
    loop.request_stop();
    unblock();
    if (thread.joinable()) thread.join();
  }
};

void manual_single_flight_and_stop() {
  Fixture f(1h, false);
  eventually([&] { return f.calls == 1 && f.loop.state() == State::idle; });
  {
    std::lock_guard lock(f.mutex);
    f.blocked = true;
  }
  require(f.loop.request_update() == Request::accepted);
  eventually([&] { return f.calls == 2; });
  std::atomic<int> coalesced{0};
  std::vector<std::jthread> callers;
  for (int n = 0; n < 16; ++n) {
    callers.emplace_back([&] {
      if (f.loop.request_update() == Request::coalesced) ++coalesced;
    });
  }
  callers.clear();
  require(coalesced == 16 && f.calls == 2 && !f.overlap);
  f.loop.request_stop();
  require(f.loop.state() == State::stopping);
  require(f.loop.request_update() == Request::stopping);
  require(f.in_flight == 1);
  f.unblock();
  eventually([&] { return f.loop.state() == State::stopped; });
  require(f.calls == 2 && f.in_flight == 0);
}

void first_transaction_gates_scm_running() {
  Fixture f(1h, true);
  eventually([&] { return f.calls == 1; });
  // An initialized worker is not an accepted first transaction.
  require(f.loop.startup_result() == StartupResult::pending);
  f.unblock();
  eventually([&] {
    return f.loop.startup_result() == StartupResult::accepted;
  });
  require(f.calls == 1);
  f.loop.request_stop();
  require(f.loop.startup_result() == StartupResult::failed);
}

void deferred_first_observation_cannot_report_scm_running() {
  Fixture f(30ms, false, Outcome::deferred);
  eventually([&] {
    return f.calls == 1 && f.loop.state() == State::recovery_required;
  });
  // A deferred admission has not established a signed current image,
  // installation or process health; SCM must refuse healthy startup.
  // No manual or timer retry may start before the host stops this instance.
  require(f.loop.startup_result() == StartupResult::failed);
  require(f.loop.request_update() == Request::recovery_required);
  std::this_thread::sleep_for(100ms);
  require(f.calls == 1 && !f.overlap);
  f.loop.request_stop();
}

void later_deferred_preserves_established_startup() {
  Fixture f(1h, false);
  eventually([&] {
    return f.calls == 1 &&
           f.loop.startup_result() == StartupResult::accepted;
  });
  f.outcome.store(Outcome::deferred);
  require(f.loop.request_update() == Request::accepted);
  eventually([&] {
    return f.calls == 2 && f.loop.state() == State::idle;
  });
  require(f.loop.startup_result() == StartupResult::accepted);
  f.loop.request_stop();
}

void timer_and_manual_share_transaction() {
  Fixture f(30ms, true, Outcome::current);
  eventually([&] { return f.calls == 1; });
  require(f.loop.request_update() == Request::coalesced);
  std::this_thread::sleep_for(90ms);
  require(f.calls == 1 && !f.overlap);
  f.unblock();
  eventually([&] { return f.loop.startup_result() == StartupResult::accepted; });
  eventually([&] { return f.calls >= 2; });
  require(!f.overlap);
}

void recovery_fences_ticks(bool raises) {
  // Even with a long timer interval, startup recovery must run immediately.
  Fixture f(1h, false, Outcome::recovery_required, raises);
  eventually([&] { return f.loop.state() == State::recovery_required; });
  require(f.loop.startup_result() == StartupResult::failed);
  require(f.loop.request_update() == Request::recovery_required);
  std::this_thread::sleep_for(100ms);
  require(f.calls == 1 && !f.overlap);
}

void scm_startup_deadline_policy() {
  // Pure host policy, not a signed runtime or SCM integration claim.
  using Clock = std::chrono::steady_clock;
  using Decision = ScmStartupDecision;
  const auto decide=[](StartupResult first, State state, bool done,
                       Clock::duration elapsed) {
    return scm_startup_decision(first,state,done,elapsed);
  };
  require(decide(StartupResult::pending,State::starting,false,
                 Clock::duration::zero()) == Decision::wait);
  require(decide(StartupResult::pending,State::updating,false,59999ms)
          == Decision::wait);
  require(decide(StartupResult::pending,State::idle,false,60s)
          == Decision::stop);
  require(decide(StartupResult::accepted,State::idle,false,59999ms)
          == Decision::accept);
  require(decide(StartupResult::accepted,State::updating,false,1ms)
          == Decision::accept);
  // Even an accepted first transaction cannot revive a timed-out, stopped
  // or subsequently faulted instance or an already exited worker.
  require(decide(StartupResult::accepted,State::idle,false,60s)
          == Decision::stop);
  require(decide(StartupResult::accepted,State::idle,true,1ms)
          == Decision::stop);
  require(decide(StartupResult::accepted,State::stopping,false,1ms)
          == Decision::stop);
  require(decide(StartupResult::accepted,State::stopped,false,1ms)
          == Decision::stop);
  require(decide(StartupResult::accepted,State::recovery_required,false,1ms)
          == Decision::stop);
  require(decide(StartupResult::accepted,State::starting,false,1ms)
          == Decision::stop);
  require(decide(StartupResult::failed,State::idle,false,1ms)
          == Decision::stop);
  require(decide(StartupResult::pending,State::recovery_required,false,1ms)
          == Decision::stop);
  require(decide(StartupResult::accepted,State::idle,false,-1ms)
          == Decision::stop);
  // STOP_PENDING status progresses only once on a new recovery fault.
  // A repeating timer/poll (or an already pending stop) cannot falsely
  // advance the SCM checkpoint while a native journal transaction is hung.
  require(scm_recovery_stop_transition(false, State::recovery_required));
  require(!scm_recovery_stop_transition(true, State::recovery_required));
  require(!scm_recovery_stop_transition(false, State::stopping));
  require(!scm_recovery_stop_transition(false, State::idle));
  require(!scm_recovery_stop_transition(false, State::updating));
}

void pre_start_stop() {
  int calls = 0;
  UpdateLoop loop([&] { ++calls; return Outcome::current; }, 1h);
  require(loop.request_update() == Request::accepted);
  require(loop.startup_result() == StartupResult::pending);
  loop.request_stop();
  require(loop.startup_result() == StartupResult::failed);
  require(loop.state() == State::stopped);
  bool rejected = false;
  try {
    loop.run();
  } catch (const std::logic_error&) {
    rejected = true;
  }
  require(rejected && calls == 0);
}

void dormant_provision_input_contract() {
  const std::wstring revision(40,L'a'),hash(64,L'b'),key(64,L'c');
  const std::wstring pair=L"candidate-"+revision+L"-Abc123";
  const std::wstring runtime=L"candidate-"+revision+L"-Def456";
  const std::array<std::wstring_view,9> args{
      L"62",revision,hash,hash,hash,pair,runtime,L"4096",key};
  DormantProvisionInput result{};
  require(parse_dormant_provision_input(args,result));
  require(result.sequence==62 && result.archive_bytes==4096 &&
      result.pair_slot!=result.runtime_slot && result.public_key[0]==0xcc);
  for(std::size_t i=0;i<args.size();++i) {
    auto bad=args;
    bad[i]=L"..\\\\outside";
    require(!parse_dormant_provision_input(bad,result));
    require(result.sequence==0 && result.revision.empty());
  }
  auto bad=args;
  const std::wstring alias=L"candidate-"+revision+L"-abc123";
  bad[6]=alias;
  require(!parse_dormant_provision_input(bad,result));
  bad=args;
  bad[0]=L"9007199254740992";
  require(!parse_dormant_provision_input(bad,result));
  bad=args;
  bad[7]=L"67108865";
  require(!parse_dormant_provision_input(bad,result));
  require(!parse_dormant_provision_input(
      std::span<const std::wstring_view>(args).first(8),result));
}

void dormant_grant_transport_contract() {
  const std::string signature(86,'A');
  std::string grant,sig;
  std::istringstream good("{}\n"+signature+"\n");
  require(read_dormant_owner_grant(good,grant,sig));
  require(grant=="{}" && sig==signature);
  const std::vector<std::string> bad{
      "", "{}\n", "{}\n"+signature, "{}\n"+signature+"\nextra",
      std::string(2049,'x')+"\n"+signature+"\n",
      "{}\n"+std::string(87,'A')+"\n",
      "{}\n"+std::string(86,'!')+"\n"};
  for(const auto& bytes:bad) {
    std::istringstream stream(bytes);
    require(!read_dormant_owner_grant(stream,grant,sig));
    require(grant.empty() && sig.empty());
  }
}

void activation_owner_readback_contract() {
  std::ostringstream output;
  write_activation_owner_readback(output);
  const auto receipt=output.str();
  std::istringstream lines(receipt);
  std::string owner,activation,extra;
  require(std::getline(lines,owner) &&
      owner=="SUPERVISOR_V2_ACTIVATION_OWNER_TOKEN=VERIFIED");
  require(std::getline(lines,activation) && activation=="ACTIVATION_VERIFIED=NO");
  require(!std::getline(lines,extra));
  require(!receipt.empty() && receipt.back()=='\n');
  require(receipt.find('\\')==std::string::npos);
}

int main() {
  try {
    activation_owner_readback_contract();
    dormant_grant_transport_contract();
    dormant_provision_input_contract();
    require(parse_owner_command(L"status") == OwnerCommand::status);
    require(parse_owner_command(L"update") == OwnerCommand::update);
    require(parse_owner_command(L"") == OwnerCommand::invalid);
    require(parse_owner_command(L"restart") == OwnerCommand::invalid);
    require(parse_owner_command(L"update other-service") == OwnerCommand::invalid);
    require(parse_owner_command(L"UPDATE") == OwnerCommand::invalid);
    manual_single_flight_and_stop();
    first_transaction_gates_scm_running();
    deferred_first_observation_cannot_report_scm_running();
    later_deferred_preserves_established_startup();
    timer_and_manual_share_transaction();
    recovery_fences_ticks(false);
    recovery_fences_ticks(true);
    scm_startup_deadline_policy();
    pre_start_stop();
    std::cout << "KMJ_NATIVE_SUPERVISOR_CORE=PASS\n";
    return 0;
  } catch (...) {
    std::cerr << "KMJ_NATIVE_SUPERVISOR_CORE=FAIL\n";
    return 1;
  }
}
