#include "supervisor_core.hpp"
#include <stdexcept>
#include <utility>

namespace kmj::supervisor {
UpdateLoop::UpdateLoop(Transaction transaction, Clock::duration interval)
    : transaction_(std::move(transaction)), interval_(interval) {
  if (!transaction_ || interval_ <= Clock::duration::zero() ||
      interval_ > std::chrono::hours(24)) {
    throw std::invalid_argument("INVALID_SUPERVISOR_CONFIGURATION");
  }
}

Request UpdateLoop::request_update() {
  std::lock_guard lock(mutex_);
  if (stopping_) return Request::stopping;
  if (faulted_) return Request::recovery_required;
  // An in-flight transaction owns the next observation. Do not start a
  // second transaction immediately because a caller repeated its request.
  if (requested_ || state_ == State::updating) return Request::coalesced;
  requested_ = true;
  wake_.notify_all();
  return Request::accepted;
}

void UpdateLoop::request_stop() {
  std::lock_guard lock(mutex_);
  stopping_ = true;
  requested_ = false;
  state_ = running_ ? State::stopping : State::stopped;
  wake_.notify_all();
}

State UpdateLoop::state() const {
  std::lock_guard lock(mutex_);
  return state_;
}

StartupResult UpdateLoop::startup_result() const {
  std::lock_guard lock(mutex_);
  if (stopping_ || faulted_) return StartupResult::failed;
  return first_transaction_result_;
}

void UpdateLoop::run() {
  std::unique_lock lock(mutex_);
  if (running_ || state_ == State::stopped)
    throw std::logic_error("SUPERVISOR_ALREADY_STARTED_OR_STOPPED");
  running_ = true;
  // Reconcile the protected transaction on startup, before sleeping for a tick.
  auto due = Clock::now();
  while (!stopping_) {
    if (faulted_) {
      state_ = State::recovery_required;
      wake_.wait(lock, [this] { return stopping_; });
      break;
    }
    state_ = State::idle;
    wake_.wait_until(lock, due, [this] { return stopping_ || requested_; });
    if (stopping_) break;
    requested_ = false;
    state_ = State::updating;
    lock.unlock();

    // Do not interrupt a signed transaction mid-reservation/activation.
    // All ambiguous or exceptional outcomes fence future timer/manual ticks.
    Outcome result = Outcome::recovery_required;
    try {
      result = transaction_();
    } catch (...) {
      // No exception text or secrets cross the supervisor boundary.
    }

    lock.lock();
    if (first_transaction_result_ == StartupResult::pending) {
      first_transaction_result_ =
          result == Outcome::current || result == Outcome::activated
              ? StartupResult::accepted : StartupResult::failed;
      // An SCM instance whose first admission failed must not retry in the
      // interval before its host observes the failed startup and stops it.
      // Only a later deferred tick after verified startup is retryable.
      if (first_transaction_result_ == StartupResult::failed) faulted_ = true;
    }
    if (result != Outcome::current && result != Outcome::activated &&
        result != Outcome::deferred) {
      faulted_ = true;
    }
    due = Clock::now() + interval_;
  }
  running_ = false;
  requested_ = false;
  stopping_ = true;
  state_ = State::stopped;
  wake_.notify_all();
}
}  // namespace kmj::supervisor
