#!/usr/bin/env bash
# One-time cutover. Run in the existing clean RyuUmehara checkout after
# fast-forwarding to migration/pages-root. No Vault files are read.
set -euo pipefail
old=umemen/RyuUmehara
new=umemen/umemen.github.io
remote="https://github.com/$new.git"
migration=refs/remotes/origin/migration/pages-root
fail() { printf '\nMigration stopped: %s\n' "$*" >&2; exit 1; }

cd "$(git rev-parse --show-toplevel)"
[[ -z "$(git status --porcelain)" ]] || fail 'Commit or move aside local changes first; nothing was overwritten.'
[[ "$(git branch --show-current)" == main ]] || fail 'Run on the local main branch.'
case "$(git remote get-url origin)" in
  "https://github.com/$old.git"|"git@github.com:$old.git"|"ssh://git@github.com/$old.git") ;;
  *) fail 'origin must point at umemen/RyuUmehara, not the old organization.' ;;
esac
[[ "$(gh api user --jq .login)" == umemen ]] || fail 'GitHub CLI must be authenticated as umemen.'
[[ "$(gh api "repos/$old" --jq .full_name)" == "$old" ]] || fail 'Unexpected source repository.'
if result=$(gh api "repos/$new" --jq .full_name 2>&1); then
  fail "Destination repository already exists: $result"
elif [[ "$result" != *'HTTP 404'* ]]; then
  fail "Cannot verify destination repository: $result"
fi

git fetch --no-tags origin main gh-pages migration/pages-root
source=$(git rev-parse refs/remotes/origin/main)
pages=$(git rev-parse refs/remotes/origin/gh-pages)
head=$(git rev-parse HEAD)
[[ "$head" == "$(git rev-parse "$migration")" ]] || fail 'Local HEAD must be the reviewed migration branch.'
git merge-base --is-ancestor "$source" "$head" || fail 'Remote main changed.'
[[ "$(gh api "repos/$old/pages" --jq '.source.branch + ":" + .source.path')" == gh-pages:/ ]] || fail 'Unexpected Pages publishing source.'
deployed=$(gh api "repos/$old/pages/builds?per_page=30" --jq '[.[] | select(.status=="built")][0].commit')
[[ "$deployed" == "$pages" ]] || fail 'The gh-pages tip is not the last successful deployment.'
published_source=$(git show -s --format=%B "$deployed" | sed -n 's/^Chisen-Source: \([0-9a-f]*\)$/\1/p')
[[ "$published_source" == "$source" ]] || fail 'Remote main is not the published source; review the difference first.'
git diff --quiet "$source" "$head" -- content/snapshot || fail 'The migration must not alter published Markdown or media.'

stage=$(mktemp -d)
cleanup() {
  if [[ -d "$stage/pages" ]]; then git worktree remove --force "$stage/pages" || true; fi
  rm -rf "$stage"
}
trap cleanup EXIT

# Build and test before touching the repository name or its deployed branch.
pnpm install --frozen-lockfile
pnpm test
pnpm build --snapshot ./content/snapshot --github-pages --output "$stage/dist"
[[ -f "$stage/dist/index.html" && -f "$stage/dist/.nojekyll" ]] || fail 'Build is incomplete.'
[[ -z "$(git status --porcelain)" ]] || fail 'Build or test changed the working checkout.'
node --input-type=module - "$pages" "$stage/dist" <<'NODE'
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
const [previous, dist] = process.argv.slice(2);
const files = execFileSync('git', ['ls-tree', '-rz', '--name-only', previous]).toString().split('\0').filter(Boolean);
const missing = files.filter(file =>
  (file === 'index.html' || file.endsWith('/index.html') || file.startsWith('media/publish/'))
  && (!existsSync(path.join(dist, file)) ||
    ((file === 'index.html' || file.endsWith('/index.html')) && !existsSync(path.join(dist, 'RyuUmehara', file)))));
if (missing.length) throw new Error('Existing URLs or assets would be lost: ' + missing.join(', '));
console.log('Verified', files.filter(f => f === 'index.html' || f.endsWith('/index.html')).length, 'existing page paths and their legacy redirects.');
NODE

git worktree add --detach "$stage/pages" "$pages"
git -C "$stage/pages" rm -qrf -- .
cp -a "$stage/dist/." "$stage/pages/"
git -C "$stage/pages" add -A
git -C "$stage/pages" commit -m 'Deploy root GitHub Pages site' -m "Chisen-Source: $head"
page_commit=$(git -C "$stage/pages" rev-parse HEAD)
recovery="pages-root-deploy-$(date +%Y%m%d%H%M%S)"
git branch "$recovery" "$page_commit"
printf '\nPrepared source %s and Pages %s (local recovery branch: %s).\n' "$head" "$page_commit" "$recovery"

# Ensure no one changed either branch while the build was running.
git fetch --no-tags origin main gh-pages
[[ "$(git rev-parse refs/remotes/origin/main)" == "$source" && "$(git rev-parse refs/remotes/origin/gh-pages)" == "$pages" ]] || fail 'Remote branches changed. No migration was performed.'
printf '\nRename %s -> %s and publish these tested commits? [y/N] ' "$old" "$new"
read -r answer
[[ "$answer" == y || "$answer" == Y ]] || fail 'Cancelled before changing GitHub.'
gh api --method PATCH "repos/$old" -f name=umemen.github.io -f homepage=https://umemen.github.io/ --jq .full_name
# Preserve the local folder name for chisen. SSH was already usable for other repos;
# use the previous protocol for this checkout rather than forcing a new one.
previous_remote=$(git remote get-url origin)
if [[ "$previous_remote" == git@github.com:* || "$previous_remote" == ssh://git@github.com/* ]]; then
  remote="git@github.com:$new.git"
fi
git remote set-url origin "$remote"
git remote set-url --push origin "$remote"
printf '\nIf the push fails after the rename, keep the recovery branch and retry:\n  git push --atomic origin %s:refs/heads/main %s:refs/heads/gh-pages\n\n' "$head" "$recovery"
git push --atomic origin "$head:refs/heads/main" "$page_commit:refs/heads/gh-pages"

# A rename normally preserves Pages settings; if disabled, restore the
# original branch-based publishing configuration instead of changing source.
if config=$(gh api "repos/$new/pages" --jq '.source.branch + ":" + .source.path' 2>&1); then
  [[ "$config" == gh-pages:/ ]] || fail 'Repository renamed and pushed, but Pages source needs review.'
elif [[ "$config" == *'HTTP 404'* ]]; then
  gh api --method POST "repos/$new/pages" -f 'source[branch]=gh-pages' -f 'source[path]=/'
else
  fail "Repository renamed and pushed, but Pages status could not be checked: $config"
fi
printf '\nWaiting for Pages: %s\n' "$page_commit"
for ((i=0; i<24; i++)); do
  status=$(gh api "repos/$new/pages/builds?per_page=30" --jq "[.[] | select(.commit==\"$page_commit\")][0].status // \"pending\"")
  case "$status" in
    built) printf 'Published: https://umemen.github.io/\n'; exit 0 ;;
    errored|canceled) fail "Pages deployment $status; check the repository’s Pages settings." ;;
  esac
  sleep 5
done
printf 'Push completed. Pages may still be building; check Settings > Pages.\n'
