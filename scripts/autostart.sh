#!/bin/bash
# Install or remove two macOS launch agents: the app, and an hourly ledger push.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
AGENTS="$HOME/Library/LaunchAgents"; LOGS="$HOME/Library/Logs/factorlab"
APP=com.factorlab.app; PUSH=com.factorlab.push

for name in $APP $PUSH; do
  launchctl bootout "gui/$UID/$name" 2>/dev/null || true
  rm -f "$AGENTS/$name.plist"
done
[ "${1:-on}" = on ] || { echo "autostart is off"; exit 0; }

mkdir -p "$AGENTS" "$LOGS"
plist() { # name, working directory, log file, extra keys, command...
  local name=$1 dir=$2 log=$3 extra=$4; shift 4
  {
    echo '<?xml version="1.0" encoding="UTF-8"?>'
    echo '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">'
    echo "<plist version=\"1.0\"><dict><key>Label</key><string>$name</string>"
    echo "<key>WorkingDirectory</key><string>$dir</string><key>ProgramArguments</key><array>"
    printf '<string>%s</string>\n' "$@"
    echo "</array><key>RunAtLoad</key><true/>$extra"
    echo "<key>StandardOutPath</key><string>$log</string><key>StandardErrorPath</key><string>$log</string></dict></plist>"
  } > "$AGENTS/$name.plist"
}
plist $APP "$ROOT/backend" "$LOGS/app.log" "<key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>60</integer>" \
  "$ROOT/.venv/bin/uvicorn" app.main:app --host 127.0.0.1 --port 8765 --no-access-log --timeout-graceful-shutdown 3
plist $PUSH "$ROOT" "$LOGS/push.log" "<key>StartInterval</key><integer>3600</integer>" "$ROOT/scripts/push_ledger.sh"

for name in $APP $PUSH; do
  plutil -lint -s "$AGENTS/$name.plist"
  # bootout returns before the old job is fully gone, so allow a retry
  for _ in 1 2 3 4 5; do launchctl bootstrap "gui/$UID" "$AGENTS/$name.plist" 2>/dev/null && break; sleep 1; done
  launchctl print "gui/$UID/$name" >/dev/null
done
echo "app: http://127.0.0.1:8765   logs: $LOGS"
