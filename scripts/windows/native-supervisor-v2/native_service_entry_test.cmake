# CTest is deliberately non-elevated: no SCM installation or service start.
# The real native executable must fail closed outside SCM, including when
# an attacker attempts to supply a command-line update request.
if(NOT DEFINED ENTRY_EXE OR NOT EXISTS "${ENTRY_EXE}")
  message(FATAL_ERROR "NATIVE_V2_ENTRY_MISSING")
endif()
execute_process(
  COMMAND "${ENTRY_EXE}"
  RESULT_VARIABLE no_scm
  OUTPUT_VARIABLE stdout
  ERROR_VARIABLE stderr
  TIMEOUT 10
)
if(NOT "${no_scm}" STREQUAL "1063")
  message(FATAL_ERROR "NATIVE_V2_INTERACTIVE_DISPATCH_NOT_REJECTED:${no_scm}")
endif()
execute_process(
  COMMAND "${ENTRY_EXE}" --update
  RESULT_VARIABLE unexpected_arg
  OUTPUT_VARIABLE stdout
  ERROR_VARIABLE stderr
  TIMEOUT 10
)
if(NOT "${unexpected_arg}" STREQUAL "87")
  message(FATAL_ERROR "NATIVE_V2_CLI_ARGUMENT_NOT_REJECTED:${unexpected_arg}")
endif()
message(STATUS "NATIVE_V2_ENTRY_FAIL_CLOSED=PASS")
