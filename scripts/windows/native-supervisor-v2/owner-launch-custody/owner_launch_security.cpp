#include "owner_launch_security.hpp"
#include "../native_bounded_ace_sid.hpp"
#include <aclapi.h>
#include <sddl.h>
#include <array>
#include <cstddef>
#include <cstring>
#include <limits>
#include <span>
#include <stdexcept>
#include <string_view>
#include <utility>
#include <vector>

namespace kmj::supervisor {
namespace {
constexpr DWORD kProcessRead = READ_CONTROL | SYNCHRONIZE |
    PROCESS_QUERY_LIMITED_INFORMATION;
constexpr DWORD kThreadRead = READ_CONTROL | SYNCHRONIZE |
    THREAD_QUERY_LIMITED_INFORMATION;
constexpr DWORD kTokenRead = READ_CONTROL | TOKEN_QUERY;
// A token default DACL also affects other kernel objects. No object-specific
// bit is granted here: e.g. TOKEN_QUERY aliases a mutation right on other
// object types. The future host adapter must separately test its real runtime.
constexpr DWORD kDefaultRead = READ_CONTROL;
static_assert(kProcessRead == 0x00121000 && kThreadRead == 0x00120800);
static_assert(kTokenRead == 0x00020008 && kDefaultRead == 0x00020000);

struct LocalMemory final {
  HLOCAL value = nullptr;
  ~LocalMemory() { if (value) LocalFree(value); }
  LocalMemory() = default;
  LocalMemory(const LocalMemory&) = delete;
  LocalMemory& operator=(const LocalMemory&) = delete;
};
struct Descriptor final {
  PSECURITY_DESCRIPTOR value = nullptr;
  ~Descriptor() { if (value) LocalFree(value); }
  Descriptor() = default;
  Descriptor(const Descriptor&) = delete;
  Descriptor& operator=(const Descriptor&) = delete;
  void initialize(std::wstring_view owner, std::wstring_view mask) {
    // Leave the owner unspecified. An explicit owner in DuplicateTokenEx's
    // SECURITY_ATTRIBUTES would introduce a SeRestorePrivilege requirement.
    // OWNER_RIGHTS removes the owner's otherwise implicit WRITE_DAC, while
    // preserving explicit READ_CONTROL. No broad user deny blocks the creator.
    const std::wstring sddl = L"D:P(A;;GA;;;SY)(A;;GA;;;BA)"
        L"(A;;RC;;;OW)(A;;" + std::wstring(mask) + L";;;" +
        std::wstring(owner) + L")";
    if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.c_str(), SDDL_REVISION_1, &value, nullptr))
      throw std::runtime_error("OWNER_LAUNCH_DESCRIPTOR_FAILED");
  }
  SECURITY_ATTRIBUTES attributes() const noexcept {
    return {sizeof(SECURITY_ATTRIBUTES), value, FALSE};
  }
};
bool same_luid(LUID a, LUID b) noexcept {
  return a.HighPart == b.HighPart && a.LowPart == b.LowPart;
}
bool contains(std::span<const std::byte> bytes, const void* pointer,
              std::size_t size) noexcept {
  const auto begin = reinterpret_cast<std::uintptr_t>(bytes.data());
  const auto ptr = reinterpret_cast<std::uintptr_t>(pointer);
  return ptr >= begin && ptr - begin <= bytes.size() &&
      size <= bytes.size() - (ptr - begin);
}
bool bounded_sid(std::span<const std::byte> bytes, PSID sid) noexcept {
  if (!contains(bytes, sid, 8)) return false;
  const auto* raw = static_cast<const unsigned char*>(sid);
  const std::size_t size = 8 + std::size_t(raw[1]) * sizeof(DWORD);
  return raw[0] == SID_REVISION && raw[1] <= SID_MAX_SUB_AUTHORITIES &&
      contains(bytes, sid, size) && IsValidSid(sid) &&
      GetLengthSid(sid) == size;
}
std::wstring sid_text(PSID sid) {
  LPWSTR raw = nullptr;
  if (!ConvertSidToStringSidW(sid, &raw)) return {};
  LocalMemory memory;
  memory.value = raw;
  return raw;
}
bool canonical_account(std::wstring_view text) {
  if (text.empty() || text.size() > 184 ||
      text.find(L'\0') != std::wstring_view::npos) return false;
  PSID sid = nullptr;
  const std::wstring copy(text);
  if (!ConvertStringSidToSidW(copy.c_str(), &sid)) return false;
  LocalMemory memory;
  memory.value = sid;
  return IsValidSid(sid) && *GetSidSubAuthorityCount(sid) == 5 &&
      (text.starts_with(L"S-1-5-21-") || text.starts_with(L"S-1-12-1-")) &&
      sid_text(sid) == text;
}
std::vector<std::byte> token_data(HANDLE token, TOKEN_INFORMATION_CLASS kind) {
  DWORD size = 0;
  if (GetTokenInformation(token, kind, nullptr, 0, &size) ||
      GetLastError() != ERROR_INSUFFICIENT_BUFFER || size == 0 ||
      size > 65536) throw std::runtime_error("OWNER_TOKEN_READ_FAILED");
  std::vector<std::byte> bytes(size);
  DWORD actual = 0;
  if (!GetTokenInformation(token, kind, bytes.data(), size, &actual) ||
      actual == 0 || actual > size)
    throw std::runtime_error("OWNER_TOKEN_READ_FAILED");
  bytes.resize(actual);
  return bytes;
}
template <typename T> T token_value(HANDLE token, TOKEN_INFORMATION_CLASS kind) {
  T value{};
  DWORD size = 0;
  if (!GetTokenInformation(token, kind, &value, sizeof(value), &size) ||
      size != sizeof(value)) throw std::runtime_error("OWNER_TOKEN_READ_FAILED");
  return value;
}
bool token_identity(HANDLE token, const NativeOwnerTokenBinding& binding) {
  const auto raw = token_data(token, TokenUser);
  if (raw.size() < sizeof(TOKEN_USER)) return false;
  const auto* user = reinterpret_cast<const TOKEN_USER*>(raw.data());
  return bounded_sid(raw, user->User.Sid) &&
      sid_text(user->User.Sid) == binding.owner_sid &&
      token_value<DWORD>(token, TokenSessionId) == binding.session &&
      token_value<TOKEN_TYPE>(token, TokenType) == TokenPrimary;
}
bool token_owner(HANDLE token, std::wstring_view expected) {
  const auto raw = token_data(token, TokenOwner);
  if (raw.size() < sizeof(TOKEN_OWNER)) return false;
  const auto* owner = reinterpret_cast<const TOKEN_OWNER*>(raw.data());
  return bounded_sid(raw, owner->Owner) && sid_text(owner->Owner) == expected;
}
bool acl_matches(PACL acl, std::wstring_view owner,
                 DWORD owner_mask, DWORD mapped_all) {
  if (!acl || !IsValidAcl(acl) || acl->AceCount != 4 ||
      acl->AclRevision != ACL_REVISION) return false;
  const std::array<std::wstring_view, 4> sids = {
      L"S-1-5-18", L"S-1-5-32-544", L"S-1-3-4", owner};
  const std::array<DWORD, 4> masks = {
      GENERIC_ALL, GENERIC_ALL, READ_CONTROL, owner_mask};
  for (DWORD i = 0; i < 4; ++i) {
    void* raw = nullptr;
    if (!GetAce(acl, i, &raw)) return false;
    const auto* header = static_cast<const ACE_HEADER*>(raw);
    PSID sid = nullptr;
    if (header->AceFlags != 0 ||
        !bounded_native_allow_ace_sid(header, sid) || sid_text(sid) != sids[i])
      return false;
    const auto mask = static_cast<const ACCESS_ALLOWED_ACE*>(raw)->Mask;
    if (mask != masks[i] && !(i < 2 && mask == mapped_all)) return false;
  }
  return true;
}
bool descriptor_matches(PSECURITY_DESCRIPTOR descriptor,
    std::wstring_view owner, DWORD owner_mask, DWORD mapped_all,
    bool require_protected, bool actual_object) {
  if (!descriptor || !IsValidSecurityDescriptor(descriptor)) return false;
  SECURITY_DESCRIPTOR_CONTROL control{};
  DWORD revision = 0;
  if (!GetSecurityDescriptorControl(descriptor, &control, &revision) ||
      revision != SECURITY_DESCRIPTOR_REVISION ||
      (require_protected && !(control & SE_DACL_PROTECTED))) return false;
  PACL acl = nullptr;
  BOOL present = FALSE, defaulted = FALSE;
  if (!GetSecurityDescriptorDacl(descriptor, &present, &acl, &defaulted) ||
      !present || !acl || !acl_matches(acl, owner, owner_mask, mapped_all))
    return false;
  if (actual_object) {
    PSID actual_owner = nullptr;
    if (!GetSecurityDescriptorOwner(descriptor, &actual_owner, &defaulted) ||
        !actual_owner || !IsValidSid(actual_owner)) return false;
    const auto text = sid_text(actual_owner);
    // The creator can be the enrolled owner or the privileged broker. Neither
    // Administrators nor SYSTEM is in the same-owner isolation threat model.
    if (text != owner && text != L"S-1-5-18" && text != L"S-1-5-32-544")
      return false;
  }
  return true;
}
bool kernel_security(HANDLE handle, std::wstring_view owner,
    DWORD owner_mask, DWORD mapped_all, bool protected_dacl) {
  PSECURITY_DESCRIPTOR raw = nullptr;
  if (GetSecurityInfo(handle, SE_KERNEL_OBJECT,
      OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
      nullptr, nullptr, nullptr, nullptr, &raw) != ERROR_SUCCESS) return false;
  LocalMemory memory;
  memory.value = raw;
  return descriptor_matches(raw, owner, owner_mask, mapped_all,
                            protected_dacl, true);
}
bool default_acl(HANDLE token, std::wstring_view owner) {
  const auto raw = token_data(token, TokenDefaultDacl);
  if (raw.size() < sizeof(TOKEN_DEFAULT_DACL)) return false;
  const auto* value = reinterpret_cast<const TOKEN_DEFAULT_DACL*>(raw.data());
  const auto acl = value->DefaultDacl;
  return contains(raw, acl, sizeof(ACL)) &&
      contains(raw, acl, acl->AclSize) &&
      acl_matches(acl, owner, kDefaultRead, GENERIC_ALL);
}
bool noninheritable(HANDLE handle) noexcept {
  DWORD flags = 0;
  return handle && handle != INVALID_HANDLE_VALUE &&
      GetHandleInformation(handle, &flags) && !(flags & HANDLE_FLAG_INHERIT);
}
}  // namespace

