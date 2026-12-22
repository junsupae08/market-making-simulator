#!/bin/bash
# Commit the forward-test ledger if it changed, then push main. Touches no other file.
set -euo pipefail
cd "$(dirname "$0")/.."
export GIT_TERMINAL_PROMPT=0
FILE=ledger/ledger.jsonl
say() { echo "$(date '+%F %T') $*"; }

[ "$(git branch --show-current)" = main ] || { say "not on main, skipped"; exit 0; }

if [ -n "$(git status --porcelain -- "$FILE")" ]; then
  # Never publish a broken chain, or one that drops lines already committed.
  (cd backend && ../.venv/bin/python -c "
import sys; from app.ledger import Ledger
v = Ledger().verify(); sys.exit(0 if v['ok'] else str(v))") || { say "ledger failed its check, not committed"; exit 1; }
  if git diff HEAD --numstat -- "$FILE" | awk '$2 > 0 {exit 1}'; then :; else
    say "ledger lost lines, not committed"; exit 1
  fi
  git commit -q -m "Record forward-test books" -- "$FILE"
  say "committed $(git rev-parse --short HEAD)"
fi

git fetch -q origin main
if [ "$(git rev-list --count origin/main..main)" -gt 0 ]; then
  git push -q origin main && say "pushed"
fi
