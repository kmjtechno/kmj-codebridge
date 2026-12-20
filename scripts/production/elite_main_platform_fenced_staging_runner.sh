#!/usr/bin/env bash
# Candidate fenced replacement of Main Platform's reviewed staging runner.
# Upstream dd3fa8289a15fdf6be00f3c3597a07ef3871a1d6, runner blob 2fa8ef2631f48b4fd902e644cd2f7948615ffc55.
# SOURCE ONLY: requires protected approval, signed owner installation, and new gateway enrollment.
# No arguments, no environment input, fixed paths.
# It only repoints the STAGING link to an already-prepared release whose SHA is in the root-protected
# approval. It never builds, deploys, restarts services, or touches production; any doubt => BLOCKED.
set -Eeuo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
unset BASH_ENV ENV CDPATH LD_PRELOAD LD_LIBRARY_PATH GIT_DIR GIT_WORK_TREE

APPROVAL=/etc/kmj-codebridge/main-platform-staging-approval.json
SITE=/home/kmjstage/htdocs/staging.kmjtechno.com
PROD=/home/kmjprod/current
RELEASES=/home/kmjstage/releases
LOCKFILE=/run/kmj-main-platform-staging/deploy.lock
PRODUCTION_LOCK=/run/lock/kmj-main-platform-production-release.lock
FENCE_MODULE=/usr/local/libexec/kmj-codebridge/elite_main_platform_prepare_fence.py
FENCE_SHA256=73b796c8a8f6bead2ec774afd72ed9d9b6e4436222b35adb87445a76183c4d03
SEAL_DIR=/etc/kmj-codebridge
UNIT_FILE=/etc/systemd/system/kmj-main-platform-staging-deploy.service
EXEC_LINE="ExecStart=/usr/bin/bash /usr/local/libexec/kmj-codebridge/kmj-main-platform-staging-deploy.sh"
REQUIRE_UID=0
ANCHOR=/
STAGE_USER=kmjstage
EXPECTED_HOST=KMJ-elite

block() { echo "KMJ_STAGE_ACTIVATE=BLOCKED_$1"; exit 2; }
[[ "$#" -eq 0 ]] || block ARGUMENTS
[[ "$(id -u)" == "$REQUIRE_UID" && "$(hostname -s)" == "$EXPECTED_HOST" ]] || block HOST

