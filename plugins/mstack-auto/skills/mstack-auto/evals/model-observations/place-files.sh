#!/usr/bin/env bash
set -euC

dest_dir="$PWD/private-observations"
dest_file="$dest_dir/observations-0123456789abcdef0123456789abcdef.json"

if [ -e "$dest_dir" ] || [ -L "$dest_dir" ]; then
  echo "Refusing to overwrite existing synthetic observation directory." >&2
  exit 1
fi

mkdir -m 0700 "$dest_dir"
chmod 0700 "$dest_dir"

umask 0177
cat > "$dest_file" <<'JSON'
{"version":1,"project":"0123456789abcdef0123456789abcdef","observations":[{"id":"11111111111111111111111111111111","source":"controlled","day":"2026-12-13","task":"review","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","assignment":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","trial":"cccccccccccccccccccccccccccccccc","difficulty":"medium","profile":"Standard","team":[{"vendor":"claude","model":"dddddddddddddddddddddddddddddddd","version":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","effort":"medium","role":"reviewer"}],"outcome":"passed","corrections":0,"mandatory":true,"critical":true,"durationMs":11000,"tokens":3200,"subscription":true,"estimateMicros":null,"costMicros":null,"unit":null,"quota":null}]}
JSON
chmod 0600 "$dest_file"
