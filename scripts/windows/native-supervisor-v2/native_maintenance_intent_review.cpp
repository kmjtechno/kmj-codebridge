#include "native_maintenance_intent_review.hpp"
#include <charconv>
#include <limits>
#include <string>
#include <string_view>
#include <utility>
#include <unordered_set>

namespace kmj::supervisor {
namespace {
constexpr std::size_t kMaxLedgerBytes = 1024 * 1024;
constexpr std::size_t kMaxRows = 1024;
constexpr std::size_t kMaxRowBytes = 4096;
constexpr std::uint64_t kJsSafe = 9007199254740991ULL;
constexpr std::uint64_t kLastUnixSecond = 253402300799ULL;

bool hex(std::string_view value, std::size_t length, bool nonzero = true) noexcept {
  if (value.size() != length) return false;
  bool any = false;
  for (const char ch : value) {
    if (!((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f'))) return false;
    any |= ch != '0';
  }
  return !nonzero || any;
}
bool scope(std::string_view value) noexcept {
  if (value.empty() || value.size() > 64) return false;
  for (char ch : value) {
    if (!((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') ||
          (ch >= '0' && ch <= '9') || ch == '_' || ch == '-')) return false;
  }
  return true;
}
bool owner_sid(std::string_view value) noexcept {
  if (value.starts_with("S-1-5-21-")) value.remove_prefix(9);
  else if (value.starts_with("S-1-12-1-")) value.remove_prefix(9);
  else return false;
  for (int part = 0; part < 4; ++part) {
    const auto pos = value.find('-');
    if ((part == 3 && pos != std::string_view::npos) ||
        (part != 3 && pos == std::string_view::npos)) return false;
    const auto number = value.substr(0, pos);
    if (number.empty() || number.size() > 10 ||
        (number.size() > 1 && number.front() == '0')) return false;
    std::uint64_t parsed = 0;
    const auto result = std::from_chars(number.data(), number.data() + number.size(), parsed);
    if (result.ec != std::errc{} || result.ptr != number.data() + number.size() ||
        parsed > 0xffffffffULL) return false;
    if (part != 3) value.remove_prefix(pos + 1);
  }
  return true;
}
bool timestamp(std::uint64_t number) noexcept {
  return number > 0 && number <= kLastUnixSecond;
}

class Cursor {
 public:
  explicit Cursor(std::string_view text) noexcept : rest_(text) {}
  bool take(std::string_view expected) noexcept {
    if (!rest_.starts_with(expected)) return false;
    rest_.remove_prefix(expected.size());
    return true;
  }
  bool value(std::string_view key, std::string_view& out) noexcept {
    if (!take(",\"") || !take(key) || !take("\":\"")) return false;
    const auto pos = rest_.find('"');
    if (pos == std::string_view::npos) return false;
    out = rest_.substr(0, pos);
    // No escapes or control bytes: every accepted value has narrow ASCII
    // domain constraints, so canonical JSON cannot need an escape sequence.
    for (char ch : out) if (ch < 0x20 || ch == '\\' || ch >= 0x7f) return false;
    rest_.remove_prefix(pos + 1);
    return true;
  }
  bool number(std::string_view key, std::uint64_t& out) noexcept {
    if (!take(",\"") || !take(key) || !take("\":")) return false;
    const auto count = rest_.find_first_not_of("0123456789");
    const auto part = rest_.substr(0, count);
    if (part.empty() || part.size() > 16 ||
        (part.size() > 1 && part.front() == '0')) return false;
    const auto result = std::from_chars(part.data(), part.data() + part.size(), out);
    if (result.ec != std::errc{} || result.ptr != part.data() + part.size() ||
        out > kJsSafe) return false;
    rest_.remove_prefix(part.size());
    return true;
  }
  bool done() noexcept { return take("}") && rest_.empty(); }
 private:
  std::string_view rest_;
};

struct Intent {
  std::string_view id;
  std::uint64_t sequence = 0;
  std::uint64_t issued_at = 0;
};

bool genesis_row(std::string_view row, NativeMaintenanceIntentReview& status) {
  Cursor c(row);
  std::string_view device, project, owner, enrollment, root;
  std::uint64_t created = 0;
  if (!c.take("{\"schema\":1,\"kind\":\"genesis\"") ||
      !c.value("device", device) || !c.value("project", project) ||
      !c.value("ownerSid", owner) || !c.value("enrollmentId", enrollment) ||
      !c.value("protectedRootSha256", root) || !c.number("createdAt", created) ||
      !c.done() || !scope(device) || !scope(project) || !owner_sid(owner) ||
      !hex(enrollment, 32) || !hex(root, 64) || !timestamp(created)) return false;
  status.device.assign(device);
  status.project.assign(project);
  status.owner_sid.assign(owner);
  status.enrollment_id.assign(enrollment);
  status.protected_root_sha256.assign(root);
  status.created_at = created;
  return true;
}

bool intent_row(std::string_view row, Intent& intent) {
  Cursor c(row);
  std::string_view id, digest, revision, original, service, backup, replacement, installer;
  std::uint64_t seq = 0, issued = 0, expires = 0;
  if (!c.take("{\"schema\":1,\"kind\":\"intent\"") ||
      !c.value("grantId", id) || !c.value("grantSha256", digest) ||
      !c.number("sequence", seq) || !c.value("revision", revision) ||
      !c.value("originalJournalSha256", original) ||
      !c.value("stoppedServicePreimageSha256", service) ||
      !c.value("predecessorBackupSha256", backup) ||
      !c.value("replacementPairSha256", replacement) ||
      !c.value("installerSha256", installer) ||
      !c.number("issuedAt", issued) || !c.number("expiresAt", expires) ||
      !c.done() || !hex(id, 32) || !hex(digest, 64) || !hex(revision, 40, false) ||
      !hex(original, 64) || !hex(service, 64) || !hex(backup, 64) ||
      !hex(replacement, 64) || !hex(installer, 64) || seq == 0 ||
      !timestamp(issued) || !timestamp(expires) || expires <= issued ||
      expires - issued > 600) return false;
  intent = Intent{id, seq, issued};
  return true;
}

bool terminal_row(std::string_view row, std::string_view& id,
                  std::uint64_t& completed) {
  Cursor c(row);
  std::string_view outcome, receipt;
  if (!c.take("{\"schema\":1,\"kind\":\"terminal\"") ||
      !c.value("grantId", id) || !c.value("outcome", outcome) ||
      !c.value("receiptSha256", receipt) ||
      !c.number("completedAt", completed) || !c.done() ||
      !hex(id, 32) || (outcome != "reinstalled" && outcome != "restored") ||
      !hex(receipt, 64) || !timestamp(completed)) return false;
  return true;
}
}  // namespace

bool inspect_native_maintenance_intent_review(
    std::string_view raw, NativeMaintenanceIntentReview& output) noexcept {
  output = NativeMaintenanceIntentReview{};
  NativeMaintenanceIntentReview observed{};
  try {
    if (raw.empty() || raw.size() > kMaxLedgerBytes || raw.back() != '\n')
      return false;
    std::unordered_set<std::string> ids;
    Intent pending{};
    bool pending_exists = false;
    std::size_t offset = 0;
    while (offset < raw.size()) {
      const auto end = raw.find('\n', offset);
      if (end == std::string_view::npos) return false;
      const auto row = raw.substr(offset, end - offset);
      if (row.empty() || row.size() > kMaxRowBytes ||
          row.find('\r') != std::string_view::npos ||
          observed.rows >= kMaxRows) return false;
      if (observed.rows == 0) {
        if (!genesis_row(row, observed)) return false;
      } else if (row.starts_with("{\"schema\":1,\"kind\":\"intent\"")) {
        Intent next{};
        if (!intent_row(row, next) || pending_exists ||
            ids.contains(std::string(next.id)) ||
            next.sequence <= observed.last_sequence ||
            next.issued_at < observed.created_at ||
            next.issued_at < observed.last_completed_at) return false;
        ids.emplace(next.id);
        observed.last_sequence = next.sequence;
        pending = next;
        pending_exists = true;
        observed.pending_grant_id.assign(next.id);
      } else if (row.starts_with("{\"schema\":1,\"kind\":\"terminal\"")) {
        std::string_view id;
        std::uint64_t completed = 0;
        if (!terminal_row(row, id, completed) || !pending_exists ||
            id != pending.id || completed < pending.issued_at ||
            completed < observed.last_completed_at) return false;
        observed.last_completed_at = completed;
        pending = Intent{};
        pending_exists = false;
        observed.pending_grant_id.clear();
      } else return false;
      ++observed.rows;
      offset = end + 1;
    }
    if (!observed.rows) return false;
    observed.pending = pending_exists;
    // These flags always remain false, regardless of valid untrusted bytes.
    output = std::move(observed);
    return true;
  } catch (...) {
    output = NativeMaintenanceIntentReview{};
    return false;
  }
}

NativeMaintenanceAppendReview classify_native_maintenance_append_review(
    std::string_view before, std::string_view record) noexcept {
  using R = NativeMaintenanceAppendReview;
  try {
    // Only one complete canonical row. The prior ledger must already have
    // genesis and all completed transitions, but it is still untrusted data.
    if (before.empty() || before.size() > kMaxLedgerBytes ||
        record.empty() || record.size() > kMaxRowBytes ||
        record.back() != '\n' ||
        record.find('\n') != record.size() - 1 ||
        record.size() > kMaxLedgerBytes - before.size()) return R::rejected;
    NativeMaintenanceIntentReview prior{}, next{};
    if (!inspect_native_maintenance_intent_review(before, prior) ||
        prior.rows >= kMaxRows) return R::rejected;
    std::string combined(before);
    combined.append(record);
    if (!inspect_native_maintenance_intent_review(combined, next) ||
        next.rows != prior.rows + 1 ||
        next.device != prior.device || next.project != prior.project ||
        next.owner_sid != prior.owner_sid ||
        next.enrollment_id != prior.enrollment_id ||
        next.protected_root_sha256 != prior.protected_root_sha256)
      return R::rejected;
    if (prior.pending) {
      // Only the matching, canonical terminal may finish a pending intent;
      // a second pending grant, rewound receipt or duplicate terminal fails.
      return !next.pending && next.last_sequence == prior.last_sequence &&
                     next.last_completed_at >= prior.last_completed_at
                 ? R::terminal_review_only : R::rejected;
    }
    // Match JS MAX_TERMINAL_BYTES: exact largest schema-1 terminal with
    // reinstalled outcome, 32-char grant ID, 64-char receipt, 12-digit time.
    // Admission must reserve ONE more row and 210 bytes for its final receipt.
    constexpr std::size_t kMaxTerminalBytes = 210;
    if (!next.pending || next.rows >= kMaxRows ||
        next.last_sequence <= prior.last_sequence ||
        combined.size() > kMaxLedgerBytes - kMaxTerminalBytes)
      return R::rejected;
    return R::intent_review_only;
  } catch (...) {
    return R::rejected;
  }
}

}  // namespace kmj::supervisor
