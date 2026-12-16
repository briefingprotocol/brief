#!/usr/bin/env bash
# Stops a release of a commit that is not on main, or whose ci.yml run on main did not succeed. A
# pull request runs only the Linux checks; macOS, Linux arm, the release builds and the crates.io
# packaging run once the commit is on main, so a release waits for them. The macOS jobs are the
# exception: they are not required, since a macOS runner is often not to be had and a job that
# never got one ends cancelled. A run that did not succeed only in its macOS jobs is accepted.
#
# Run from a checkout with the full history, with GH_TOKEN set to a token that can read the
# repository's Actions runs (actions: read). On a workflow_dispatch, a dry run, it warns instead of
# failing, so a dry run of a branch still goes on to build.
set -euo pipefail

refused=no
refuse() {
  refused=yes
  if [[ $GITHUB_EVENT_NAME == workflow_dispatch ]]; then
    echo "::warning::A release of this commit would be refused: $*"
  else
    echo "::error::$*"
    exit 1
  fi
}

git fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main
git merge-base --is-ancestor HEAD origin/main ||
  refuse "$GITHUB_REF_NAME names $GITHUB_SHA, which is not on main."

# The newest run for this commit from a push to main; a re-run updates that run's conclusion.
# Only the commit a push ends on gets a run, so tag that one.
check_ci() {
  local run id status conclusion url jobs failed others
  run=$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs?head_sha=$GITHUB_SHA&event=push&branch=main&per_page=1" \
    --jq '.workflow_runs[0] // empty | "\(.id) \(.status) \(.conclusion) \(.html_url)"') ||
    { refuse "Could not read ci.yml's runs."; return; }
  [[ -n $run ]] ||
    { refuse "ci.yml has no run from a push to main for $GITHUB_SHA. Tag the commit a push to main ended on."; return; }
  read -r id status conclusion url <<<"$run"
  [[ $status == completed ]] ||
    { refuse "ci.yml's run on main for $GITHUB_SHA is $status: $url. Re-run this workflow once it succeeds."; return; }
  [[ $conclusion == success ]] && return
  # The jobs of the run's latest attempt, one a line as "<conclusion> <name>". A run has well under
  # a hundred.
  jobs=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$id/jobs?filter=latest&per_page=100" \
    --jq '.jobs[] | "\(.conclusion) \(.name)"') ||
    { refuse "ci.yml's run on main for $GITHUB_SHA ended $conclusion, and its jobs could not be read: $url"; return; }
  # The jobs that did not succeed. None listed proves nothing: the run did not succeed, so the job
  # that failed it is missing from the list.
  failed=$(grep -v -E '^(success|skipped) ' <<<"$jobs" || true)
  [[ -n $failed ]] ||
    { refuse "ci.yml's run on main for $GITHUB_SHA ended $conclusion, and lists no job that did not succeed: $url"; return; }
  # Only the jobs ci.yml marks continue-on-error are not required: node, core and cli on macos-latest.
  others=$(grep -v -E '^[a-z_]+ (node|core|cli) \(macos-latest[,)]' <<<"$failed" || true)
  [[ -z $others ]] ||
    { refuse "ci.yml's run on main for $GITHUB_SHA ended $conclusion: $url. Not succeeded: $(tr '\n' ';' <<<"$others")"; return; }
  echo "::notice::ci.yml's run on main ended $conclusion only in its macOS jobs, which are not required: $url"
}
check_ci
[[ $refused == yes ]] || echo "$GITHUB_SHA is on main and its ci.yml run there passed what a release requires."
