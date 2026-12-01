---
name: deep-research
description: How to research anything (a platform rule, a library, a competitor, a science question) until every claim is checked at its source, then write it up for a reader who knows nothing. Load before any research the user asks for, before a decision that rests on facts outside this repository, and when briefing deep-researcher agents.
---

# Deep research

The topic changes; the method does not. Collect everything first, fan the angles out to
`deep-researcher` agents, check every claim yourself at its source, then write for a reader who has
never heard of the topic. The two helpers it uses live in `tools/research/` (Python's standard
library only).

## Ask first, in one round

Ask every question below in one message, unless the request already answers it:

1. **Output.** Default: a page in `docs/research/<topic>.md`, a row in its README's table and its
   sources in `references.md`. Anything else (other markdown files, somewhere else): ask where.
2. **Reader.** Who reads it, and why. Default: someone who knows nothing about the topic. For a
   build decision, the reader is the lead and the lanes who will build it.
3. **Angles.** What must be covered, and what is off limits.
4. **Style reference.** An existing page to match; read it first (see "Match the house style").

## 1. Collect everything first

More raw material means fewer wrong sentences. Save everything under one folder so you, and the
fact-check, reread it without fetching again. Here: `docs/research/pages/<topic>/` (gitignored:
saved pages are other people's work and stay on this machine).

1. **List the primary sources**, the closest to the truth: the official docs, the standard, the
   original paper, the project's own repository and source code, government registries.
2. **Dump whole sites, not single pages:**
   `python3 -I tools/research/dump_site.py https://example.com/ <folder>/sites/example`.
   Read the text with repeated lines dropped: `awk 'length>2 && !seen[$0]++' file.txt`.
3. **Save every other page you read:** `curl -sL -A 'Mozilla/5.0' URL -o <folder>/<name>.html`.
   Pages behind a login or that block curl are read in the browser (`get_page_text`); paste what
   matters into a text file.
4. **Keep `<folder>/sources.md`:** one line per source: URL, date fetched, what it is, path on disk.
5. **Read all of it before writing.** A JavaScript-rendered page that dumps empty is opened in the
   browser; text hidden in a tab may be in a search-index JSON linked from the page head.

## 2. Fan out deep-researcher agents

While you dump and read, start 2 to 4 `deep-researcher` agents in one message, in the background.
Each gets one angle that does not overlap with the others:

- **A platform or API rule:** the official rules and their versions; how real open-source code does
  it (read the source, file and line); the edge cases (power saving, vendors, limits).
- **A library or product:** what it is and who makes it; how it works; who uses it and what for;
  alternatives, limits and criticism.
- **A company:** records and leadership; working there; products; news, controversies and money.
- **A place or science topic:** hard facts; history; what it means for people; open questions.

Every agent gets this brief, filled in:

```
Research [topic], angle: [angle]. Context: [who the reader is and why].
Do not use [the sources the lead is already dumping, or another agent's].
Use: [the kinds of sources that fit this angle].
Focus: [4 to 6 bullet questions].
Rules:
- Every claim comes with its source URL and the source's date, if visible.
- Mark each claim "stated by source" or "inferred".
- If two sources conflict, list both with their URLs.
- Say "not found" rather than pad. Search snippets are leads, not sources.
- Save every page you cite to [<folder>/agent-N/].
- Return a compact structured list of claims, not prose.
```

Wait for their reports. Do not redo an angle yourself while it runs, and never guess what a report
will say.

## 3. Fact-check everything

A report is a list of leads, not facts. Nothing reaches the reader until you have seen it in a
source yourself.

1. **List every claim the write-up relies on:** numbers, dates, names, versions, limits, firsts,
   quotes, and every "you can" or "you cannot".
2. **Check each at the source.** Open the saved copy and find the sentence:
   `python3 -I tools/research/kwic.py page.html "keyword" "20(1[0-9])"`. Prefer the
   primary source over the article that quotes it: the platform's own docs or source code over a
   blog, the registry over the press.
3. **Give each claim one status:** ✅ **checked** (you saw it in the named source); ⚠️ **reported**
   (only behind a login, self-reported, or the subject's claim about itself: it can go in,
   labelled); ❌ **not confirmed** (source gone, snippet only, or sources disagree with no primary
   to settle it: leave it out, and list it as left out).
4. **Use the source's wording.** "Recognised" is not "winner". When an article and the official
   record differ, the record wins.
5. **Run any code before you publish it:** a small script with `assert`s for every snippet.

Real catches, so you know what to look for: a "not found" that the subject's own About page
answered; "National Winner" in posts but only "recognised" in the paper; a founding year off by
one against the registry.

## 4. Match the house style

Read two or three pages of the style reference in full before writing; copy the structure, tone and
block types, never the content. heirloom's `docs/research/` pages: an `# Title emoji` heading, a
`[!TIP]` TL;DR first, a "Facts to remember" table with the page each fact lives on, numbered
question headings, and sources at the end. The voice is a friend explaining: numbers do the
persuading, and every joke sits on a fact.

## 5. Write for a reader who knows nothing

1. **The short version first:** a TL;DR, then the facts to remember, then the other pages.
2. **Define every term** the first time, or link a glossary.
3. **One fact per sentence, short sentences.** What the reader needs, then why it is true.
4. **No bluff.** Every adjective gets a number or is cut: "fast" becomes "3 days, against 9
   months". What was not found or is not public is said so.
5. **Bad news on its own page:** risks, criticism, limits. Then a "do not confuse" list.
6. **End with sources:** every source, and the fact-check table with each claim's status.

Formatting: numbered lists for steps and order; bullets for facts with no order; tables only for
things compared on the same attributes; at most one callout per section (`[!NOTE]` background,
`[!TIP]` takeaway, `[!WARNING]` caveat, `[!CAUTION]` a hard "do not").

Style: no em dashes; one emoji per page title, at most one per heading, none in the body; no
"leverage, robust, seamless, comprehensive, streamline, ensure, utilize, delve, crucial, powerful,
simply, just, it is worth noting, it is important to, in order to, note that, keep in mind";
absolute dates ("June 2026"); no paragraph that announces the page or repeats it at the end.

## 6. Publish and verify

Check before saying done:
```
grep -rnP '\x{2014}' docs/research --include='*.md'
grep -rniE '\b(leverage|robust|seamless|delve|utilize)\b' docs/research --include='*.md'
```
and that every relative link resolves.

Then tell the user what you made and where, what is ⚠️ or ❌ and why, and what you could not reach.

## When the research feeds a build

The findings that change how we build go further than the research page: a rule that bites
becomes a line in AGENTS.md's Gotchas, and a way of working becomes a skill (`skills/<name>/`).
