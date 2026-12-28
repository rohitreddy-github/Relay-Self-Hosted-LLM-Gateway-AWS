#!/bin/sh
# Fails if any commit was written by someone else or carries an attribution line.
set -eu

expected='Rohit Nagendra Reddy Chinta|178769623+rohitreddy-github@users.noreply.github.com'
pattern='co-authored-by|claude|anthropic|generated with'
failed=0

for commit in $(git rev-list HEAD); do
  identity=$(git show -s --format='%an|%ae|%cn|%ce' "$commit")
  if [ "$identity" != "$expected|$expected" ]; then
    echo "authorship: $commit has identity $identity" >&2
    failed=1
  fi
  if git show -s --format='%B' "$commit" | grep -Eiq "$pattern"; then
    echo "authorship: $commit has a forbidden word in its message" >&2
    failed=1
  fi
done

[ "$failed" -eq 0 ] || exit 1
echo "authorship: all $(git rev-list --count HEAD) commits verified"
