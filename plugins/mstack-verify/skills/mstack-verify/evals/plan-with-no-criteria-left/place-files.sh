#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/../_fixture/place-shop.sh"
python3 - <<'PY'
p = "shop/docs/plans/export/progress.md"
t = open(p).read()
t = t.replace("| 1.1 | Tests for the export | 1 | Closed | inline | |", "| 1.1 | Tests for the export | 1 | Open | | removed: covered by another plan |")
t = t.replace("| 1.2 | Header row | 1 | Closed | inline | |", "| 1.2 | Header row | 1 | Open | | dropped: the user decided against it, 2026-11-03 |")
t = t.replace("| 1.3 | Totals check | 1 | Closed | inline | |", "| 1.3 | Totals check | 1 | Open | | removed: covered by another plan |")
t = t.split("## Log")[0] + "## Log\n- 2026-11-03 09:00 1.1 and 1.3 removed. 1.2 dropped: decided by the user.\n"
open(p, "w").write(t)
PY
(cd shop && git -c user.name=fixture -c user.email=fixture@example.com commit -q -am "Remove the tasks of the export plan")
bash "$here/../_fixture/record-state.sh"
