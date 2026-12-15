#!/bin/bash -p
# Reviewed prepare-only compatibility adapter. No approval or activation.
# The operator is installed separately from the signed source. All four
# exact candidate helper digests are pinned before any candidate mutation.
set -Eeuo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
unset BASH_ENV ENV CDPATH
ROOT=/home/kmjprod
HELPERS_REPO=kmjtechno/kmj-main-platform
PIN_STAGE=ebdb77fa56e8e48c32e21d7d1c53a28c56666dd0cc7c002d200706478e1e9a24
PIN_SWITCH=281893b277fb4dfabf174b7baaa49801f6b0a4c2dc83c2c711115f45225ea8ef
PIN_MATERIALIZE=fd29c4ebcf224c45786f8cedd0e0d42bbfd414d706678fe820e0ead4eea3984f
PIN_RECOVERY=03b5a744005e9c2bbe27052f355a122002bda3ad2d9ba7c67b52a37f1574d006
fail() { printf 'KMJ_OWNER_RELEASE=BLOCKED_%s\n' "$1"; exit 2; }
[[ $- == *p* ]] || fail PRIVILEGED_BASH_REQUIRED
[[ "$#" -eq 2 && "$1" == --prepare-only && "$2" =~ ^[a-f0-9]{40}$ ]] || fail EXACT_PREPARE_REQUIRED
SHA="$2"
S12="${SHA:0:12}"
[[ "$(id -u)" == 0 && "$(hostname -s)" == KMJ-elite ]] || fail WRONG_HOST
[[ -L "$ROOT/current" ]] || fail LIVE_POINTER_MISSING
LIVE_PATH="$(readlink -f "$ROOT/current")"
LIVE="$(basename "$LIVE_PATH")"
[[ "$LIVE" =~ ^platform-[a-f0-9]{12}$ && "$LIVE_PATH" == "$ROOT/releases/$LIVE" && "$LIVE" != "platform-$S12" ]] || fail LIVE_NAME_UNEXPECTED
[[ -L "$LIVE_PATH/apps/platform/storage" &&
   "$(readlink -f -- "$LIVE_PATH/apps/platform/storage")" == "$ROOT/shared/storage" &&
   -d "$ROOT/shared/storage/app" &&
   ! -L "$ROOT/shared/storage" && ! -L "$ROOT/shared/storage/app" &&
   -f "$LIVE_PATH/apps/platform/.env" && ! -L "$LIVE_PATH/apps/platform/.env" ]] || fail LIVE_STORAGE_OR_ENV_LAYOUT
guard() {
  [[ "$(readlink -f "$ROOT/current")" == "$LIVE_PATH" ]] || fail LIVE_DRIFT
  local refs
  refs="$(/usr/bin/git -c credential.helper= ls-remote --exit-code \
    "https://github.com/$HELPERS_REPO.git" refs/heads/main refs/heads/staging-approved)" || fail REMOTE_REFS_UNAVAILABLE
  [[ "$refs" == "$(printf '%s\trefs/heads/main\n%s\trefs/heads/staging-approved' "$SHA" "$SHA")" ||
     "$refs" == "$(printf '%s\trefs/heads/staging-approved\n%s\trefs/heads/main' "$SHA" "$SHA")" ]] || fail EXACT_STAGING_SOURCE_DRIFT
}
guard
MP="https://raw.githubusercontent.com/$HELPERS_REPO/$SHA/scripts/operations"
D="$(mktemp -d)"
trap 'rm -rf -- "$D"' EXIT
cd "$D"
get() { # url file sha256
  curl -fsSL --retry 3 --retry-delay 2 --connect-timeout 10 --max-time 120 "$1" -o "$2"
  printf '%s  %s\n' "$3" "$2" | sha256sum -c - >/dev/null || { printf 'KMJ_OWNER_RELEASE=HASH_MISMATCH_%s\n' "$2"; exit 2; }
}
get "$MP/stage-fast-main-candidate-no-activation.sh" stage.sh "$PIN_STAGE"
get "$MP/main_platform_storage_switch.py" switch.py "$PIN_SWITCH"
get "$MP/materialize-main-platform-candidate-runtime.sh" materialize.sh "$PIN_MATERIALIZE"
get "$MP/prepare-main-platform-local-recovery-exact.sh" recovery.sh "$PIN_RECOVERY"
echo "KMJ_OWNER_RELEASE=HELPERS_VERIFIED candidate=$S12 live=$LIVE"
guard
/bin/bash -p stage.sh "$SHA"
guard
APP="$ROOT/releases/platform-$S12/apps/platform"
SH="$ROOT/shared/storage"
PID="$(/usr/bin/python3 -I -B switch.py plan --app-dir "$APP" --shared "$SH" | python3 -c 'import sys,json;print(json.load(sys.stdin)["plan_id"])')"
/usr/bin/python3 -I -B switch.py switch --apply --plan-id "$PID" --app-dir "$APP" --shared "$SH"
guard
/bin/bash -p materialize.sh "$SHA" "$LIVE"
guard
/bin/bash -p recovery.sh "$SHA" "$LIVE"
guard
echo RECOVERY_PREPARE_COMPLETE_OWNER_APPROVAL_REQUIRED
echo APPROVAL_MUTATION=NONE
echo PRODUCTION_ACTIVATION=NOT_ATTEMPTED
