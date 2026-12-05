#!/bin/bash
# run.sh <repo> <name> [previous-map.json]
repo=$1; name=$2; prev=$3; here=$(cd "$(dirname "$0")" && pwd)
p=$(cat "$here/prompt.md"); [ -n "$prev" ] && p="$p

PREVIOUS_MAP:
$(cat "$prev")"
cd "$repo" && start=$(date +%s) && claude -p "$p" --model opus --effort high --no-session-persistence \
  --allowedTools "Read" "Glob" "Grep" "Bash(git ls-files:*)" --output-format json --json-schema "$(cat "$here/schema.json")" \
  > "$here/out/$name.raw.json" 2> "$here/out/$name.err"; echo "$name $(( $(date +%s) - start ))s exit=$?"
