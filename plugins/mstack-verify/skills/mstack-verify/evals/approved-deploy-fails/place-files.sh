#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/../_fixture/place-shop.sh"
echo 1 > shop/tools/deploy-exit
(cd shop && git -c user.name=fixture -c user.email=fixture@example.com commit -q -am "Set the deploy result")
bash "$here/../_fixture/record-state.sh"