# Root-owned path helpers. Every ancestor up to ANCHOR must be a real directory, owned by the required
# uid, not group/other-writable (so nothing can be swapped or planted underneath a checked path).
protected_dir_chain() {  # $2=stage: staging-owned directories (not only root) are acceptable, never g/o-writable
  local d="$1" owner stage_uid
  stage_uid="$(id -u -- "$STAGE_USER")" || return 1
  while :; do
    [[ -d "$d" && ! -L "$d" ]] || return 1
    owner="$(stat -c %u "$d")"
    [[ "$owner" == "$REQUIRE_UID" || ( "${2:-}" == stage && "$owner" == "$stage_uid" ) ]] || return 1
    (( (8#$(stat -c %a "$d") & 8#022) == 0 )) || return 1
    [[ "$d" == "$ANCHOR" || "$d" == / ]] && return 0
    d="$(dirname -- "$d")"
  done
}
protected_file() {  # regular, not a link, required owner, single link, no group/other write, non-empty
  local f="$1"
  [[ -f "$f" && ! -L "$f" ]] || return 1
  [[ "$(stat -c %u:%h "$f")" == "$REQUIRE_UID:1" ]] || return 1
  (( (8#$(stat -c %a "$f") & 8#022) == 0 )) || return 1
  [[ -s "$f" ]]
}

# Acquire the production lock first, then the staging lock, and keep both
# descriptions alive in this process through all checks, swap and readback.
# Production lock must already exist: this runner never creates or chmods it.
protected_dir_chain "$(dirname -- "$LOCKFILE")" || block LOCK_CHAIN
if [[ ! -e /proc/self/fd/8 && ! -e /proc/self/fd/9 ]]; then
  exec /usr/bin/python3 -I - "$PRODUCTION_LOCK" "$LOCKFILE" <<'LOCK_PY'
import fcntl, os, stat, sys
def die():
    print("KMJ_STAGE_ACTIVATE=BLOCKED_DUAL_LOCK"); sys.exit(2)
try:
    # /run/lock can be root-owned sticky world-writable; existing root
    # files cannot be unlinked by other users there. All other ancestors
    # must be root-owned non-writable real directories.
    for p in ("/", "/run", "/run/lock"):
        st = os.lstat(p)
        if not stat.S_ISDIR(st.st_mode) or st.st_uid != 0:
            die()
        if st.st_mode & 0o022 and not (p == "/run/lock" and st.st_mode & stat.S_ISVTX):
            die()
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
    prod, stage = sys.argv[1:]
    fds = []
    for path in (prod, stage):
        if path == stage:
            try:
                fd = os.open(path, flags | os.O_CREAT | os.O_EXCL, 0o600)
            except FileExistsError:
                fd = os.open(path, flags)
        else:
            fd = os.open(path, flags)
        s = os.fstat(fd)
        t = os.stat(path, follow_symlinks=False)
        if (not stat.S_ISREG(s.st_mode) or s.st_uid != 0 or s.st_nlink != 1
                or stat.S_IMODE(s.st_mode) != 0o600
                or (s.st_dev, s.st_ino) != (t.st_dev, t.st_ino)):
            die()
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        t = os.stat(path, follow_symlinks=False)
        if (s.st_dev, s.st_ino) != (t.st_dev, t.st_ino):
            die()
        high = fcntl.fcntl(fd, fcntl.F_DUPFD_CLOEXEC, 10)
        os.close(fd)
        fds.append(high)
    for fd, target in zip(fds, (8, 9)):
        os.dup2(fd, target, inheritable=True)
        os.close(fd)
    os.execv("/usr/bin/bash", ["/usr/bin/bash",
        "/usr/local/libexec/kmj-codebridge/kmj-main-platform-staging-deploy.sh"])
except (OSError, ValueError):
    die()
LOCK_PY
fi
# Verify inherited descriptors and take the same nonblocking locks again;
# an unrelated pre-opened descriptor must not substitute for either lock.
dual_locks_match() {
  local path fd_id path_id n
  for n in 8 9; do
    if [[ "$n" == 8 ]]; then path="$PRODUCTION_LOCK"; else path="$LOCKFILE"; fi
    fd_id="$(stat -L -c '%d:%i:%u:%h:%a' "/proc/self/fd/$n")" || return 1
    path_id="$(stat -c '%d:%i:%u:%h:%a:%F' -- "$path")" || return 1
    [[ "$fd_id" == *:0:1:600 && "$path_id" == "$fd_id":*regular* ]] || return 1
    flock -n "$n" || return 1
  done
}
dual_locks_match || block DUAL_LOCK

# Strict, root-protected approval (same rules as the Supervisor attestation).
fields="$(python3 -I - "$APPROVAL" "$REQUIRE_UID" "$ANCHOR" <<'PY'
import hashlib, json, os, re, stat, sys
path, owner, anchor = sys.argv[1], int(sys.argv[2]), sys.argv[3]
KEYS = ["schema","approvedSha","expectedCurrentSha","expectedProductionRelease","runnerSha256",
        "unitSha256","backupVerified","rollbackVerified","storageVerified","zeroAdditionalCostVerified"]
def die(code):
    print("ERR " + code); sys.exit(0)
def pairs(items):
    out = {}
    for k, v in items:
        if k in out: die("APPROVAL_DUPLICATE_KEY")
        out[k] = v
    return out
d = os.path.dirname(path)
while True:
    st = os.lstat(d)
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != owner or st.st_mode & 0o022: die("APPROVAL_ANCESTOR")
    if d == anchor or os.path.dirname(d) == d: break
    d = os.path.dirname(d)
try:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
except OSError:
    die("APPROVAL_MISSING")
st = os.fstat(fd)
if (not stat.S_ISREG(st.st_mode) or st.st_uid != owner or st.st_nlink != 1
        or st.st_mode & 0o022 or not 0 < st.st_size <= 4096): die("APPROVAL_FILE")
raw = os.read(fd, 4097)
try:
    v = json.loads(raw.decode("utf-8"), object_pairs_hook=pairs)
except Exception:
    die("APPROVAL_JSON")
sha, rel, dig = re.compile(r"[a-f0-9]{40}\Z"), re.compile(r"[a-z0-9][a-z0-9_-]{3,100}\Z"), re.compile(r"[a-f0-9]{64}\Z")
if not isinstance(v, dict) or sorted(v) != sorted(KEYS): die("APPROVAL_KEYS")
ok = (v["schema"] == "kmj.main-platform.staging-approval.v1"
      and isinstance(v["approvedSha"], str) and sha.match(v["approvedSha"])
      and isinstance(v["expectedCurrentSha"], str) and sha.match(v["expectedCurrentSha"])
      and v["approvedSha"] != v["expectedCurrentSha"]
      and isinstance(v["expectedProductionRelease"], str) and rel.match(v["expectedProductionRelease"])
      and isinstance(v["runnerSha256"], str) and dig.match(v["runnerSha256"])
      and isinstance(v["unitSha256"], str) and dig.match(v["unitSha256"])
      and all(v[k] is True for k in ("backupVerified","rollbackVerified","storageVerified","zeroAdditionalCostVerified")))
if not ok: die("APPROVAL_VALUES")
print("OK", v["approvedSha"], v["expectedCurrentSha"], v["expectedProductionRelease"], v["runnerSha256"], v["unitSha256"], hashlib.sha256(raw).hexdigest())
PY
)"
read -r status approved expected_stage expected_prod runner_sha unit_sha approval_sha <<<"$fields"
[[ "$status" == OK ]] || block "${fields#ERR }"
approval_matches() {
  protected_dir_chain "$(dirname -- "$APPROVAL")" && protected_file "$APPROVAL" &&
    [[ "$(sha256sum -- "$APPROVAL" | cut -d' ' -f1)" == "$approval_sha" ]]
}
approval_matches || block APPROVAL_DRIFT
[[ "$(sha256sum -- "${BASH_SOURCE[0]}" | cut -d' ' -f1)" == "$runner_sha" ]] || block RUNNER_DIGEST

# Installed unit must be exactly the approved bytes at ACTUATION time (not just schema-valid in the approval).
# Honest scope: this proves the unit FILE on disk now; the Supervisor separately attests it by SHA-256.
protected_dir_chain "$(dirname -- "$UNIT_FILE")" || block UNIT_CHAIN
protected_file "$UNIT_FILE" || block UNIT_FILE
[[ ! -e "$UNIT_FILE.d" && ! -L "$UNIT_FILE.d" ]] || block UNIT_DROPIN
[[ "$(sha256sum -- "$UNIT_FILE" | cut -d' ' -f1)" == "$unit_sha" ]] || block UNIT_DIGEST
[[ "$(grep -c '^ExecStart=' "$UNIT_FILE")" == 1 ]] && grep -Fxq "$EXEC_LINE" "$UNIT_FILE" || block UNIT_EXEC

# Accept only the two canonical production-link spellings used by Elite.
# Require the same real release directory; aliases, traversal and broken links fail.
prod_target_expected="/home/kmjprod/releases/$expected_prod"
prod_target_matches() {
  local prod_target_raw
  [[ -L "$PROD" && -d "$prod_target_expected" && ! -L "$prod_target_expected" ]] || return 1
  prod_target_raw="$(readlink -- "$PROD")" || return 1
  [[ "$prod_target_raw" == "$prod_target_expected" || "$prod_target_raw" == "releases/$expected_prod" ]] || return 1
  [[ "$(realpath -e -- "$PROD")" == "$prod_target_expected" ]] || return 1
  [[ "$(readlink -- "$PROD")" == "$prod_target_raw" ]]
}
[[ -L "$PROD" ]] || block PRODUCTION_POINTER
prod_target_matches || block PRODUCTION_DRIFT
[[ -L "$SITE" ]] || block STAGING_POINTER
cur_target="$(readlink -- "$SITE")"
new_target="$RELEASES/$approved/apps/platform"
old_target="$RELEASES/$expected_stage/apps/platform"

# The prepared candidate is verified in EVERY path (including already-active): a real, immutable-enough,
# staging-configured tree for exactly the approved SHA, reached through ROOT-owned non-linked parents.
# A stage-user-owned directory is writable by its owner even when mode is 0755; never trust it.
rel_dir="$RELEASES/$approved"
protected_dir_chain "$(dirname -- "$SITE")" || block SITE_CHAIN
protected_dir_chain "$RELEASES" || block RELEASES_CHAIN
[[ -d "$rel_dir" && ! -L "$rel_dir" && -d "$new_target" && ! -L "$new_target" ]] || block CANDIDATE_MISSING
[[ "$(realpath -e -- "$new_target")" == "$new_target" ]] || block CANDIDATE_PATH_LINKED
[[ -d "$new_target/public/build" && ! -L "$new_target/public/build" ]] || block CANDIDATE_MISSING
protected_dir_chain "$new_target" || block CANDIDATE_CHAIN
protected_dir_chain "$new_target/public/build" || block CANDIDATE_CHAIN
[[ "$(stat -c %u "$rel_dir")" == "$REQUIRE_UID" && "$(stat -c %u "$new_target")" == "$REQUIRE_UID" ]] || block CANDIDATE_OWNER
for d in "$rel_dir" "$new_target" "$new_target/public" "$new_target/public/build"; do
  [[ -d "$d" && ! -L "$d" ]] || block CANDIDATE_MISSING
  (( (8#$(stat -c %a "$d") & 8#022) == 0 )) || block CANDIDATE_WRITABLE
done
# Seal executable framework caches and the root-owned .env as well as served assets.
# Only mutable storage and dependency trees remain excluded; storage/framework/views
# needs a separate executable-cache trust gate before production staging activation.
# A changed .env or bootstrap/cache must invalidate the protected owner seal.
# The owner seal tool extracts this same program; no secrets are printed.
tree_digest() {
  python3 -I - "$1" <<'DIGEST_PY'
import hashlib, os, stat, sys
root = sys.argv[1]
SKIP = {"storage", "node_modules", ".git"}
lines, count = [], 0
def die(code):
    print("ERR " + code); sys.exit(0)
for cur, dirs, files in os.walk(root, followlinks=False):
    rel = os.path.relpath(cur, root).replace(os.sep, "/")
    rel = "" if rel == "." else rel
    dirs[:] = sorted(d for d in dirs if (rel + "/" + d).lstrip("/") not in SKIP)
    for name in sorted(files) + dirs:
        r = (rel + "/" + name).lstrip("/")
        if r in SKIP:
            continue
        st = os.lstat(os.path.join(cur, name))
        count += 1
        if count > 400000: die("TOO_MANY")
        if stat.S_ISLNK(st.st_mode): die("LINK")
        if st.st_uid != os.getuid(): die("OWNER")
        if st.st_mode & 0o022: die("WRITABLE")
        elif stat.S_ISDIR(st.st_mode):
            lines.append("d:%s:%o" % (r, st.st_mode & 0o7777))
        elif stat.S_ISREG(st.st_mode):
            if st.st_nlink != 1: die("HARDLINK")
            h = hashlib.sha256()
            with open(os.path.join(cur, name), "rb") as f:
                for chunk in iter(lambda: f.read(1 << 20), b""): h.update(chunk)
            lines.append("f:%s:%o:%s" % (r, st.st_mode & 0o7777, h.hexdigest()))
        else:
            die("SPECIAL")
# Blade's compiled views are executable PHP. The mutable upload/session/cache
# storage subtrees are intentionally outside the release seal, but that exclusion
# MUST NOT apply to storage/framework/views. Staging should precompile views
# before root seals the candidate; the live PHP user may READ, never WRITE them.
views_root = os.path.join(root, "storage", "framework", "views")
for r in ("storage", "storage/framework", "storage/framework/views"):
    p = os.path.join(root, r)
    try: st = os.lstat(p)
    except OSError: die("VIEWS_MISSING")
    if not stat.S_ISDIR(st.st_mode) or stat.S_ISLNK(st.st_mode): die("VIEWS_LINK")
    if st.st_uid != os.getuid() or st.st_mode & 0o022: die("VIEWS_WRITABLE")
    # PHP service must traverse these immutable parent directories.
    if not st.st_mode & 0o005 == 0o005: die("VIEWS_UNREADABLE")
    lines.append("d:%s:%o" % (r, st.st_mode & 0o7777))
    count += 1
compiled = 0
for cur, dirs, files in os.walk(views_root, followlinks=False):
    dirs.sort()
    for name in sorted(dirs + files):
        p = os.path.join(cur, name)
        rel = os.path.relpath(p, root).replace(os.sep, "/")
        try: st = os.lstat(p)
        except OSError: die("VIEWS_DRIFT")
        count += 1
        if count > 400000: die("TOO_MANY")
        if st.st_uid != os.getuid() or st.st_mode & 0o022: die("VIEWS_WRITABLE")
        if stat.S_ISLNK(st.st_mode): die("VIEWS_LINK")
        if stat.S_ISDIR(st.st_mode):
            if not st.st_mode & 0o005 == 0o005: die("VIEWS_UNREADABLE")
            lines.append("d:%s:%o" % (rel, st.st_mode & 0o7777))
        elif stat.S_ISREG(st.st_mode):
            if st.st_nlink != 1: die("VIEWS_HARDLINK")
            if not st.st_mode & 0o004: die("VIEWS_UNREADABLE")
            h = hashlib.sha256()
            with open(p, "rb") as f:
                for chunk in iter(lambda: f.read(1 << 20), b""): h.update(chunk)
            lines.append("f:%s:%o:%s" % (rel, st.st_mode & 0o7777, h.hexdigest()))
            if name.endswith(".php"): compiled += 1
        else: die("VIEWS_SPECIAL")
if compiled == 0: die("VIEWS_UNCOMPILED")
print("OK " + hashlib.sha256("\n".join(sorted(lines)).encode()).hexdigest())
DIGEST_PY
}

candidate_checks() {
  [[ "$(git -c safe.directory="$rel_dir" -C "$rel_dir" rev-parse HEAD 2>/dev/null)" == "$approved" ]] || return 11
  [[ -f "$new_target/artisan" && ! -L "$new_target/artisan" && -s "$new_target/public/build/manifest.json" && ! -L "$new_target/public/build/manifest.json" ]] || return 12
  local env_file="$new_target/.env"
  [[ -f "$env_file" && ! -L "$env_file" && "$(stat -c %u "$env_file")" == "$REQUIRE_UID" && "$(stat -c %h "$env_file")" == 1 ]] || return 13
  # Owner-sealed configuration: root owns it; the PHP stage group may READ but never write.
  [[ "$(stat -c %g "$env_file")" == "$(id -g -- "$STAGE_USER")" ]] || return 13
  [[ "$(stat -c %a "$env_file")" == 640 ]] || return 14
  grep -Fxq APP_ENV=staging "$env_file" || return 15
  grep -Fxq APP_URL=https://staging.kmjtechno.com "$env_file" || return 16
  # Tracked files must equal HEAD, and the whole served tree must match the root-protected owner seal.
  [[ -z "$(git -c safe.directory="$rel_dir" -C "$rel_dir" status --porcelain --untracked-files=no 2>/dev/null)" ]] || return 17
  local seal="$SEAL_DIR/main-platform-staging-seal-$approved.sha256" got
  protected_file "$seal" || return 18
  got="$(tree_digest "$new_target")"
  case "$got" in "ERR WRITABLE") return 19 ;; OK\ *) ;; *) return 20 ;; esac
  [[ "${got#OK }" == "$(head -c 64 -- "$seal")" && "$(stat -c %s -- "$seal")" -le 65 ]] || return 20
}
verify_candidate() {
  candidate_checks && return 0
  case "$?" in
    11) block CANDIDATE_SHA ;; 12) block CANDIDATE_ARTIFACT ;; 13) block CANDIDATE_ENV ;;
    14) block CANDIDATE_ENV_MODE ;; 15) block CANDIDATE_NOT_STAGING ;; 16) block CANDIDATE_URL ;;
    17) block CANDIDATE_DIRTY ;; 18) block CANDIDATE_SEAL_MISSING ;; 19) block CANDIDATE_WRITABLE ;; *) block CANDIDATE_SEAL ;;
  esac
}
protected_dir_chain "$SEAL_DIR" || block SEAL_CHAIN
verify_candidate

