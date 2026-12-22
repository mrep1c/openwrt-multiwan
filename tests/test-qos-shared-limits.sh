#!/bin/sh
# Render the shipped QoS generator with a small, in-memory UCI fixture.
set -eu
script="$(dirname "$0")/../multiwan-qos/etc/multiwan-qos.sh"
eval "$(sed -n '/^build_device_conditions_for_direction() {/,/^}/p; /^generate_ratelimit_rules() {/,/^}/p' "$script")"
WAN_INTERFACES='"pppoe-wan", "pppoe-wanb"'
shared="guest iot"
legacy=""
guest_device=eth0.30
guest_down=7000
guest_up=2000
guest_enabled=1
log_msg() { printf '%s\n' "$*" >&2; }
config_foreach() {
    local id
    case "$2" in
        shared_limit) for id in $shared; do "$1" "$id"; done ;;
        ratelimit) for id in $legacy; do "$1" "$id"; done ;;
    esac
}
config_get_bool() { config_get "$@"; }
config_get() {
    local v="${4:-}"
    case "$2.$3" in
        guest.device) v="$guest_device" ;;
        guest.enabled) v="$guest_enabled" ;;
        guest.download_limit) v="$guest_down" ;;
        guest.upload_limit) v="$guest_up" ;;
        iot.device) v=eth0.20 ;;
        iot.download_limit) v=20000 ;;
        iot.upload_limit) v=5000 ;;
        old.name) v=existing ;;
        old.target) v=192.168.1.0/24 ;;
        old.download_limit) v=4000 ;;
    esac
    export "$1=$v"
}

rules="$(generate_ratelimit_rules)"
if [ "${1:-}" = --ruleset ]; then
    printf 'define wan = { %s }\ntable inet dscptag {\n%s\n}\n' "$WAN_INTERFACES" "$rules"
    exit 0
fi
fail() { echo "FAIL: $*" >&2; exit 1; }
has() { printf '%s\n' "$rules" | grep -Fq "$1" || fail "missing $1"; }
has 'type filter hook forward priority 0; policy accept;'
has 'iifname $wan oifname "eth0.30" limit rate over 875000 bytes/second counter drop'
has 'iifname "eth0.30" oifname $wan limit rate over 250000 bytes/second counter drop'
has 'iifname $wan oifname "eth0.20" limit rate over 2500000 bytes/second counter drop'
has 'iifname "eth0.20" oifname $wan limit rate over 625000 bytes/second counter drop'
[ "$(printf '%s\n' "$rules" | grep -c 'counter drop')" = 4 ] || fail 'split limits'
case "$rules" in *meter*|*saddr*|*daddr*) fail 'shared rule keyed by IP' ;; esac

shared='guest guest'
guest_down=0
guest_up=501
rules="$(generate_ratelimit_rules 2>/dev/null)"
has '62625 bytes/second burst 2911 bytes'
[ "$(printf '%s\n' "$rules" | grep -c 'counter drop')" = 1 ] || fail 'duplicate or zero direction emitted'
shared=guest
guest_up=0
[ -z "$(generate_ratelimit_rules)" ] || fail 'empty rule emitted'
guest_down=2500000
guest_enabled=0
[ -z "$(generate_ratelimit_rules)" ] || fail 'disabled rule emitted'
guest_enabled=1
guest_device=br-guest.30
legacy=old
rules="$(generate_ratelimit_rules)"
has 'oifname "br-guest.30" limit rate over 312500000 bytes/second'
has 'meter existing_dl4 { ip daddr limit rate over 500 kbytes/second'
shared=""
rules="$(generate_ratelimit_rules)"
has 'meter existing_dl4'
case "$rules" in *'comment "shared '*) fail 'shared limits enabled by default' ;; esac
shared=guest
legacy=""
for guest_device in '' lo . .. eth0.30foo123456 'eth0.*' '@guest' 'bad" x' pppoe-wan ifb-pppoe-wanb; do
    [ -z "$(generate_ratelimit_rules 2>/dev/null)" ] || fail "accepted device $guest_device"
done
guest_device=eth0.30
for guest_up in -1 2.1 08 2500001 123456789123456 '1+2' '0;'; do
    [ -z "$(generate_ratelimit_rules 2>/dev/null)" ] || fail "accepted rate $guest_up"
done
echo "Shared QoS limits passed."
