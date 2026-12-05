cmake_minimum_required(VERSION 3.20)
project(KMJNativeOwnerLaunchSecurity LANGUAGES CXX)
if(NOT WIN32)
  message(FATAL_ERROR "Native owner launch security requires Windows")
endif()
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
add_library(kmj_owner_launch_security STATIC owner_launch_security.cpp)
target_compile_definitions(kmj_owner_launch_security PRIVATE _WIN32_WINNT=0x0A00)
target_link_libraries(kmj_owner_launch_security PUBLIC Advapi32)
# The production target has no token/SECURITY_ATTRIBUTES accessor or launcher.
# Build the same source separately so only this disposable executable receives
# the test-only access needed for actual Windows object creation and attacks.
add_executable(kmj_owner_launch_security_test
  owner_launch_security_test.cpp owner_launch_security.cpp)
target_compile_definitions(kmj_owner_launch_security_test PRIVATE
  _WIN32_WINNT=0x0A00 KMJ_NATIVE_OWNER_LAUNCH_DISPOSABLE_TEST)
target_link_libraries(kmj_owner_launch_security_test PRIVATE Advapi32)
if(MSVC)
  target_compile_options(kmj_owner_launch_security PRIVATE /W4 /permissive-)
  target_compile_options(kmj_owner_launch_security_test PRIVATE /W4 /permissive-)
endif()
enable_testing()
add_test(NAME native_owner_token_and_default_thread_security
  COMMAND kmj_owner_launch_security_test)
set_tests_properties(native_owner_token_and_default_thread_security
  PROPERTIES TIMEOUT 40)
