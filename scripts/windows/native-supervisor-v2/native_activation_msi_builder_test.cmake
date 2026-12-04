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
if(NOT DEFINED INSPECTOR_EXE OR NOT EXISTS "${INSPECTOR_EXE}")
  message(FATAL_ERROR "NATIVE_ACTIVATION_MSI_INSPECTOR_MISSING")
endif()
execute_process(
  COMMAND "${INSPECTOR_EXE}" "${output}"
  RESULT_VARIABLE inspection_result
  OUTPUT_VARIABLE inspection_receipt
  ERROR_VARIABLE inspection_errors
  TIMEOUT 15
)
if(NOT inspection_result STREQUAL "0" OR
   NOT inspection_receipt MATCHES "NATIVE_MSI_TABLES_EXACT=PASS")
  message(FATAL_ERROR "NATIVE_ACTIVATION_MSI_DATABASE_REJECTED")
endif()
file(SIZE "${output}" bytes)
if(bytes LESS 1024 OR bytes GREATER 33554432)
  message(FATAL_ERROR "NATIVE_ACTIVATION_REVIEW_MSI_SIZE_UNVERIFIED")
endif()
# No installation or privilege request takes place in this test.
message(STATUS "NATIVE_ACTIVATION_MSI_BUILDER=UNSIGNED_REVIEW_CREATED")
