#!/usr/bin/env bash
set -euo pipefail

if [[ ! -d dist ]]; then
  echo "Demo bundle guard: dist/ does not exist. Run npm run build:demo first." >&2
  exit 1
fi

# Plain grep (POSIX ERE) so the guard does not depend on ripgrep being
# installed. Exit status: 0 = match found, 1 = no match, >1 = error. Only a
# clean "no match" may pass; a missing tool or unreadable file must fail.
status=0
grep -rniE \
  -e '127\.0\.0\.1:3210' \
  -e 'localhost:3210' \
  -e 'document\.cookie' \
  -e 'fonts\.googleapis\.com' \
  -e 'fonts\.gstatic\.com' \
  dist || status=$?

if [[ "${status}" -eq 0 ]]; then
  echo "Demo bundle guard: forbidden daemon, cookie, or third-party font reference found in dist/." >&2
  exit 1
fi
if [[ "${status}" -ne 1 ]]; then
  echo "Demo bundle guard: search failed (exit ${status}); refusing to pass." >&2
  exit 2
fi

echo "Demo bundle guard passed: no loopback daemon, cookie, or third-party font reference found in dist/."
