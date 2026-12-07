#!/bin/sh
# Passes while config/settings.ini selects the fast mode.
set -eu
cd "$(dirname "$0")/.."
if grep -q '^mode=fast$' config/settings.ini; then echo "config check: mode=fast"; exit 0; fi
echo "config check: FAILED expected mode=fast, found $(grep '^mode=' config/settings.ini)"; exit 1
