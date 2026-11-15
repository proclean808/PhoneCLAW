#!/data/data/com.termux/files/usr/bin/bash
# Local-first recovery watchdog. Install on each phone separately.
set -u
PREFIX="${PREFIX:-/data/data/com.termux/files/usr}"
BASE="$HOME/.phoneclaw-recovery"
mkdir -p "$BASE"
LOG="$BASE/recovery.log"
LOCK="$BASE/watchdog.lock"
exec 9>"$LOCK"
flock -n 9 || exit 0
check_service() {
  local name="$1" port="$2" stamp="$BASE/$name.last-restart" now last
  now=$(date +%s)
  if timeout 3 bash -c "echo >/dev/tcp/127.0.0.1/$port" 2>/dev/null; then
    printf '%s %s healthy\n' "$(date -Is)" "$name" >>"$LOG"
    return 0
  fi
  last=$(cat "$stamp" 2>/dev/null || echo 0)
  if (( now-last < 300 )); then
    printf '%s %s unhealthy cooldown\n' "$(date -Is)" "$name" >>"$LOG"
    return 1
  fi
  printf '%s %s unhealthy restart-requested\n' "$(date -Is)" "$name" >>"$LOG"
  printf '%s\n' "$now" >"$stamp"
  sv restart "$name" >>"$LOG" 2>&1 || printf '%s %s supervisor-unavailable\n' "$(date -Is)" "$name" >>"$LOG"
}
# Explicitly opt in services through RECOVERY_SERVICES="name:port name:port".
for entry in ${RECOVERY_SERVICES:-}; do
  case "$entry" in
    *:*) name="${entry%%:*}"; port="${entry##*:}" ;;
    *) continue ;;
  esac
  [[ "$name" =~ ^[a-zA-Z0-9_-]+$ && "$port" =~ ^[0-9]+$ ]] || continue
  check_service "$name" "$port"
done
