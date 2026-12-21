#!/bin/sh

set -u

TEST_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
REPO_ROOT="${TEST_DIR%/tests}"

fail() {
    printf 'FAIL: %s\n' "$1" >&2
    exit 1
}

export IPKG_INSTROOT="$REPO_ROOT/multiwan-qos"
action=none
# A non-command source argument prevents the init script's direct-call helper
# from dispatching update commands during this hermetic test.
set -- none
. "$REPO_ROOT/multiwan-qos/etc/init.d/multiwan-qos"

grep -Fq 'enabled || /etc/init.d/multiwan-qos enable || {' \
    "$REPO_ROOT/multiwan-qos/etc/init.d/multiwan-qos" ||
    fail "startup does not preserve an already-enabled init service"

MULTIWAN_QOS_START_RESULT=23
start_result=0
service_started || start_result=$?
[ "$start_result" -eq 23 ] || fail "service_started did not preserve startup failure"

lifecycle_finished=0
finish_qos_lifecycle() {
    lifecycle_finished=1
}
MULTIWAN_QOS_STOP_RESULT=29
stop_result=0
service_stopped || stop_result=$?
[ "$stop_result" -eq 29 ] || fail "service_stopped did not preserve teardown failure"
[ "$lifecycle_finished" -eq 1 ] || fail "service_stopped skipped lifecycle cleanup"

preflight_command=
run_with_timeout() {
    preflight_command="$*"
    return 31
}
preflight_result=0
validate_realtime_first_support || preflight_result=$?
[ "$preflight_result" -eq 31 ] || fail "shared preflight failure was not preserved"
[ "$preflight_command" = "30 /bin/sh $MULTIWAN_QOS_MAIN_SCRIPT preflight" ] || fail "init did not delegate to the dataplane preflight"

log_msg() { :; }
ethtool() { :; }
ip() { return 1; }
deferred_result=0
mw_qos_restore_offload_state_file "$REPO_ROOT/multiwan-qos/Makefile" || deferred_result=$?
[ "$deferred_result" -eq 2 ] || fail "unavailable device was not treated as deferred restoration"
[ -r "$REPO_ROOT/multiwan-qos/Makefile" ] || fail "deferred restoration removed its state file"

TEST_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/multiwan-qos-migration.XXXXXX") || exit 1
trap 'rm -rf "$TEST_ROOT"' EXIT
legacy_dir="$TEST_ROOT/etc/qosmate.d"
native_dir="$TEST_ROOT/etc/multiwan-qos.d"
legacy_cfg="$TEST_ROOT/etc/config/qosmate"
native_cfg="$TEST_ROOT/etc/config/multiwan-qos"
mkdir -p "$legacy_dir" "$native_dir" "$TEST_ROOT/etc/config" || exit 1
printf 'legacy rule\n' > "$legacy_dir/rules"
printf 'native rule\n' > "$native_dir/rules"
printf 'legacy config\n' > "$legacy_cfg"
printf 'native config\n' > "$native_cfg"
migration=$(sed "s|/etc/|$TEST_ROOT/etc/|g" \
    "$REPO_ROOT/multiwan-qos/etc/uci-defaults/10-multiwan-qos-migrate-config") || exit 1
run_migration() (
    cp() { [ "$2" != "$copy_failure" ] && command cp "$@"; }
    uci() { return 1; }
    eval "$migration"
)
for copy_failure in "$legacy_dir" "$legacy_dir/."; do
    if run_migration 2>/dev/null; then fail 'Migration accepted a failed copy'; fi
    [ "$(cat "$legacy_dir/rules")" = 'legacy rule' ] || fail 'Failed migration removed legacy rules'
    [ "$(cat "$native_dir/rules")" = 'native rule' ] || fail 'Failed migration changed native rules'
    [ "$(cat "$legacy_cfg")" = 'legacy config' ] || fail 'Failed migration moved legacy config'
done
copy_failure=
run_migration || fail 'QoS migration could not retry'
run_migration || fail 'QoS migration could not run again'
[ ! -e "$legacy_dir" ] && [ ! -e "$legacy_cfg" ] || fail 'Successful migration left legacy paths behind'
[ "$(cat "$native_dir/rules")" = 'legacy rule' ] || fail 'Legacy rule was not migrated'
[ "$(cat "$native_dir.pre-multiwan-rename/rules")" = 'native rule' ] || fail 'Native rule backup was lost'
[ "$(cat "$native_cfg")" = 'legacy config' ] || fail 'Legacy config was not migrated'
[ "$(cat "$native_cfg.pre-multiwan-rename")" = 'native config' ] || fail 'Native config backup was lost'

printf 'QoS lifecycle regression tests passed.\n'
