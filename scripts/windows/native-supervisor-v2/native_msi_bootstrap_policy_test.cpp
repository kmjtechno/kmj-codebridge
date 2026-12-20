#include "native_msi_bootstrap_verify.hpp"
#include <initializer_list>

int main() {
  using namespace kmj::supervisor;
  static_assert(native_bootstrap_start_policy(
      L"KMJ-CodeBridge-SupervisorV2",1,1,L"KMJNativeActivationAnchor"));
  static_assert(!native_bootstrap_start_policy(
      L"Other",1,1,L"KMJNativeActivationAnchor"));
  static_assert(!native_bootstrap_start_policy(
      L"KMJ-CodeBridge-SupervisorV2",2,1,L"KMJNativeActivationAnchor"));
  static_assert(!native_bootstrap_start_policy(
      L"KMJ-CodeBridge-SupervisorV2",1,0,L"KMJNativeActivationAnchor"));
  static_assert(!native_bootstrap_start_policy(
      L"KMJ-CodeBridge-SupervisorV2",1,1,L"UntrustedComponent"));
  for (int action : {0,2,3,8,16,32,64,128,255})
    if (native_bootstrap_start_policy(
          L"KMJ-CodeBridge-SupervisorV2",action,1,
          L"KMJNativeActivationAnchor")) return 1;
  return 0;
}
