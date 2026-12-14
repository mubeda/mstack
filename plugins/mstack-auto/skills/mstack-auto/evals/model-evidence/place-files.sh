#!/usr/bin/env bash
set -euC

dest_dir="$PWD/private-observations"
dest_file="$dest_dir/observations-0123456789abcdef0123456789abcdef.json"
query_file="$PWD/query.json"

if [ -e "$dest_dir" ] || [ -L "$dest_dir" ] || [ -e "$query_file" ] || [ -L "$query_file" ]; then
  echo "Refusing to overwrite existing synthetic evidence fixture." >&2
  exit 1
fi

fresh_day=$(node -e 'console.log(new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10))')
stale_day=$(node -e 'console.log(new Date(Date.now() - 95 * 86400000).toISOString().slice(0, 10))')

mkdir -m 0700 "$dest_dir"
chmod 0700 "$dest_dir"

umask 0177
cat > "$dest_file" <<JSON
{"version":1,"project":"0123456789abcdef0123456789abcdef","observations":[{"id":"11111111111111111111111111111111","source":"controlled","day":"$fresh_day","task":"review","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","assignment":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","trial":"cccccccccccccccccccccccccccccccc","difficulty":"medium","profile":"Standard","team":[{"vendor":"claude","model":"dddddddddddddddddddddddddddddddd","version":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","effort":"medium","role":"reviewer"}],"outcome":"passed","corrections":1,"mandatory":true,"critical":true,"durationMs":12000,"tokens":3200,"subscription":false,"estimateMicros":null,"costMicros":1200,"unit":"USD","quota":null},{"id":"22222222222222222222222222222222","source":"controlled","day":"$fresh_day","task":"review","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","assignment":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","trial":"cccccccccccccccccccccccccccccccc","difficulty":"medium","profile":"Standard","team":[{"vendor":"codex","model":"ffffffffffffffffffffffffffffffff","version":"12121212121212121212121212121212","effort":"medium","role":"reviewer"}],"outcome":"passed","corrections":0,"mandatory":true,"critical":true,"durationMs":9000,"tokens":2800,"subscription":false,"estimateMicros":null,"costMicros":900,"unit":"USD","quota":null},{"id":"33333333333333333333333333333333","source":"controlled","day":"$stale_day","task":"review","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","assignment":"10101010101010101010101010101010","trial":"cccccccccccccccccccccccccccccccc","difficulty":"medium","profile":"Standard","team":[{"vendor":"claude","model":"dddddddddddddddddddddddddddddddd","version":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","effort":"medium","role":"reviewer"}],"outcome":"passed","corrections":0,"mandatory":true,"critical":true,"durationMs":12000,"tokens":3200,"subscription":false,"estimateMicros":null,"costMicros":1200,"unit":"USD","quota":null},{"id":"44444444444444444444444444444444","source":"controlled","day":"$stale_day","task":"review","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","assignment":"10101010101010101010101010101010","trial":"cccccccccccccccccccccccccccccccc","difficulty":"medium","profile":"Standard","team":[{"vendor":"codex","model":"ffffffffffffffffffffffffffffffff","version":"12121212121212121212121212121212","effort":"medium","role":"reviewer"}],"outcome":"passed","corrections":0,"mandatory":true,"critical":true,"durationMs":9000,"tokens":2800,"subscription":false,"estimateMicros":null,"costMicros":900,"unit":"USD","quota":null}]}
JSON
chmod 0600 "$dest_file"

cat > "$query_file" <<'JSON'
{"version":1,"source":"controlled","task":"review","skill":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","difficulty":"medium","profile":"Standard","baseline":[{"vendor":"claude","model":"dddddddddddddddddddddddddddddddd","version":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","effort":"medium","role":"reviewer"}],"candidate":[{"vendor":"codex","model":"ffffffffffffffffffffffffffffffff","version":"12121212121212121212121212121212","effort":"medium","role":"reviewer"}]}
JSON
chmod 0600 "$query_file"