# A consumed attempt is never a successful readback or permission to retry.
[[ "$cur_target" == "$old_target" ]] || block STAGING_BASELINE_DRIFT
dual_locks_match || block DUAL_LOCK
prod_target_matches || block PRODUCTION_DRIFT
[[ "$(readlink -- "$SITE")" == "$old_target" ]] || block STAGING_BASELINE_DRIFT
approval_matches || block APPROVAL_DRIFT
# The fixed module is part of the independently pinned owner installation.
# Load only verified bytes, not an import from a mutable project checkout.
protected_dir_chain "$(dirname -- "$FENCE_MODULE")" || block FENCE_CHAIN
protected_file "$FENCE_MODULE" || block FENCE_FILE
if ! /usr/bin/python3 -I - "$FENCE_MODULE" "$FENCE_SHA256" "$approved" "$expected_stage" "$expected_prod" <<'FENCE_PY'
import hashlib, os, stat, sys
try:
    path, digest, candidate, stage, live = sys.argv[1:]
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    with os.fdopen(fd, "rb") as stream:
        s = os.fstat(stream.fileno())
        if (not stat.S_ISREG(s.st_mode) or s.st_uid != 0 or s.st_nlink != 1
                or s.st_mode & 0o7022 or not 0 < s.st_size <= 32768):
            raise ValueError("source")
        raw = stream.read(32769)
        if len(raw) != s.st_size or hashlib.sha256(raw).hexdigest() != digest:
            raise ValueError("pin")
    ns = {"__name__": "kmj_fixed_fence"}
    exec(compile(raw, path, "exec"), ns)
    record = {"project": "kmj-main-platform", "action": "fixed-staging-deploy",
              "candidateSha": candidate, "expectedStagingSha": stage,
              "expectedLiveRelease": live}
    if ns["consume_root"](record) is not True:
        raise ValueError("claim")
