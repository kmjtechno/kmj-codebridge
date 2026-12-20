#pragma once
#include <ostream>
#include <string_view>

namespace kmj::supervisor {
inline constexpr wchar_t kServiceName[] = L"KMJ-CodeBridge-SupervisorV2";
inline constexpr unsigned long kManualUpdate = 128;
enum class OwnerCommand { status, update, invalid };

// This only formats the read-only receipt after owner-token admission.
// Keep real line terminators for the exact-byte Node readback contract.
inline void write_activation_owner_readback(std::ostream& output) {
  output << "SUPERVISOR_V2_ACTIVATION_OWNER_TOKEN=VERIFIED\n"
         << "ACTIVATION_VERIFIED=NO\n";
}

constexpr OwnerCommand parse_owner_command(std::wstring_view value) {
  if (value == L"status") return OwnerCommand::status;
  if (value == L"update") return OwnerCommand::update;
  return OwnerCommand::invalid;
}
}  // namespace kmj::supervisor
