#!/usr/bin/env bash
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
cp "$here/../../examples/reviews.json" "$PWD/reviews.json"
