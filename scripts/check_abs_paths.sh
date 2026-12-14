#!/usr/bin/env bash
set -euo pipefail

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo_root=$(CDPATH= cd -- "$script_dir/.." && pwd)

if (($# > 0)); then
  targets=("$@")
else
  targets=(
    "$repo_root/AGENTS.md"
    "$repo_root/CLAUDE.md"
    "$repo_root/GEMINI.md"
  )
fi

# Match Windows drive-letter absolute paths (e.g. D:/... or C:\...) without matching URLs (https://),
# and hardcoded Unix/macOS user home paths (/home/... or /Users/...).
pattern='(^|[^A-Za-z0-9_])[A-Za-z]:[/\]|(^|[^A-Za-z0-9_.-])/(home|Users)/'

failed=0
for file in "${targets[@]}"; do
  if [[ ! -f $file ]]; then
    printf 'Error: target file not found: %s\n' "$file" >&2
    exit 2
  fi
  if matches=$(grep -nE "$pattern" "$file"); then
    printf 'Error: machine-specific absolute path detected in %s:\n%s\n' "$file" "$matches" >&2
    failed=1
  fi
done

if ((failed != 0)); then
  exit 1
fi

printf 'OK: no machine-specific absolute paths found in %d file(s).\n' "${#targets[@]}"
