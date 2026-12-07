#!/bin/sh
# Fake agents for the demo GIF: plain shell loops that report status through
# OSC 7501, the way Claude Code or Codex do under hc.
#
#   sh docs/demo-agents.sh        start them
#   sh docs/demo-agents.sh stop   remove them
set -eu

if [ "${1:-}" = stop ]; then
  for t in tests reviewer docs; do hc kill "$t" >/dev/null 2>&1 || true; done
  exit 0
fi

# OSC 7501 fields are joined by ':'; msg and title are base64.
st='printf "\033]7501;%s\033\\\\"'
b64() { printf '%s' "$1" | base64 | tr -d '\n'; }
report() { printf "$st" "state=$1:msg=$(b64 "$2")"; }

hc run --bg --name tests "$(report working 'Running 412 tests'); sleep 10; $(report done 'All tests pass'); sleep 120" >/dev/null
hc run --bg --name reviewer "$(report working 'Reviewing PR #42'); sleep 2; $(report blocked 'Allow git push?'); read answer; $(report working 'Pushing branch'); sleep 120" >/dev/null
hc run --bg --name docs "$(report idle 'Waiting for a task'); sleep 120" >/dev/null
