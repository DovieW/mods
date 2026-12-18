# Invoked with bash -c, with data passed as separate arguments.
repo=$1
name=$2
root=$3
rc="${PREFIX:-/data/data/com.termux/files/usr}/etc/bash.bashrc"
[[ ! -r "$rc" ]] || source "$rc"
set -eu
umask 077
export LC_ALL=C GIT_TERMINAL_PROMPT=0
export GIT_SSH_COMMAND='ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=15'
folder="^[A-Za-z0-9][A-Za-z0-9 ._'-]{0,79}$"
[[ "$repo" =~ ^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}$ &&
   "$repo" != */. && "$repo" != */.. && "$name" =~ $folder && "$name" != *[.\ ] ]] || exit 20
[[ "${OBSIDIAN_DIR_PATH:-}" == "$root" && -d "$root" && -w "$root" ]] || exit 21
dest="$root/$name"
exec 9>"$HOME/sync-vaults.flock"
flock -n 9 || exit 22
[[ ! -e "$dest" && ! -L "$dest" ]] || exit 23

private="$HOME/.local/share/android-mods/vaults"
mkdir -p "$private"
stage=$(mktemp -d "$root/.mods-clone.XXXXXXXX") || exit 21
meta=
cleanup() {
    # Never remove the database once a worktree may be using it.
    if [[ -d "$stage/notes" && -n "$meta" ]]; then rm -rf -- "$meta"; fi
    rm -rf -- "$stage"
}
trap cleanup EXIT
mkdir "$stage/notes"
meta=$(mktemp -d "$private/git.XXXXXXXX")
git clone -q --no-checkout --separate-git-dir="$meta/db" -- "git@github.com:$repo.git" "$stage/notes" || exit 24
(
    cd "$stage/notes"
    git rev-parse --verify HEAD >/dev/null || exit 25
    git ls-tree -r HEAD >"$meta/tree-check"
    if grep -Eq '^(120000|160000) ' "$meta/tree-check"; then exit 26; fi
    rm "$meta/tree-check"
    # Shared storage drops executable bits. Keep Git modes in the index.
    git config --local core.fileMode false
    git checkout -q HEAD -- .
    git status --porcelain >"$meta/status-check"
    [[ ! -s "$meta/status-check" ]] || exit 27
    rm "$meta/status-check"
)
mv -nT -- "$stage/notes" "$dest"
[[ ! -d "$stage/notes" ]] || exit 23
