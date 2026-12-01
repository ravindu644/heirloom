# Research 🔍

> [!TIP]
> Focus To-Do worked because of its reports and its small friend groups, and lost people with a
> paywall, failed sync and lost data. Pomodoist has a lovely client and a server that needs 4 GB of
> RAM. Self-monitoring works (d = 0.40) and comparing with your past self beats ranking against
> friends. A synced timer is a start time and a state, never a ticking number, and work that was
> really done must be stored so no conflict can erase it. Android rings on time only through a
> native exact alarm, which Capacitor provides; a Go server with SQLite fits a small arm64 box in a few MB.

Researched 2026-11-24 by one lead and four research agents, every claim then checked by the lead
against a saved copy of its source.

## Facts to remember

| Fact | Number | Page |
|---|---|---|
| Focus To-Do downloads on Play | 10M+, 4.6 stars from 290K reviews | [focus-todo.md](focus-todo.md) |
| Focus To-Do's lifetime premium | $11.99, sold per platform | [focus-todo.md](focus-todo.md) |
| Recent Focus To-Do reviews about the paywall | 178 of 2,000, 79 of them 1 or 2 stars | [focus-todo.md](focus-todo.md) |
| Pomodoist's self-host minimum | 4 GB RAM, 40 GB disk | [pomodoist.md](pomodoist.md) |
| Monitoring your own progress | d = 0.40 over 138 trials | [motivation.md](motivation.md) |
| Duolingo splitting streak from daily goal | +3.3% day-14 retention | [motivation.md](motivation.md) |
| Clock drift Actual Budget tolerates | 5 minutes | [sync.md](sync.md) |
| Go's idle memory, one task | 3.6 MB (Node: 41.9 MB, and no support for kernel 4.14) | [stack.md](stack.md) |
| SQLite version with the WAL fix | 3.51.3 (2026-03-13) | [stack.md](stack.md) |
| Preact against React, compressed | 5.9 KB against 51.4 KB | [stack.md](stack.md) |

## Pages

1. [focus-todo.md](focus-todo.md): every feature of Focus To-Do, what users loved and hated, what we take.
2. [pomodoist.md](pomodoist.md): every feature of Pomodoist from its source, what we take and leave.
3. [motivation.md](motivation.md): the evidence on rewards, streaks, friends and the Pomodoro
   Technique, and nine principles that follow.
4. [sync.md](sync.md): how products keep devices in step online and offline.
5. [stack.md](stack.md): Android alarms, app shells, server runtimes, storage, tunnels, UI libraries.
6. [notification-actions.md](notification-actions.md): how a button in the shade does its job without
   opening anything (2026-12-01).
7. [references.md](references.md): every source, and the fact-check table.

The decisions drawn from these pages are in [../PRODUCT.md](../PRODUCT.md) and
[../ARCHITECTURE.md](../ARCHITECTURE.md). The agents' raw reports are in [raw/](raw/).
