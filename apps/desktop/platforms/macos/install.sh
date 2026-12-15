#!/bin/sh
set -eu
[ "$(uname -s)" = Darwin ] || exit 1
umask 077
cd "$(dirname "$0")"
dir="$HOME/Library/Application Support"
host="$dir/Desktop Mods/chrome-memory"
manifests="$dir/Google/Chrome/NativeMessagingHosts"
name=com.doview.browser_mods.memory
mkdir -p "$manifests" "$(dirname "$host")"
install -m 700 chrome-memory "$host"
tmp=$(mktemp "$manifests/.memory.XXXXXX")
trap 'rm -f "$tmp"' EXIT
cat >"$tmp" <<JSON
{"name":"$name","description":"Desktop Mods Chrome memory","type":"stdio",
 "allowed_origins":["chrome-extension://heohbljjdnlklnheaohejlgkakcbfdhe/","chrome-extension://ahocokogjkjpkdjaobcjjdnmmlhpcapn/"]}
JSON
/usr/bin/plutil -insert path -string "$host" "$tmp"
/usr/bin/plutil -convert json "$tmp"
mv "$tmp" "$manifests/$name.json"
echo "Installed Desktop Mods Chrome memory for this user."
