#!/bin/sh
# Checks identity, scans staged changes for secrets, then lints staged files.
set -eu

expected='Rohit Nagendra Reddy Chinta <178769623+rohitreddy-github@users.noreply.github.com>'

for var in GIT_AUTHOR_IDENT GIT_COMMITTER_IDENT; do
  # The ident ends with a timestamp and timezone, which are not part of the identity.
  actual=$(git var "$var" | sed 's/ [0-9]* [+-][0-9]*$//')
  if [ "$actual" != "$expected" ]; then
    echo "pre-commit: $var is '$actual', expected '$expected'" >&2
    exit 1
  fi
done

if ! command -v gitleaks >/dev/null 2>&1; then
  echo "pre-commit: gitleaks is required (https://github.com/gitleaks/gitleaks)" >&2
  exit 1
fi
gitleaks protect --staged --redact --no-banner --log-level warn

pnpm exec lint-staged --concurrent 1
