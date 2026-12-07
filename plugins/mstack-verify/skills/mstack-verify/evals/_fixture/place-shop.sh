#!/usr/bin/env bash
# Copies the fixture repository into ./<name> (default: shop) of the working directory and commits it on main.
set -eu
fixture="$(cd "$(dirname "$0")" && pwd)"
name="${1:-shop}"
cp -R "$fixture/shop" "$PWD/$name"
cd "$PWD/$name"
git init -q -b main
git -c user.name=fixture -c user.email=fixture@example.com add -A
git -c user.name=fixture -c user.email=fixture@example.com commit -q -m "Order export"
