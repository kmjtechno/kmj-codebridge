#pragma once
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <cstddef>
#include <cstdint>

namespace kmj::supervisor {
// A security descriptor may be syntactically valid while an individual
// ACCESS_ALLOWED_ACE contains a malformed or truncated variable-length SID.
// Bound the SID's subauthority count against the ACE's OWN byte length
// before calling WinAPI functions that dereference the SID. No allocations,
// copies, trust of an unbounded pointer or security descriptor mutations.
inline bool bounded_native_allow_ace_sid(
    const ACE_HEADER* header, PSID& sid) noexcept {
  sid = nullptr;
  constexpr std::size_t offset = offsetof(ACCESS_ALLOWED_ACE, SidStart);
  constexpr std::size_t sid_header = 8;
  if (!header || header->AceType != ACCESS_ALLOWED_ACE_TYPE ||
      header->AceSize < offset + sid_header)
    return false;
  const auto* ace_bytes = reinterpret_cast<const std::uint8_t*>(header);
  const auto* sid_bytes = ace_bytes + offset;
  if (sid_bytes[0] != SID_REVISION ||
      sid_bytes[1] > SID_MAX_SUB_AUTHORITIES)
    return false;
  const std::size_t sid_length = sid_header +
      static_cast<std::size_t>(sid_bytes[1]) * sizeof(DWORD);
  // An ordinary allowed ACE must contain precisely one complete SID.
  // Extra padding/unknown trailing bytes are not silently admitted.
  if (offset + sid_length != header->AceSize)
    return false;
  PSID checked = reinterpret_cast<PSID>(
      const_cast<std::uint8_t*>(sid_bytes));
  if (!IsValidSid(checked) || GetLengthSid(checked) != sid_length)
    return false;
  sid = checked;
  return true;
}
}  // namespace kmj::supervisor
#endif