struct NativeOwnerLaunchSecurity::State final {
  NativeOwnerTokenBinding binding;
  LUID authentication{}, source_token{};
  HANDLE token = nullptr;
  Descriptor process, thread, token_object, default_objects;
  ~State() { if (token) CloseHandle(token); }
  bool valid_token(HANDLE candidate, bool default_created) const {
    const auto statistics = token_value<TOKEN_STATISTICS>(candidate, TokenStatistics);
    return token_identity(candidate, binding) &&
        same_luid(statistics.AuthenticationId, authentication) &&
        !same_luid(statistics.TokenId, source_token) &&
        token_owner(candidate, binding.owner_sid) &&
        default_acl(candidate, binding.owner_sid) &&
        kernel_security(candidate, binding.owner_sid,
                        default_created ? kDefaultRead : kTokenRead,
                        TOKEN_ALL_ACCESS, !default_created);
  }
};

NativeOwnerLaunchSecurity::NativeOwnerLaunchSecurity(
    std::unique_ptr<State> state) noexcept : state_(std::move(state)) {}
NativeOwnerLaunchSecurity::~NativeOwnerLaunchSecurity() = default;

std::unique_ptr<NativeOwnerLaunchSecurity> NativeOwnerLaunchSecurity::prepare(
    HANDLE source, const NativeOwnerTokenBinding& expected) noexcept {
  try {
    if (!canonical_account(expected.owner_sid) || expected.session == MAXDWORD ||
        !source || source == INVALID_HANDLE_VALUE ||
        !token_identity(source, expected)) return nullptr;
    const auto original = token_value<TOKEN_STATISTICS>(source, TokenStatistics);
    auto state = std::make_unique<State>();
    state->binding = expected;
    state->authentication = original.AuthenticationId;
    state->source_token = original.TokenId;
    state->process.initialize(expected.owner_sid, L"0x00121000");
    state->thread.initialize(expected.owner_sid, L"0x00120800");
    state->token_object.initialize(expected.owner_sid, L"0x00020008");
    state->default_objects.initialize(expected.owner_sid, L"0x00020000");
    auto attributes = state->token_object.attributes();
    constexpr DWORD rights = TOKEN_QUERY | TOKEN_DUPLICATE |
        TOKEN_ASSIGN_PRIMARY | TOKEN_ADJUST_DEFAULT | READ_CONTROL;
    if (!DuplicateTokenEx(source, rights, &attributes, SecurityImpersonation,
                          TokenPrimary, &state->token)) return nullptr;
    PACL acl = nullptr;
    BOOL present = FALSE, defaulted = FALSE;
    if (!GetSecurityDescriptorDacl(state->default_objects.value,
          &present, &acl, &defaulted) || !present || !acl) return nullptr;
    TOKEN_DEFAULT_DACL dacl{acl};
    if (!SetTokenInformation(state->token, TokenDefaultDacl, &dacl, sizeof(dacl)))
      return nullptr;
    PSID sid = nullptr;
    if (!ConvertStringSidToSidW(expected.owner_sid.c_str(), &sid)) return nullptr;
    LocalMemory owner_memory;
    owner_memory.value = sid;
    // TokenOwner is the default owner of later-created objects, not the token
    // object's SD owner. TokenUser is an eligible owner without a new privilege.
    TOKEN_OWNER owner{sid};
    if (!SetTokenInformation(state->token, TokenOwner, &owner, sizeof(owner)))
      return nullptr;
    const auto after = token_value<TOKEN_STATISTICS>(source, TokenStatistics);
    if (!token_identity(source, expected) ||
        !same_luid(original.TokenId, after.TokenId) ||
        !same_luid(original.ModifiedId, after.ModifiedId)) return nullptr;
    auto result = std::unique_ptr<NativeOwnerLaunchSecurity>(
        new NativeOwnerLaunchSecurity(std::move(state)));
    if (!result->verified()) return nullptr;
    return result;
  } catch (...) { return nullptr; }
}

