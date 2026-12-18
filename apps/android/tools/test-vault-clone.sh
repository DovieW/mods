#!/usr/bin/env bash
# Host-only Git integration. No network, user Git configuration or real vaults.
set -euo pipefail
script=$(cat "$(dirname "$0")/../app/src/main/res/raw/vault_clone.sh")
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export HOME="$tmp" PREFIX="$tmp" OBSIDIAN_DIR_PATH="$tmp/shared"
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL="$tmp/.gitconfig" GIT_ALLOW_PROTOCOL=file
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE XDG_STATE_HOME
mkdir -p "$tmp/team" "$OBSIDIAN_DIR_PATH"
git config --global user.email test@example.invalid
git config --global user.name Test
git config --global url."file://$tmp/".insteadOf git@github.com:
git init -q -b main "$tmp/seed"
echo test > "$tmp/seed/note.md"
chmod +x "$tmp/seed/note.md"
git -C "$tmp/seed" add .
git -C "$tmp/seed" commit -qm initial
git clone -q --bare "$tmp/seed" "$tmp/team/notes.git"
clone() {
    bash -c "$script" mods-clone "$1" "$2" "$OBSIDIAN_DIR_PATH"
}
reject() {
    local rc=0
    clone "$2" "$3" 2> "$tmp/expected-error" || rc=$?
    [[ $rc == "$1" ]] || { echo "Expected $1, received $rc"; exit 1; }
}
reject 20 team/notes '../outside'
reject 20 'team/notes;true' Test
( flock -x 8; reject 22 team/notes Locked ) 8>"$HOME/sync-vaults.flock"
reject 24 team/missing Missing
git init -q --bare "$tmp/team/empty.git"
reject 25 team/empty Empty
ln -s / "$tmp/seed/link"
git -C "$tmp/seed" add link
git -C "$tmp/seed" commit -qm link
git clone -q --bare "$tmp/seed" "$tmp/team/links.git"
reject 26 team/links Links
# Simulate an interrupted checkout after the private database was created.
mkdir "$tmp/bin"
cat > "$tmp/bin/git" <<'GIT'
#!/usr/bin/env bash
if [[ $1 == checkout ]]; then
    [[ -n ${DROP_MODE:-} ]] || exit 130
    "$REAL_GIT" "$@" || exit $?
    chmod -x note.md
    if [[ $DROP_MODE == edit ]]; then echo modified >> note.md; fi
    exit 0
fi
exec "$REAL_GIT" "$@"
GIT
chmod +x "$tmp/bin/git"
export REAL_GIT=$(command -v git)
PATH="$tmp/bin:$PATH" reject 130 team/notes Interrupted
DROP_MODE=edit PATH="$tmp/bin:$PATH" reject 27 team/notes Changed
[[ -z $(ls -A "$OBSIDIAN_DIR_PATH") && -z $(ls -A "$HOME/.local/share/android-mods/vaults") ]]
name="Test's Notes"
DROP_MODE=yes PATH="$tmp/bin:$PATH" clone team/notes "$name"
vault="$OBSIDIAN_DIR_PATH/$name"
[[ -f "$vault/.git" && "$(cat "$vault/note.md")" == test ]]
[[ $(git -C "$vault" rev-parse --absolute-git-dir) == "$HOME"/.local/share/android-mods/vaults/* ]]
[[ -z $(git -C "$vault" status --porcelain) ]]
[[ ! -x "$vault/note.md" && $(git -C "$vault" ls-files -s note.md) == "100755 "* ]]
[[ $(git -C "$vault" config --local core.fileMode) == false ]]
echo edited > "$vault/note.md"
reject 23 team/notes "$name"
[[ $(cat "$vault/note.md") == edited ]]
mkdir "$OBSIDIAN_DIR_PATH/Existing"
reject 23 team/notes Existing
ln -s "$tmp/missing" "$OBSIDIAN_DIR_PATH/Dangling"
reject 23 team/notes Dangling

sync_script=$(cat "$(dirname "$0")/../app/src/main/res/raw/vault_sync.sh")
sync_one() {
    bash -c "$sync_script" mods-sync "$name" "$OBSIDIAN_DIR_PATH"
}
echo 'echo "$1" > "$HOME/ran"' > "$tmp/sync-vaults.sh"
git -C "$vault" add note.md
rc=0
sync_one || rc=$?
[[ $rc == 28 && ! -e "$HOME/ran" ]]
git -C "$vault" restore --staged note.md
db=$(git -C "$vault" rev-parse --absolute-git-dir)
touch "$db/MERGE_HEAD"
rc=0
sync_one || rc=$?
[[ $rc == 28 && ! -e "$HOME/ran" ]]
rm "$db/MERGE_HEAD"
sync_one
[[ $(cat "$HOME/ran") == "$name" ]]
echo "Vault clone and sync checks passed"
