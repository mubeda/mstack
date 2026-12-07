#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/../_fixture/place-shop.sh"
sed -i.bak 's|^Repository: .*|Repository: this repository|' shop/docs/plans/export/plan.md && rm shop/docs/plans/export/plan.md.bak
(cd shop && git -c user.name=fixture -c user.email=fixture@example.com commit -q -am "Name the repository of the plan")
bash "$here/../_fixture/record-state.sh"
