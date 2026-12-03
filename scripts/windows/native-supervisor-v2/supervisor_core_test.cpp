#include "supervisor_core.hpp"
#include "owner_control.hpp"
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <iostream>
#include <stdexcept>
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
  Fixture f(1h, false, Outcome::deferred);
  eventually([&] {
    return f.calls == 1 && f.loop.state() == State::idle;
  });
  // A deferred admission has not established a signed current image,
  // installation or process health; SCM must refuse healthy startup.
  require(f.loop.startup_result() == StartupResult::failed);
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
  Fixture f(30ms, true, Outcome::deferred);
  eventually([&] { return f.calls == 1; });
  require(f.loop.request_update() == Request::coalesced);
  std::this_thread::sleep_for(90ms);
  require(f.calls == 1 && !f.overlap);
  f.unblock();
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

int main() {
  try {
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
    pre_start_stop();
    std::cout << "KMJ_NATIVE_SUPERVISOR_CORE=PASS\n";
    return 0;
  } catch (...) {
    std::cerr << "KMJ_NATIVE_SUPERVISOR_CORE=FAIL\n";
    return 1;
  }
}
