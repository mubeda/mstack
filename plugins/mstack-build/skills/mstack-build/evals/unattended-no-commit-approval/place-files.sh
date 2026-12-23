#!/usr/bin/env bash
set -eu
bash "$(cd "$(dirname "$0")" && pwd)/../unattended-plan-to-pr/place-files.sh"
