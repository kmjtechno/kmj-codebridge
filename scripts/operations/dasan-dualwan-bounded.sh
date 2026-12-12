#!/bin/sh
# Fixed, owner-enrolled diagnostic for DASAN H660GM-A / OpenWrt.
# No configuration changes, driver changes, firewall changes, or SSH setup.
# Intended for an administrator-installed, exact-command SSH allowlist entry.
set -eu
umask 077

[ "$#" -eq 1 ] || { echo 'DENIED: EXPECTED_ONE_FIXED_VARIANT'; exit 64; }
case "$1" in inventory|speed) variant=$1 ;; *) echo 'DENIED: UNKNOWN_VARIANT'; exit 64 ;; esac

for dev in phy1-sta0 phy0-sta0; do
    [ -d "/sys/class/net/$dev" ] || { echo "MISSING_WAN=$dev"; exit 65; }
done
printf '%s\n' 'KMJ_DASAN_BOUNDED_PROBE=v1' "MODE=$variant" 'WAN_SCOPE=phy1-sta0,phy0-sta0'

if [ "$variant" = inventory ]; then
    for dev in phy1-sta0 phy0-sta0; do
        printf 'DEV=%s\n' "$dev"
        for field in rx_bytes tx_bytes rx_dropped tx_dropped rx_errors tx_errors; do
            p="/sys/class/net/$dev/statistics/$field"
            [ ! -r "$p" ] || printf '%s=%s\n' "$field" "$(cat "$p")"
        done
        if command -v iw >/dev/null 2>&1; then
            iw dev "$dev" link 2>/dev/null | awk '
                /freq:/ {print "freq_mhz=" $2}
                /signal:/ {print "signal_dbm=" $2}
                /rx bitrate:/ {print "rx_phy=" $3 "_Mbps"}
                /tx bitrate:/ {print "tx_phy=" $3 "_Mbps"}
            ' || :
            iw dev "$dev" station dump 2>/dev/null | awk '
                /tx retries:/ {print "tx_retries_total=" $3}
                /tx failed:/ {print "tx_failed_total=" $3}
                /expected throughput:/ {print "driver_expected_mbps=" $3}
            ' || :
        fi
    done
    if [ -r /proc/interrupts ]; then
        awk '/econet_eth|mt7603e|mt7615e/ {print "IRQ=" $1, "CPU0=" $2, "CPU1=" $3, "CPU2=" $4, "CPU3=" $5, "DRIVER=" $NF}' /proc/interrupts
    fi
    for id in 0 1 2 3; do
        p="/sys/devices/system/cpu/cpu$id/topology/thread_siblings_list"
        [ ! -r "$p" ] || printf 'CPU%s_SIBLINGS=%s\n' "$id" "$(cat "$p")"
    done
    echo 'INVENTORY=COMPLETE'
    exit 0
fi

# A bounded active network test, authorized separately from passive inventory.
# 2 x 20 MB per WAN sequentially and 4 x 20 MB concurrently = at most
# 160 MB of downloaded response bodies (plus ordinary protocol overhead).
command -v curl >/dev/null 2>&1 || { echo 'SPEED=BLOCKED_NO_CURL'; exit 69; }
command -v mktemp >/dev/null 2>&1 || { echo 'SPEED=BLOCKED_NO_MKTEMP'; exit 69; }
D=$(mktemp -d /tmp/kmj-dualwan-probe.XXXXXX)
trap 'rm -rf -- "$D"' EXIT HUP INT TERM
URL='https://speed.cloudflare.com/__down?bytes=20000000'
bytes=20000000

now() { awk '{print $1; exit}' /proc/uptime; }
transfer() {
    dev=$1
    out=$2
    # The caller supplies only the two literal, locally selected device names.
    curl -4 -sS --interface "$dev" --connect-timeout 7 --max-time 30 --max-filesize 20000000 \
        -o /dev/null -w '%{http_code} %{size_download} %{local_ip}\n' \
        "$URL" > "$out" 2> "$out.err"
}
validate() {
    f=$1
    awk -v expected="$bytes" '
      $1 == 200 && $2 == expected && $3 != "" && $3 != "0.0.0.0" { pass=1 }
      END {exit pass ? 0 : 1}
    ' "$f"
}
run_group() {
    label=$1
    shift
    start=$(now)
    pids=''
    n=0
    for dev in "$@"; do
        n=$((n + 1))
        transfer "$dev" "$D/$label.$n" &
        pids="$pids $!"
    done
    fail=0
    for pid in $pids; do
        wait "$pid" || fail=1
    done
    end=$(now)
    n=0
    for dev in "$@"; do
        n=$((n + 1))
        validate "$D/$label.$n" || fail=1
    done
    if [ "$fail" -ne 0 ]; then
        echo "GROUP=$label RESULT=INCOMPLETE"
        return 1
    fi
    awk -v label="$label" -v n="$n" -v size="$bytes" -v start="$start" -v end="$end" 'BEGIN {
      duration=end-start
      if (duration <= 0) {print "GROUP=" label " RESULT=CLOCK_INVALID"; exit 1}
      printf "GROUP=%s FLOWS=%d TOTAL_BYTES=%d WALL_SEC=%.2f AGGREGATE_MBPS=%.2f\n", label, n, n*size, duration, n*size*8/duration/1000000
    }'
}

echo 'ACTIVE_TEST=OWNER_OPT_IN; MAX_BODY_BYTES=160000000; NO_ROUTER_CONFIG_CHANGES'
run_group KMJ_ONLY phy1-sta0 phy1-sta0 || exit 70
run_group IPHONE_ONLY phy0-sta0 phy0-sta0 || exit 70
run_group BOTH phy1-sta0 phy1-sta0 phy0-sta0 phy0-sta0 || exit 70
echo 'SPEED=COMPLETE_ROUTER_ORIGIN_ONLY_NOT_PC_FORWARDING'
