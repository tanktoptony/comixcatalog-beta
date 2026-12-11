#!/bin/sh
# Push a bot's ledger commit to main, retrying when another bot pushed first.
#
# On 2026-12-10 ig-reels.yml posted a Reel, then lost a push race with
# gcd-sync ("cannot lock ref 'refs/heads/main'"). The queue never recorded the
# post, so a late scheduled run posted the same Reel again. A ledger commit
# that records something already published must not give up after one try.
attempts=6
i=1
while [ "$i" -le "$attempts" ]; do
  if git pull --rebase && git push; then
    exit 0
  fi
  git rebase --abort 2>/dev/null || true
  echo "Push attempt $i of $attempts failed; retrying."
  sleep $((i * 5))
  i=$((i + 1))
done
echo "::error::Could not push the ledger commit after $attempts attempts. The post went out but is not recorded."
exit 1