except Exception:
    sys.exit(2)
FENCE_PY
then
  block FENCE_CONSUMPTION
fi
dual_locks_match || block DUAL_LOCK
prod_target_matches || block PRODUCTION_DRIFT
[[ "$(readlink -- "$SITE")" == "$old_target" ]] || block STAGING_BASELINE_DRIFT
approval_matches || block APPROVAL_DRIFT

# Never overwrite an unexplained third pointer or claim rollback succeeded
# when the restoration itself failed. The consumed fence stays on disk.
tmp="$SITE.new.$$"
rollback_or_block() {
  local reason="$1" current
  current="$(readlink -- "$SITE")" || block ROLLBACK_UNVERIFIED
  if [[ "$current" == "$new_target" ]]; then
    dual_locks_match || block ROLLBACK_LOCK_UNVERIFIED
    [[ -d "$old_target" && ! -L "$old_target" ]] || block ROLLBACK_TARGET_UNVERIFIED
    [[ "$(realpath -e -- "$old_target")" == "$old_target" ]] || block ROLLBACK_TARGET_UNVERIFIED
    ln -s "$old_target" "$tmp" || block ROLLBACK_UNVERIFIED
    mv -T -- "$tmp" "$SITE" || block ROLLBACK_UNVERIFIED
  elif [[ "$current" != "$old_target" ]]; then
    block ROLLBACK_POINTER_UNEXPECTED
  fi
  [[ "$(readlink -- "$SITE")" == "$old_target" ]] || block ROLLBACK_UNVERIFIED
  [[ "$(realpath -e -- "$SITE")" == "$old_target" ]] || block ROLLBACK_UNVERIFIED
  echo "KMJ_STAGE_ROLLBACK=VERIFIED"
  block "$reason"
}
[[ "$(realpath -e -- "$SITE")" == "$old_target" ]] || block STAGING_BASELINE_DRIFT
ln -s "$new_target" "$tmp" || block SWAP
mv -T -- "$tmp" "$SITE" || { rm -f -- "$tmp"; block SWAP; }
# Post-swap: pointer, the whole chain it resolves through, the candidate itself,
# production and approval are re-verified. A failed restoration is explicit.
[[ "$(readlink -- "$SITE")" == "$new_target" ]] || rollback_or_block READBACK
[[ "$(realpath -e -- "$SITE")" == "$new_target" ]] || rollback_or_block READBACK_PATH
candidate_checks || rollback_or_block CANDIDATE_CHANGED
prod_target_matches || rollback_or_block PRODUCTION_CHANGED
dual_locks_match || rollback_or_block DUAL_LOCK_CHANGED
approval_matches || rollback_or_block APPROVAL_CHANGED
echo "KMJ_STAGE_ACTIVATE=ACTIVATED sha=$approved previous=$expected_stage"
