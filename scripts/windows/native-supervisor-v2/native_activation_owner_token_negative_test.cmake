# Assert that arbitrary caller-supplied SIDs cannot become owner proof.
# This is read-only and does not run any MSI, issue a grant or change SCM.
if(NOT DEFINED ENTRY_EXE OR NOT EXISTS "${ENTRY_EXE}")
  message(FATAL_ERROR "OWNER_TOKEN_NATIVE_TEST_EXECUTABLE_MISSING")
endif()
foreach(sid IN ITEMS "invalid" "S-1-5-18" "S-1-5-21-1-2-3-1001" "S-1-12-1-0-0-0-1")
  execute_process(
    COMMAND "${ENTRY_EXE}" "attest-activation-owner" "${sid}"
    RESULT_VARIABLE exit_code
    OUTPUT_VARIABLE stdout
    ERROR_VARIABLE stderr
    TIMEOUT 5
  )
  if(exit_code STREQUAL "0" OR
     NOT stdout MATCHES "SUPERVISOR_V2_CONTROL=BLOCKED" OR
     NOT stdout MATCHES "ACTIVATION_VERIFIED=NO")
    message(FATAL_ERROR "INVALID_OWNER_SID_WAS_ADMITTED")
  endif()
endforeach()
message(STATUS "NATIVE_FIRST_ACTIVATION_OWNER_NEGATIVE=PASS")
