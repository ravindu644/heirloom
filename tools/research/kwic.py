#!/usr/bin/env python3
"""Keyword-in-context: strip an HTML file to text and print ~130 chars around each match.

Used to fact-check claims against a source page without reading the whole thing.

  curl -sL -A 'Mozilla/5.0' URL -o page.html
  python3 -I tools/research/kwic.py page.html "goAsync" "10 seconds" "20(1[0-9])"

Each keyword is a case-insensitive regex. Max 3 hits per keyword, duplicates dropped.
"""
import html
import re
import sys


def text_of(path):
    t = open(path, errors="replace").read()
    t = re.sub(r"<script.*?</script>|<style.*?</style>", "", t, flags=re.S)
    t = html.unescape(re.sub(r"<[^>]+>", " ", t))
    return re.sub(r"\s+", " ", t)


def kwic(text, keywords, width=130, per_kw=3):
    seen = []
    for kw in keywords:
        for m in list(re.finditer(kw, text, re.I))[:per_kw]:
            s = text[max(0, m.start() - width):m.end() + width]
            if s not in seen:
                seen.append(s)
    return seen


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    for snippet in kwic(text_of(sys.argv[1]), sys.argv[2:]):
        print("-", snippet)
