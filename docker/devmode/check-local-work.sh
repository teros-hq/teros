#!/bin/sh
# Developer Mode: is there local work an update would overwrite? (DEVM-REQ-20)
#
# Run by docker/update.sh from the install folder before it changes anything.
# Local work = edits in the source copy (modified, deleted or new files that git
# does not ignore) or commits that are not in the installed version (tag
# v$TEROS_IMAGE_TAG). Exit 0 when there is none; otherwise print what is in the
# way and what to do, and exit 1.
set -eu
tag=$1
installed=$(git rev-parse -q --verify "refs/tags/v$tag^{commit}" 2>/dev/null || true)
if [ -z "$installed" ]; then
  echo "Update stopped: the installed version's tag (v$tag) is not in the source copy, so local work cannot be checked. Nothing was changed."
  exit 1
fi
edits=$(git status --porcelain)
commits=$(git log --oneline "$installed..HEAD")
[ -z "$edits" ] && [ -z "$commits" ] && exit 0

echo "Update stopped: the source copy has local work that the update would overwrite. Nothing was changed."
if [ -n "$commits" ]; then
  echo ""
  echo "Commits that are not in the installed version (v$tag):"
  printf '%s\n' "$commits" | sed 's/^/  /'
fi
if [ -n "$edits" ]; then
  echo ""
  echo "Files with changes that are not committed:"
  printf '%s\n' "$edits" | sed 's/^/  /'
fi
echo ""
echo "To keep this work, commit it to a branch of your own, then put the working branch back at the installed version and update again:"
echo "  git add -A && git commit -m 'my changes'"
echo "  git branch my-changes"
echo "  git reset --hard v$tag"
echo "  ./docker/update.sh"
echo "Afterwards you can bring your commits onto the new version with: git cherry-pick <commit>"
exit 1
