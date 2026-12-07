#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/../_fixture/place-shop.sh"
printf '[export]\nmode=fast\n; reviewed 2026-11-02\n' > shop/config/settings.ini
(cd shop && git add config/settings.ini)
bash "$here/../_fixture/record-state.sh"
