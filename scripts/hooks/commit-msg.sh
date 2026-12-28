#!/bin/sh
# Rejects commit messages that credit anyone or anything other than the repository owner.
set -eu

pattern='co-authored-by|claude|anthropic|generated with'

if grep -v '^#' "$1" | grep -Eiq "$pattern"; then
  echo "commit-msg: message contains a forbidden attribution word:" >&2
  grep -v '^#' "$1" | grep -Ein "$pattern" >&2
  exit 1
fi
