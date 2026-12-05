#pragma once
#ifdef _WIN32
namespace kmj::supervisor {
struct NativeBrokerContext {
  bool system_token=false;
  bool session_zero=false;
  bool no_thread_impersonation=false;
  bool exact_fixed_image=false;
};
constexpr bool valid_native_broker_context(NativeBrokerContext x) noexcept {
  return x.system_token && x.session_zero &&
      x.no_thread_impersonation && x.exact_fixed_image;
}
bool observe_native_broker_context() noexcept;
} // namespace kmj::supervisor
#endif
