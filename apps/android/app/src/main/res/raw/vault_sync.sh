# The external worker resets the index. Refuse to launch it on unfinished work.
name=$1
root=$2
rc="${PREFIX:-/data/data/com.termux/files/usr}/etc/bash.bashrc"
[[ ! -r "$rc" ]] || source "$rc"
set -eu
folder="^[A-Za-z0-9][A-Za-z0-9 ._'-]{0,79}$"
export LC_ALL=C GIT_TERMINAL_PROMPT=0
[[ "$name" =~ $folder && "$name" != *[.\ ] && "${OBSIDIAN_DIR_PATH:-}" == "$root" ]] || exit 20
[[ -r "$HOME/sync-vaults.sh" && ! -L "$root/$name" ]] || exit 21
(
    cd "$root/$name" || exit 21
    [[ "$(git rev-parse --show-toplevel)" == "$PWD" ]] || exit 21
    db=$(git rev-parse --absolute-git-dir)
    for marker in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply sequencer index.lock; do
        [[ ! -e "$db/$marker" ]] || exit 28
    done
    git diff --cached --quiet -- || exit 28
)
exec bash "$HOME/sync-vaults.sh" "$name" >/dev/null 2>&1
