cmake_minimum_required(VERSION 3.20)
project(KMJWindowsSupervisorV2 LANGUAGES C CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
find_package(Threads REQUIRED)
add_library(kmj_supervisor_core STATIC supervisor_core.cpp)
target_link_libraries(kmj_supervisor_core PUBLIC Threads::Threads)
if(WIN32)
  target_sources(kmj_supervisor_core PRIVATE scm_host.cpp native_broker_context.cpp native_current_observer.cpp owner_pipe_security.cpp owner_pipe_transport.cpp native_process_identity.cpp native_component_digest.cpp native_pair_component_handles.cpp native_update_root_acl.cpp native_journal_snapshot.cpp native_journal_state_machine.cpp native_journal_append.cpp native_journal_file_custody.cpp native_maintenance_intent_review.cpp native_maintenance_intent_file_custody.cpp native_maintenance_grant_intent_binding.cpp native_update_lock_custody.cpp native_update_directory_lock.cpp native_journal_signed_candidate.cpp native_ed25519_verify.cpp native_signed_pair_verifier.cpp third_party/tweetnacl.c)
  target_compile_definitions(kmj_supervisor_core PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj_supervisor_core PUBLIC Advapi32 Bcrypt)
  # Compile a real fixed-name SCM executable (not just the core library).
  # Until the independently signed transaction adapter is bound, the
  # executable reports recovery-required and never activates a release.
  add_executable(kmj-supervisor-v2 native_supervisor_entry.cpp)
  target_compile_definitions(kmj-supervisor-v2 PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj-supervisor-v2 PRIVATE kmj_supervisor_core)
  add_executable(kmj-supervisorctl owner_control.cpp)
  target_compile_definitions(kmj-supervisorctl PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj-supervisorctl PRIVATE kmj_supervisor_core)
  # Review-only MSI authoring via Microsoft's built-in msi.dll API.
  # No WiX, shell installer execution, private signing key or SCM mutation.
  add_executable(kmj_native_activation_msi_builder native_activation_msi_builder.cpp)
  target_compile_definitions(kmj_native_activation_msi_builder PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj_native_activation_msi_builder PRIVATE Msi)
  add_executable(kmj_native_msi_bootstrap_database_test
    native_msi_bootstrap_database_test.cpp)
  target_compile_definitions(kmj_native_msi_bootstrap_database_test
    PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj_native_msi_bootstrap_database_test
    PRIVATE kmj_supervisor_core Msi)
  add_test(NAME native_msi_builder_unsigned_review
    COMMAND ${CMAKE_COMMAND}
      -DENTRY_EXE=$<TARGET_FILE:kmj_native_activation_msi_builder>
      -DINSPECTOR_EXE=$<TARGET_FILE:kmj_native_msi_bootstrap_database_test>
      -DWORK_DIR=${CMAKE_CURRENT_BINARY_DIR}
      -P ${CMAKE_CURRENT_SOURCE_DIR}/native_activation_msi_builder_test.cmake)
  set_tests_properties(native_msi_builder_unsigned_review PROPERTIES TIMEOUT 30)
  if(MSVC)
    target_compile_options(kmj-supervisorctl PRIVATE /W4 /permissive-)
  endif()
endif()
if(MSVC)
  target_compile_options(kmj_supervisor_core PRIVATE /W4 /permissive-)
else()
  target_compile_options(kmj_supervisor_core PRIVATE -Wall -Wextra -Wpedantic)
endif()
enable_testing()
add_executable(kmj_supervisor_core_test supervisor_core_test.cpp)
target_link_libraries(kmj_supervisor_core_test PRIVATE kmj_supervisor_core)
add_test(NAME native_supervisor_core COMMAND kmj_supervisor_core_test)
set_tests_properties(native_supervisor_core PROPERTIES TIMEOUT 20)
add_executable(kmj_native_transaction_coordinator_test native_transaction_coordinator_test.cpp)
target_link_libraries(kmj_native_transaction_coordinator_test PRIVATE kmj_supervisor_core)
add_test(NAME native_transaction_coordinator COMMAND kmj_native_transaction_coordinator_test)
set_tests_properties(native_transaction_coordinator PROPERTIES TIMEOUT 20)
add_executable(kmj_native_transaction_adapter_test native_transaction_adapter_test.cpp)
target_link_libraries(kmj_native_transaction_adapter_test PRIVATE kmj_supervisor_core)
add_test(NAME native_transaction_adapter_attested COMMAND kmj_native_transaction_adapter_test)
set_tests_properties(native_transaction_adapter_attested PROPERTIES TIMEOUT 20)
# Native P520 maintenance-intent JSONL grammar is a separate review-only
# executable. It has NO signer, Windows SCM, file writer or runtime binding.
# Compile this portable C++20 parser on Linux AND Windows; JS review success
# must never substitute for the native Windows validation contract.
add_executable(kmj_native_maintenance_intent_review_test
  native_maintenance_intent_review.cpp
  native_maintenance_intent_review_test.cpp)
add_test(NAME native_maintenance_intent_read_only_negatives
  COMMAND kmj_native_maintenance_intent_review_test)
set_tests_properties(native_maintenance_intent_read_only_negatives
  PROPERTIES TIMEOUT 20)
add_executable(kmj_native_clean_reinstall_test native_clean_reinstall_test.cpp)
add_test(NAME native_clean_reinstall_transaction COMMAND kmj_native_clean_reinstall_test)
set_tests_properties(native_clean_reinstall_transaction PROPERTIES TIMEOUT 20)
add_executable(kmj_native_msi_bootstrap_policy_test native_msi_bootstrap_policy_test.cpp)
add_test(NAME native_msi_bootstrap_exact_service_only
  COMMAND kmj_native_msi_bootstrap_policy_test)
set_tests_properties(native_msi_bootstrap_exact_service_only PROPERTIES TIMEOUT 20)
add_executable(kmj_native_current_health_gate_test native_current_health_gate_test.cpp)
add_test(NAME native_current_requires_authenticated_health COMMAND kmj_native_current_health_gate_test)
set_tests_properties(native_current_requires_authenticated_health PROPERTIES TIMEOUT 20)
if(WIN32)
  add_executable(kmj_owner_pipe_security_test owner_pipe_security_test.cpp)
  target_compile_definitions(kmj_owner_pipe_security_test PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj_owner_pipe_security_test PRIVATE kmj_supervisor_core)
  add_test(NAME native_owner_pipe_security COMMAND kmj_owner_pipe_security_test)
  set_tests_properties(native_owner_pipe_security PROPERTIES TIMEOUT 20)
endif()
if(WIN32)
  target_sources(kmj_supervisor_core PRIVATE owner_service_security.cpp native_service_install.cpp)
  # Built-in Windows Installer read-only database inspection, no custom CA.
  target_sources(kmj_supervisor_core PRIVATE native_msi_bootstrap_verify.cpp)
  target_link_libraries(kmj_supervisor_core PUBLIC Msi)
  target_link_libraries(kmj_supervisor_core PUBLIC Shell32 Ole32)
  add_executable(kmj_owner_service_security_test owner_service_security_test.cpp)
  target_compile_definitions(kmj_owner_service_security_test PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj_owner_service_security_test PRIVATE kmj_supervisor_core)
  add_test(NAME native_owner_service_security COMMAND kmj_owner_service_security_test)
  set_tests_properties(native_owner_service_security PROPERTIES TIMEOUT 20)
  # Read-only SCM PID/path correlation from independently reviewed PR #1433.
  # Its path-correlated-only receipt cannot authorize native activation.
  add_executable(kmj_native_process_identity_test native_process_identity_test.cpp)
  target_compile_definitions(kmj_native_process_identity_test PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj_native_process_identity_test PRIVATE kmj_supervisor_core)
  add_test(NAME native_scm_process_path_negative COMMAND kmj_native_process_identity_test)
  set_tests_properties(native_scm_process_path_negative PROPERTIES TIMEOUT 20)
  # Portable public-domain Ed25519 primitive for Windows 10, independent
  # of later CNG-only algorithm availability. No signing keys in CI.
  # Review-only pairing of an exact pinned Elite signature with the precise
  # canonical maintenance-intent row. Never opens NTFS, SCM or authorizes a
  # mutation. A protected writer remains independently required.
  add_executable(kmj_native_maintenance_grant_intent_binding_test
    native_maintenance_grant_intent_binding_test.cpp)
  target_compile_definitions(kmj_native_maintenance_grant_intent_binding_test
    PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj_native_maintenance_grant_intent_binding_test
    PRIVATE kmj_supervisor_core)
  add_test(NAME native_signed_maintenance_intent_binding_negative
    COMMAND kmj_native_maintenance_grant_intent_binding_test)
  set_tests_properties(native_signed_maintenance_intent_binding_negative
    PROPERTIES TIMEOUT 20)
  add_executable(kmj_native_signed_pair_test native_signed_pair_verifier_test.cpp)
  target_compile_definitions(kmj_native_signed_pair_test PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj_native_signed_pair_test PRIVATE kmj_supervisor_core)
  add_test(NAME native_canonical_signed_pair_negative COMMAND kmj_native_signed_pair_test)
  set_tests_properties(native_canonical_signed_pair_negative PROPERTIES TIMEOUT 20)
  add_executable(kmj_native_ed25519_test native_ed25519_verify_test.cpp)
  target_compile_definitions(kmj_native_ed25519_test PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj_native_ed25519_test PRIVATE kmj_supervisor_core)
  add_test(NAME native_ed25519_strict_vectors COMMAND kmj_native_ed25519_test)
  set_tests_properties(native_ed25519_strict_vectors PROPERTIES TIMEOUT 20)
  add_executable(kmj_native_journal_signed_candidate_test native_journal_signed_candidate_test.cpp)
  target_compile_definitions(kmj_native_journal_signed_candidate_test PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj_native_journal_signed_candidate_test PRIVATE kmj_supervisor_core)
  add_test(NAME native_signed_pending_journal_binding COMMAND kmj_native_journal_signed_candidate_test)
  set_tests_properties(native_signed_pending_journal_binding PROPERTIES TIMEOUT 20)
  add_executable(kmj_native_update_lock_custody_test native_update_lock_custody_test.cpp)
  target_compile_definitions(kmj_native_update_lock_custody_test PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj_native_update_lock_custody_test PRIVATE kmj_supervisor_core)
  add_test(NAME native_update_lock_directory_read_only COMMAND kmj_native_update_lock_custody_test)
  set_tests_properties(native_update_lock_directory_read_only PROPERTIES TIMEOUT 20)
  # Fixed-root maintenance-intent observer only: no grant writer, signer,
  # process launch or SCM service mutation. Safe for non-elevated CI.
  add_executable(kmj_native_maintenance_intent_file_custody_test
    native_maintenance_intent_file_custody_test.cpp)
  target_compile_definitions(kmj_native_maintenance_intent_file_custody_test
    PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj_native_maintenance_intent_file_custody_test
    PRIVATE kmj_supervisor_core)
  add_test(NAME native_maintenance_intent_file_custody_read_only
    COMMAND kmj_native_maintenance_intent_file_custody_test)
  set_tests_properties(native_maintenance_intent_file_custody_read_only
    PROPERTIES TIMEOUT 20)
  add_executable(kmj_native_journal_file_custody_test native_journal_file_custody_test.cpp)
  target_compile_definitions(kmj_native_journal_file_custody_test PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj_native_journal_file_custody_test PRIVATE kmj_supervisor_core)
  add_test(NAME native_journal_file_acl_negatives COMMAND kmj_native_journal_file_custody_test)
  set_tests_properties(native_journal_file_acl_negatives PROPERTIES TIMEOUT 20)
  # Separate disposable held-handle maintenance-intent append storage test.
  # This source is NOT linked to production SCM, RPC, owner CLI or signer.
  add_executable(kmj_native_maintenance_intent_append_test
    native_maintenance_intent_review.cpp
    native_maintenance_intent_append.cpp
    native_maintenance_intent_append_test.cpp)
  target_compile_definitions(kmj_native_maintenance_intent_append_test PRIVATE
    _WIN32_WINNT=0x0A00)
  add_test(NAME native_maintenance_intent_append_disposable
    COMMAND kmj_native_maintenance_intent_append_test)
  set_tests_properties(native_maintenance_intent_append_disposable PROPERTIES TIMEOUT 20)
  add_executable(kmj_native_journal_append_test native_journal_append_test.cpp)
  target_compile_definitions(kmj_native_journal_append_test PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj_native_journal_append_test PRIVATE kmj_supervisor_core)
  add_test(NAME native_journal_append_flush_readback COMMAND kmj_native_journal_append_test)
  set_tests_properties(native_journal_append_flush_readback PROPERTIES TIMEOUT 20)
  add_executable(kmj_native_journal_state_machine_test native_journal_state_machine_test.cpp)
  target_compile_definitions(kmj_native_journal_state_machine_test PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj_native_journal_state_machine_test PRIVATE kmj_supervisor_core)
  add_test(NAME native_journal_canonical_transitions COMMAND kmj_native_journal_state_machine_test)
  set_tests_properties(native_journal_canonical_transitions PROPERTIES TIMEOUT 20)
  add_executable(kmj_native_journal_snapshot_test native_journal_snapshot_test.cpp)
  target_compile_definitions(kmj_native_journal_snapshot_test PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj_native_journal_snapshot_test PRIVATE kmj_supervisor_core)
  add_test(NAME native_journal_framing_and_hash_only COMMAND kmj_native_journal_snapshot_test)
  set_tests_properties(native_journal_framing_and_hash_only PROPERTIES TIMEOUT 20)
  add_executable(kmj_native_update_root_acl_test native_update_root_acl_test.cpp)
  target_compile_definitions(kmj_native_update_root_acl_test PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj_native_update_root_acl_test PRIVATE kmj_supervisor_core)
  add_test(NAME native_update_root_acl_negative COMMAND kmj_native_update_root_acl_test)
  set_tests_properties(native_update_root_acl_negative PROPERTIES TIMEOUT 20)
  add_executable(kmj_native_pair_handles_test native_pair_component_handles_test.cpp)
  target_compile_definitions(kmj_native_pair_handles_test PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj_native_pair_handles_test PRIVATE kmj_supervisor_core)
  add_test(NAME native_signed_pair_held_handles_negative COMMAND kmj_native_pair_handles_test)
  set_tests_properties(native_signed_pair_held_handles_negative PROPERTIES TIMEOUT 20)
  add_executable(kmj_native_component_digest_test native_component_digest_test.cpp)
  target_compile_definitions(kmj_native_component_digest_test PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj_native_component_digest_test PRIVATE kmj_supervisor_core)
  add_test(NAME native_component_sha256_bytes_only COMMAND kmj_native_component_digest_test)
  set_tests_properties(native_component_sha256_bytes_only PROPERTIES TIMEOUT 20)
  add_executable(kmj_native_service_install_test native_service_install_test.cpp)
  target_compile_definitions(kmj_native_service_install_test PRIVATE _WIN32_WINNT=0x0A00)
  target_link_libraries(kmj_native_service_install_test PRIVATE kmj_supervisor_core)
  add_test(NAME native_service_owner_admission COMMAND kmj_native_service_install_test)
  set_tests_properties(native_service_owner_admission PROPERTIES TIMEOUT 20)
  # Direct interactive execution cannot register a service or request update.
  # SCM startup is a separate owner-gated operation, not a CI side effect.
  add_test(NAME native_service_rejects_interactive
    COMMAND ${CMAKE_COMMAND} -DENTRY_EXE=$<TARGET_FILE:kmj-supervisor-v2>
    -P ${CMAKE_CURRENT_SOURCE_DIR}/native_service_entry_test.cmake)
  set_tests_properties(native_service_rejects_interactive PROPERTIES TIMEOUT 20)
  add_test(NAME native_activation_rejects_wrong_owner_token
    COMMAND ${CMAKE_COMMAND} -DENTRY_EXE=$<TARGET_FILE:kmj-supervisorctl>
    -P ${CMAKE_CURRENT_SOURCE_DIR}/native_activation_owner_token_negative_test.cmake)
  set_tests_properties(native_activation_rejects_wrong_owner_token PROPERTIES TIMEOUT 20)
endif()

if(WIN32)
  # Separate compilation exposes the disposable path ONLY to this executable.
  # The production library has no caller-supplied path or test entrypoint.
  add_executable(kmj_native_update_directory_lock_test
    native_update_directory_lock_test.cpp native_update_directory_lock.cpp)
  target_compile_definitions(kmj_native_update_directory_lock_test PRIVATE
    _WIN32_WINNT=0x0A00 KMJ_NATIVE_LOCK_DISPOSABLE_TEST)
  target_link_libraries(kmj_native_update_directory_lock_test PRIVATE kmj_supervisor_core)
  add_test(NAME native_exclusive_directory_lock_crash
    COMMAND kmj_native_update_directory_lock_test)
  set_tests_properties(native_exclusive_directory_lock_crash PROPERTIES TIMEOUT 30)
endif()
