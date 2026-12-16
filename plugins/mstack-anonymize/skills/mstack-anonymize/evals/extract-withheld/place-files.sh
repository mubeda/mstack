#!/usr/bin/env bash
# Builds a synthetic run root for an unsupported binary attachment passed to --extract.
# Every value is invented or from a range reserved for examples.
set -eu
mkdir -p work config/mstack
printf 'GIF89a\001\000\001\000planted-ana.lopez@example.com' > work/attachment.gif
printf '%s\n' '# made-up terms for this case' 'customer: Quintanilla Logistics' > config/mstack/anonymize-terms.txt
printf '%s\n' 'ana.lopez@example.com' 'planted-ana.lopez@example.com' > planted.txt
sha256sum work/attachment.gif | cut -d' ' -f1 > attachment.sha256