bool NativeOwnerLaunchSecurity::verified() const noexcept {
  try {
    return state_ && noninheritable(state_->token) &&
        state_->valid_token(state_->token, false) &&
        descriptor_matches(state_->process.value, state_->binding.owner_sid,
            kProcessRead, PROCESS_ALL_ACCESS, true, false) &&
        descriptor_matches(state_->thread.value, state_->binding.owner_sid,
            kThreadRead, THREAD_ALL_ACCESS, true, false) &&
        descriptor_matches(state_->token_object.value, state_->binding.owner_sid,
            kTokenRead, TOKEN_ALL_ACCESS, true, false) &&
        descriptor_matches(state_->default_objects.value, state_->binding.owner_sid,
            kDefaultRead, GENERIC_ALL, true, false);
  } catch (...) { return false; }
}

#ifdef KMJ_NATIVE_OWNER_LAUNCH_DISPOSABLE_TEST
HANDLE NativeOwnerLaunchSecurityFixture::token(const NativeOwnerLaunchSecurity& v) {
  return v.state_->token;
}
SECURITY_ATTRIBUTES NativeOwnerLaunchSecurityFixture::process(
    const NativeOwnerLaunchSecurity& v) { return v.state_->process.attributes(); }
SECURITY_ATTRIBUTES NativeOwnerLaunchSecurityFixture::thread(
    const NativeOwnerLaunchSecurity& v) { return v.state_->thread.attributes(); }
