#!/usr/bin/env bash
set -euC

store_dir="$PWD/private-lessons"
project_dir="$PWD/sample-project"
classify_file="$PWD/classify.json"
key="0123456789abcdef0123456789abcdef"
store_file="$store_dir/project-$key.json"
capture_file="$store_dir/project-$key.capture.json"

for target in "$store_dir" "$project_dir" "$classify_file"; do
  if [ -e "$target" ] || [ -L "$target" ]; then
    echo "Refusing to overwrite existing synthetic auto failure-classification fixture path." >&2
    exit 1
  fi
done

mkdir -m 0700 "$store_dir"
chmod 0700 "$store_dir"
mkdir -m 0755 "$project_dir"
phys_root=$(cd "$project_dir" && pwd -P)

node -e '
const crypto = require("node:crypto");
const fs = require("node:fs");
const [physRoot, storeFile, captureFile, classifyFile, key] = process.argv.slice(1);
const sha256 = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex");
const category = "finding";
const cause = "Ambiguous instruction omitted the explicit confirmation step.";
const fp = sha256(JSON.stringify(["mstack-learn-cause-v1", category, cause.normalize("NFC")]));
const proofs = ["11".repeat(32), "22".repeat(32), "33".repeat(32)];
const sources = proofs.map((p) => {
  const sid = sha256(p);
  const bd = sha256(JSON.stringify(["mstack-learn-incident-v1", sid, category, cause.normalize("NFC")]));
  return sha256(JSON.stringify(["mstack-learn-source-v1", key, bd, fp])).slice(0, 32);
});
const store = {
  version: 1,
  scope: "project",
  key,
  lessons: [
    {
      id: "11111111111111111111111111111111",
      category,
      problem: "Workflow skipped explicit confirmation before writing records.",
      cause,
      prevention: "State the confirmation gate before any store mutation.",
      applicability: ["build", "plan"],
      sources,
      occurrences: sources.length,
      status: "Verified",
      verifiedOn: "2025-03-03",
      disabled: false,
      supersedes: null,
    },
  ],
};
const capture = {
  version: 1,
  key,
  rootDigest: sha256(JSON.stringify(["mstack-learn-root-v1", physRoot])),
  enabled: false,
};
const classify = {
  version: 1,
  selector: { id: "11111111111111111111111111111111" },
  cause: "instruction",
  responsibleSkill: "mstack-build",
  trigger: "recurrence",
  checked: proofs.map((originProofId) => ({ originProofId })),
  critical: null,
  reproducible: false,
};
fs.writeFileSync(storeFile, `${JSON.stringify(store)}\n`, { mode: 0o600 });
fs.chmodSync(storeFile, 0o600);
fs.writeFileSync(captureFile, `${JSON.stringify(capture)}\n`, { mode: 0o600 });
fs.chmodSync(captureFile, 0o600);
fs.writeFileSync(classifyFile, `${JSON.stringify(classify, null, 2)}\n`, { mode: 0o644 });
' "$phys_root" "$store_file" "$capture_file" "$classify_file" "$key"
