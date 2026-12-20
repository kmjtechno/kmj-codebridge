#!/bin/sh
# Dedicated SSH authorized_keys forced-command; fail closed on anything else.
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
[ "$#" -eq 0 ] || { echo 'DENIED: DISPATCH_ARGUMENTS'; exit 126; }
case "${SSH_ORIGINAL_COMMAND-}" in
    'kmj-dualwan inventory') exec /usr/sbin/kmj-dasan-dualwan-bounded inventory ;;
    'kmj-dualwan speed') exec /usr/sbin/kmj-dasan-dualwan-bounded speed ;;
    *) echo 'DENIED: COMMAND_NOT_ALLOWED'; exit 126 ;;
esac
