#pragma once
#include <chrono>
#include <condition_variable>
#include <functional>
#include <mutex>

namespace kmj::supervisor {
enum class Outcome { current, activated, deferred, recovery_required };
enum class Request { accepted, coalesced, stopping, recovery_required };
enum class State { starting, idle, updating, stopping, stopped, recovery_required };
// First fixed transaction completion only; this is not a signature, process
// identity, deployment, or production health attestation.
enum class StartupResult { pending, accepted, failed };

// Native lifecycle only. The transaction is a fixed, trusted local adapter,
// never a caller-selected executable, script, path or command. It must retain
// independent signed release, protected journal, process and rollback gates.
class UpdateLoop final {
 public:
  using Clock = std::chrono::steady_clock;
  using Transaction = std::function<Outcome()>;

  explicit UpdateLoop(Transaction transaction, Clock::duration interval);
  UpdateLoop(const UpdateLoop&) = delete;
  UpdateLoop& operator=(const UpdateLoop&) = delete;

  // Manual and timer ticks enter the SAME transaction. At most one pending
  // tick can exist; repeated requests do not spawn children or queue work.
  Request request_update();
  void request_stop();
  State state() const;
  // The SCM host cannot advertise RUNNING merely because its worker started.
  // `accepted` requires the first local transaction to return successfully.
  StartupResult startup_result() const;
  void run();

 private:
  Transaction transaction_;
  Clock::duration interval_;
  mutable std::mutex mutex_;
  std::condition_variable wake_;
  State state_ = State::starting;
  bool running_ = false;
  bool requested_ = false;
  bool stopping_ = false;
  bool faulted_ = false;
  // No SCM healthy state for a first deferred/no-admission observation.
  // Later deferred checks are allowed after a first verified current/activated.
  StartupResult first_transaction_result_ = StartupResult::pending;
};

#ifdef _WIN32
// Fixed-name SCM hosting adapter. No installer or executable entry point
// until the independently signed native transaction adapter is available.
// Service ACL must restrict manual user-defined control to the owner.
int run_windows_service(UpdateLoop& loop);
#endif
}  // namespace kmj::supervisor
