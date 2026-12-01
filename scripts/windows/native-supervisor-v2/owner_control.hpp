#pragma once
#include <string_view>

namespace kmj::supervisor {
inline constexpr wchar_t kServiceName[] = L"KMJ-CodeBridge-SupervisorV2";
inline constexpr unsigned long kManualUpdate = 128;
enum class OwnerCommand { status, update, invalid };

constexpr OwnerCommand parse_owner_command(std::wstring_view value) {
  if (value == L"status") return OwnerCommand::status;
  if (value == L"update") return OwnerCommand::update;
  return OwnerCommand::invalid;
}
}  // namespace kmj::supervisor