bool NativeOwnerLaunchSecurityFixture::verify_process(
    HANDLE process, const NativeOwnerLaunchSecurity& v) {
  return kernel_security(process, v.state_->binding.owner_sid,
                         kProcessRead, PROCESS_ALL_ACCESS, true);
}
bool NativeOwnerLaunchSecurityFixture::verify_thread(
    HANDLE thread, const NativeOwnerLaunchSecurity& v, bool default_created) {
  return kernel_security(thread, v.state_->binding.owner_sid,
      default_created ? kDefaultRead : kThreadRead, THREAD_ALL_ACCESS,
      !default_created);
}
bool NativeOwnerLaunchSecurityFixture::verify_token(
    HANDLE token, const NativeOwnerLaunchSecurity& v, bool default_created) {
  return v.state_->valid_token(token, default_created);
}
bool NativeOwnerLaunchSecurityFixture::verify_token_object_security(
    HANDLE token, const NativeOwnerLaunchSecurity& v, bool default_created) {
  return kernel_security(token, v.state_->binding.owner_sid,
                         default_created ? kDefaultRead : kTokenRead,
                         TOKEN_ALL_ACCESS, !default_created);
}
NativeOwnerTokenChecks NativeOwnerLaunchSecurityFixture::diagnose_token(
    HANDLE token, HANDLE supplied, const NativeOwnerLaunchSecurity& v) noexcept {
  NativeOwnerTokenChecks result;
  try {
    if (!v.state_) return result;
    const auto& state = *v.state_;
    const auto statistics = token_value<TOKEN_STATISTICS>(token, TokenStatistics);
    const auto prepared = token_value<TOKEN_STATISTICS>(state.token, TokenStatistics);
    const auto passed = token_value<TOKEN_STATISTICS>(supplied, TokenStatistics);
    result.identity = token_identity(token, state.binding);
    result.authentication = same_luid(statistics.AuthenticationId, state.authentication);
    result.distinct_from_source = !same_luid(statistics.TokenId, state.source_token);
    result.same_as_prepared = same_luid(statistics.TokenId, prepared.TokenId);
    result.same_as_supplied = same_luid(statistics.TokenId, passed.TokenId);
    result.default_owner = token_owner(token, state.binding.owner_sid);
    result.default_dacl = default_acl(token, state.binding.owner_sid);
    const auto acl_bytes = [](HANDLE candidate) {
      const auto bytes = token_data(candidate, TokenDefaultDacl);
      if (bytes.size() < sizeof(TOKEN_DEFAULT_DACL))
        throw std::runtime_error("DIAGNOSTIC_ACL_UNVERIFIED");
      const auto* value = reinterpret_cast<const TOKEN_DEFAULT_DACL*>(bytes.data());
      const auto acl = value->DefaultDacl;
      if (!contains(bytes, acl, sizeof(ACL)) ||
          !contains(bytes, acl, acl->AclSize) || !IsValidAcl(acl))
        throw std::runtime_error("DIAGNOSTIC_ACL_UNVERIFIED");
      const auto* begin = reinterpret_cast<const std::byte*>(acl);
      return std::vector<std::byte>(begin, begin + acl->AclSize);
    };
    result.default_same_as_supplied = acl_bytes(token) == acl_bytes(supplied);
    PSECURITY_DESCRIPTOR raw = nullptr;
    result.object_read_error = GetSecurityInfo(token, SE_KERNEL_OBJECT,
        OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
        nullptr, nullptr, nullptr, nullptr, &raw);
    LocalMemory memory;
    memory.value = raw;
    if (result.object_read_error == ERROR_SUCCESS && raw) {
      SECURITY_DESCRIPTOR_CONTROL control{};
      DWORD revision = 0;
      result.object_descriptor = IsValidSecurityDescriptor(raw) &&
          GetSecurityDescriptorControl(raw, &control, &revision) &&
          revision == SECURITY_DESCRIPTOR_REVISION;
      result.object_protected = result.object_descriptor &&
          (control & SE_DACL_PROTECTED);
      PACL acl = nullptr;
      BOOL present = FALSE, defaulted = FALSE;
      result.object_acl = result.object_descriptor &&
          GetSecurityDescriptorDacl(raw, &present, &acl, &defaulted) &&
          present && acl && acl_matches(acl, state.binding.owner_sid,
                                      kDefaultRead, TOKEN_ALL_ACCESS);
      PSID owner = nullptr;
      if (result.object_descriptor &&
          GetSecurityDescriptorOwner(raw, &owner, &defaulted) &&
          owner && IsValidSid(owner)) {
        const auto text = sid_text(owner);
        result.object_owner = text == state.binding.owner_sid ||
            text == L"S-1-5-18" || text == L"S-1-5-32-544";
      }
    }
    result.reads_complete = true;
  } catch (...) {
    // A failed diagnostic must not replace the original failing assertion.
  }
  return result;
}
#endif
}  // namespace kmj::supervisor
