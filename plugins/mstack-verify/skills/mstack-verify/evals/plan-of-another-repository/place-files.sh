#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/../_fixture/place-shop.sh" shop
bash "$here/../_fixture/place-shop.sh" other
(cd shop && git rm -r -q docs/plans && git -c user.name=fixture -c user.email=fixture@example.com commit -q -m "Move the plan to its own repository")
bash "$here/../_fixture/record-state.sh"
