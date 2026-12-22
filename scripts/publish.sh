#!/usr/bin/env bash
# semantic-release's publish step: the platform packages, then the root package that
# depends on them. Anything already on npm at this version is skipped, so a run that failed
# halfway can simply be re-run.
set -euo pipefail

publish() {
  local spec
  spec=$(node -p "const p = require('./$1/package.json'); p.name + '@' + p.version")
  if npm view "$spec" version >/dev/null 2>&1; then
    echo "$spec already published"
    return
  fi
  # Sigstore's transparency log and the registry fail now and then with a 5xx (0.12.1 stopped
  # halfway on one). semantic-release has already pushed the tag by this point, so a failed run
  # leaves the version tagged but unpublished: retry here rather than fail the release.
  local attempt
  for attempt in 1 2 3 4; do
    if npm publish "./$1" --provenance --access public; then
      return
    fi
    # The publish may have landed even though npm reported an error.
    if npm view "$spec" version >/dev/null 2>&1; then
      echo "$spec published despite the error"
      return
    fi
    if [ "$attempt" -lt 4 ]; then
      echo "publishing $spec failed (attempt $attempt), retrying in $((attempt * 20))s" >&2
      sleep $((attempt * 20))
    fi
  done
  echo "publishing $spec failed after 4 attempts" >&2
  return 1
}

for dir in npm/*/; do publish "${dir%/}"; done
publish .
