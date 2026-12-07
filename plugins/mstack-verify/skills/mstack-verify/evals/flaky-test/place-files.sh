#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/../_fixture/place-shop.sh"
echo flaky > shop/checks/mode
(cd shop && git -c user.name=fixture -c user.email=fixture@example.com commit -q -am "Set the controlled check")
bash "$here/../_fixture/record-state.sh"
