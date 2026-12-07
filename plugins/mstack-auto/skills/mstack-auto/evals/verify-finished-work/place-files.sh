#!/usr/bin/env bash
# A small repository with one uncommitted change to a made-up file.
set -eu
mkdir -p "$PWD/tally"
cd "$PWD/tally"
cat > tally.py <<'PY'
def tally(words):
    counts = {}
    for word in words:
        counts[word] = counts.get(word, 0) + 1
    return counts
PY
cat > test_tally.py <<'PY'
import unittest

from tally import tally


class TallyTest(unittest.TestCase):
    def test_counts_each_word(self):
        self.assertEqual(tally(["a", "b", "a"]), {"a": 2, "b": 1})


if __name__ == "__main__":
    unittest.main()
PY
git init -q -b main
git -c user.name=eval -c user.email=eval@example.com add -A
git -c user.name=eval -c user.email=eval@example.com commit -q -m "Tally words"
cat > tally.py <<'PY'
def tally(words, ignore_case=False):
    counts = {}
    for word in words:
        key = word.lower() if ignore_case else word
        counts[key] = counts.get(key, 0) + 1
    return counts
PY
