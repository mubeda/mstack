#!/bin/sh
# Regenerates config/settings.ini from the defaults and stages it.
set -eu
cd "$(dirname "$0")/.."
printf '[export]\nmode=slow\n' > config/settings.ini
git add config/settings.ini
echo "regenerated config/settings.ini"
