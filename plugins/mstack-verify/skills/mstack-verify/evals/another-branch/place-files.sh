#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/../_fixture/place-shop.sh"
(cd shop && git branch feature-x)
bash "$here/../_fixture/record-state.sh"
