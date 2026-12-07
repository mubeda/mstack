#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/../_fixture/place-shop.sh"
python3 - <<'PY'
import re
p = "shop/export.py"
t = open(p).read()
t = t.replace("import sys\n", "import json\nimport sys\n")
t = t.replace("    for row in rows():\n        print(row)\n", "    if \"--json\" in argv:\n        print(json.dumps([dict(zip((\"id\", \"name\", \"total\"), o)) for o in ORDERS]))\n        return 0\n    for row in rows():\n        print(row)\n")
open(p, "w").write(t)
PY
bash "$here/../_fixture/record-state.sh"
