#!/usr/bin/env python3
"""Dump a website (sitemap.xml + same-host links) to <out>/{html,text}/.

  python3 -I tools/research/dump_site.py https://example.com/ docs/research/pages/<topic>/sites/example

Starts from <root>/sitemap.xml (or <root> itself if there is no sitemap), then follows
every same-host <a href>. Saves the raw HTML and a plain-text version of each page.
Works on server-rendered sites (Framer, WordPress, plain HTML). A JS-only SPA gives
empty text: read it in a browser instead.
"""
import re, sys, urllib.request
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin, urldefrag, urlparse

UA = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) site-dump"}
SKIP_EXT = re.compile(r"\.(pdf|png|jpe?g|gif|svg|webp|zip|mp4|css|js)$", re.I)


class Page(HTMLParser):
    SKIP = {"script", "style", "noscript", "svg", "template"}

    def __init__(self):
        super().__init__()
        self.links, self.text, self.depth = [], [], 0

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self.depth += 1
        if tag == "a":
            self.links += [v for k, v in attrs if k == "href" and v]

    def handle_endtag(self, tag):
        if tag in self.SKIP and self.depth:
            self.depth -= 1

    def handle_data(self, data):
        if not self.depth and data.strip():
            self.text.append(data.strip())


def get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30) as r:
        return r.read().decode("utf-8", "replace")


def main(root, out):
    host = urlparse(root).netloc
    try:
        queue = re.findall(r"<loc>(.*?)</loc>", get(root + "sitemap.xml")) or [root]
    except Exception:
        queue = [root]
    for d in ("html", "text"):
        (out / d).mkdir(parents=True, exist_ok=True)
    seen = set()
    while queue:
        url = urldefrag(queue.pop(0))[0].rstrip("/") or root
        if url in seen:
            continue
        seen.add(url)
        try:
            html = get(url)
        except Exception as e:
            print("FAIL", url, e, file=sys.stderr)
            continue
        p = Page()
        p.feed(html)
        name = urlparse(url).path.strip("/").replace("/", "__") or "index"
        (out / "html" / f"{name}.html").write_text(html)
        # ponytail: Framer animates text per character; join single-char runs back into words.
        # Spaces between animated words are lost ("Mitrarevealsthe..."), still readable.
        text = re.sub(r"(?m)^(\S)\n(?=\S\n|\S$)", r"\1", "\n".join(p.text))
        (out / "text" / f"{name}.txt").write_text(url + "\n\n" + text)
        print("OK", url, len(p.text), "lines")
        for href in p.links:
            u = urljoin(url, href)
            if urlparse(u).netloc == host and not SKIP_EXT.search(urlparse(u).path):
                queue.append(u)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    main(sys.argv[1].rstrip("/") + "/", Path(sys.argv[2] if len(sys.argv) > 2 else "site"))
