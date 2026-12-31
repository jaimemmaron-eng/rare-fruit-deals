#!/usr/bin/env bash
# Daily store price check on GitHub Actions: read shop data, apply it safely, rebuild the pages, publish.
# Run from the repository root on a checkout of main. Never force-pushes; on a push race it starts again from the
# newest main (up to 3 times), so it never overwrites the nightly catalog or seller-search commits.
set -euo pipefail
WORK="$(mktemp -d)"
python3 tools/check_stores.py data "$WORK/batch.json" --report "$WORK/report.json" | tee "$WORK/check.txt"
npm --prefix tools ci --no-audit --no-fund >/dev/null
for try in 1 2 3; do
  rm -rf "$WORK/out"
  python3 tools/apply_changes.py apply-batch data "$WORK/batch.json" "$WORK/out" | tee "$WORK/apply.txt" || true
  for f in "$WORK"/out/*.json; do [ -e "$f" ] && cp "$f" "data/$(basename "$f")"; done
  python3 -I -c "import json,sys; [json.load(open(p)) for p in sys.argv[1:]]" data/*.json
  node tools/prerender.mjs
  git add -A data index.html plants assets sitemap.xml robots.txt llms.txt
  if git diff --cached --quiet; then echo "No changes to publish"; exit 0; fi
  git -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
    commit -q -m "Store price check ($(TZ=America/New_York date +%F))" -m "$(head -1 "$WORK/check.txt")" -m "$(grep -A20 '^STORY' "$WORK/apply.txt" || true)"
  if git push origin HEAD:main; then exit 0; fi
  echo "main moved while checking; starting again from the newest main (try $try)"
  git fetch -q origin main && git reset -q --hard origin/main
done
echo "Could not publish after 3 tries"; exit 1
