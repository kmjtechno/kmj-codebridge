# The Windows native MSI builder is a CI-only unsigned package generator.
# This script never installs an MSI, starts SCM or modifies Program Files.
if(NOT DEFINED ENTRY_EXE OR NOT EXISTS "${ENTRY_EXE}")
  message(FATAL_ERROR "NATIVE_ACTIVATION_MSI_BUILDER_MISSING")
endif()
if(NOT DEFINED WORK_DIR OR NOT IS_DIRECTORY "${WORK_DIR}")
  message(FATAL_ERROR "NATIVE_ACTIVATION_MSI_WORKDIR_MISSING")
endif()
set(ENV{GITHUB_ACTIONS} "true")
file(TO_NATIVE_PATH "${WORK_DIR}" win_root)
set(ENV{RUNNER_TEMP} "${win_root}")
set(output "${win_root}\\kmj-native-v2-first-start-unsigned-review.msi")
# Existing output is an error: do not delete/rewrite a previous signed or
# partially produced artifact. Disposable CI build dirs must be fresh.
if(EXISTS "${output}")
  message(FATAL_ERROR "NATIVE_ACTIVATION_REVIEW_MSI_ALREADY_PRESENT")
endif()
execute_process(
  COMMAND "${ENTRY_EXE}" "--ci-unsigned-review-only" "${output}"
  RESULT_VARIABLE result
  OUTPUT_VARIABLE receipt
  ERROR_VARIABLE errors
  TIMEOUT 15
)
if(NOT result STREQUAL "0" OR
   NOT receipt MATCHES "NATIVE_ACTIVATION_MSI=UNSIGNED_REVIEW_ONLY" OR
   NOT EXISTS "${output}")
  message(FATAL_ERROR "NATIVE_ACTIVATION_REVIEW_MSI_BUILD_FAILED: ${receipt}")
endif()
file(SIZE "${output}" bytes)
if(bytes LESS 1024 OR bytes GREATER 33554432)
  message(FATAL_ERROR "NATIVE_ACTIVATION_REVIEW_MSI_SIZE_UNVERIFIED")
endif()
# No installation or privilege request takes place in this test.
message(STATUS "NATIVE_ACTIVATION_MSI_BUILDER=UNSIGNED_REVIEW_CREATED")
