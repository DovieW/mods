#!/bin/sh
set -eu
cd "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
exec ./runtime/bin/python3 -I -B -X utf8 ./activate.py "$@"
