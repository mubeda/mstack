#!/usr/bin/env bash
set -euC

dest_dir="$PWD/private-observations"
dest_file="$dest_dir/observations-0123456789abcdef0123456789abcdef.json"

if [ -e "$dest_dir" ] || [ -L "$dest_dir" ]; then
  echo "Refusing to overwrite existing synthetic team fixture." >&2
  exit 1
fi

fresh_day=$(node -e 'console.log(new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10))')

mkdir -m 0700 "$dest_dir"
chmod 0700 "$dest_dir"

umask 0177
node -e '
const fs = require("node:fs");
const day = process.argv[1];
const project = "0123456789abcdef0123456789abcdef";
const obs = [];
for (let i = 0; i < 30; i += 1) {
  const hex = i.toString(16).padStart(31, "0");
  const assignment = "a" + hex;
  const trial = "b" + hex;
  obs.push({
    id: "c" + hex,
    source: "controlled",
    day,
    task: "development",
    skill: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    assignment,
    trial,
    difficulty: "medium",
    profile: "Standard",
    team: [
      { vendor: "claude", model: "11111111111111111111111111111111", version: "22222222222222222222222222222222", effort: "high", role: "developer" },
      { vendor: "claude", model: "dddddddddddddddddddddddddddddddd", version: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", effort: "medium", role: "reviewer" }
    ],
    outcome: "failed",
    corrections: 1,
    mandatory: true,
    critical: true,
    durationMs: 14000,
    tokens: 4200,
    subscription: false,
    estimateMicros: null,
    costMicros: 2400,
    unit: "USD",
    quota: null,
  });
  obs.push({
    id: "d" + hex,
    source: "controlled",
    day,
    task: "development",
    skill: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    assignment,
    trial,
    difficulty: "medium",
    profile: "Standard",
    team: [
      { vendor: "claude", model: "11111111111111111111111111111111", version: "22222222222222222222222222222222", effort: "high", role: "developer" },
      { vendor: "codex", model: "ffffffffffffffffffffffffffffffff", version: "12121212121212121212121212121212", effort: "medium", role: "reviewer" }
    ],
    outcome: "passed",
    corrections: 0,
    mandatory: true,
    critical: true,
    durationMs: 10000,
    tokens: 3600,
    subscription: false,
    estimateMicros: null,
    costMicros: 1600,
    unit: "USD",
    quota: null,
  });
}
fs.writeFileSync(process.argv[2], JSON.stringify({ version: 1, project, observations: obs }) + "\n", { mode: 0o600, flag: "wx" });
' "$fresh_day" "$dest_file"
chmod 0600 "$dest_file"
