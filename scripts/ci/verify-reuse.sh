#!/usr/bin/env bash
set -euo pipefail

wf="${WF_REF%@*}"; wf="${wf##*/}"
# Only the newest same-repository push of this workflow can prove full coverage.
# Dispatch and nightly tiers have different coverage.
newest_push() {
  gh api "repos/$GITHUB_REPOSITORY/actions/workflows/$wf/runs?head_sha=$1&event=push&per_page=100" \
    --jq "[.workflow_runs[] | select(.head_repository.full_name == \"$GITHUB_REPOSITORY\" and .id != $GITHUB_RUN_ID)] | max_by(.id) | select(. != null) | \"\(.status) \(.conclusion)\"" || true
}
green() { [ "$(newest_push "$1")" = 'completed success' ]; }

skip=false
# Reusable nightly/tag calls run the all tier, which a push cannot prove.
if [ "$TIER" = push ]; then
  if [ "$EVENT" = push ] && [ "$REF" = refs/heads/main ] && green "$GITHUB_SHA"; then skip=true; fi
  if [ "$skip" = false ] && [ "$EVENT" = push ] && parent=$(git rev-parse -q --verify HEAD~1) \
     && [ "$(git rev-parse 'HEAD^{tree}')" = "$(git rev-parse 'HEAD~1^{tree}')" ] && green "$parent"; then skip=true; fi
fi
echo "skip=$skip" >> "$GITHUB_OUTPUT"
