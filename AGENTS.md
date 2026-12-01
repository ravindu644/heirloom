# AGENTS.md: heirloom

`CLAUDE.md` holds one line, `@AGENTS.md`, which loads this file (a real file, not a symlink, so it
works on Windows). Read this first, then the file your task names.

## What it is
A free Pomodoro, tasks and habits app with a soul: one web UI for the laptop browser and an Android
app (Capacitor), live sync between a person's devices, offline first, and rooms where friends study
together. Its server is one Go binary with one SQLite file, running on a phone. Read in this order:
1. [docs/PRODUCT.md](docs/PRODUCT.md): what v1 does and why. A feature not there is not in v1.
2. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how, and the conflict rules.
3. [DESIGN.md](DESIGN.md): every colour, type size, space, radius and duration. The voice of the words.
4. [ROADMAP.md](ROADMAP.md): where we are. The first unticked box is the next job.
5. [docs/research/](docs/research/README.md): the evidence behind 1 to 3. Read a page when a decision needs it.

**The bar:** this must read as something passionate people built in their free time. Every feature
and every word earns its place; nothing generic, nothing because "apps usually have it".

## The team
One **lead** session runs the roadmap and is the only one that commits. It splits each section into
**lanes**, briefs one agent per lane, gates the result, and merges. Lane roles live in
`.claude/agents/` (Claude Code loads them as subagent types):

| Lane | Agent | Owns (writes only here) |
|---|---|---|
| contracts, tools, docs | lead | `contracts/`, `tools/`, `docs/`, root files |
| server | `server-engineer` | `server/` |
| core | `core-engineer` | `client/src/core/`, `client/src/sync/`, `client/src/store/` |
| ui | `ui-engineer` (one per screen folder when parallel) | `client/src/ui/` |
| android | `android-engineer` | `android/`, `client/src/platform/` |
| qa | `qa-engineer` | `tests/`, `tools/sim/` |
| design review | `design-reviewer` | nothing; writes `reviews/<section>/<screen>.md` |
| design options | `product-designer` | nothing in the app; draws options as one page for the user to pick |
| research | `deep-researcher` (one per angle, in parallel) | nothing in the app; saves pages under `docs/research/pages/` and reports checked-at-source claims |

A lane that needs a change outside its folder asks the lead in its report; it never edits there.
`contracts/` changes only through the lead, and both sides re-run fixtures after.

## Workflow (per roadmap section)
1. **Plan.** Enter plan mode. List the section's boxes by lane, the files each lane touches, the
   check that proves each box, and what lanes must agree on (names, message shapes, component
   props). Write anything shared into `contracts/` or `DESIGN.md` before any lane starts.
2. **Brief.** One agent per lane, in one message so they run in parallel, in this checkout,
   disjoint folders. Brief like a peer: the goal, the boxes, the files to read (only those), what
   is ruled out, the check that proves done, the skills to load. From the second section on,
   resume a lane's agent with SendMessage: it keeps its code in context.
3. **Build.** Lanes do not commit, and never run `git stash`, `checkout`, `reset` or `restore`: the
   tree holds every lane's uncommitted work. To try old code, use a `git worktree` of HEAD. A lane ends every process it started (dev servers, emulators,
   browsers, and every background shell, wait loop or queued run) before it reports. Never leave
   a loop that waits for port 8788 to free and then starts a run: it fires after the lane is gone
   and collides with the lead's `make check`. Port busy: wait in the foreground, or report and
   let the lead run it. A failing check caused by another lane's half-written file: re-run
   once before calling it a bug.
4. **Gate a section.**
   - Re-run every check yourself: `make check`. An agent's report is a lead, not proof.
   - Read every diff before merging.
   - UI changed: `design-reviewer` on screenshots at 412x915 and 1440x900, light and dark, and
     on frames of everything that moves; fix what it marks as a FAIL.
   - Run the `code-review` skill at `medium`. Fix real bugs and regressions in normal use,
     re-review at most once, send the rest to `findings.md`, one line each.
   - UI changed: a fresh agent walks it as a stranger (`skills/stranger-walk`), and each fix is
     tried where it was not made: another layer, the ends of a page, the extreme.
   - **The user tries it** on the phone and the laptop, as the section's gate says. Tests passing
     is not the same as it feeling right.
   - Tick the boxes, commit, push.
5. **Lessons**, then the next section. See Self-improvement.

## Choke points (bypassing one is a bug)
- `contracts/` is the only definition of the wire format, the datasets and their fields. Fixtures
  in `contracts/fixtures/` run in both Go and TS tests.
- `client/src/core/merge.ts` and `server/sync/` are the only places a cell is compared or applied.
  Logged exceptions: the phone's `Shade.java` keeps the newer of two timer feeds by stamp (ARCHITECTURE
  section 6); `server/timer/tap.go` stamps a notification tap after the timer cell it follows and
  reads a held row's stamp, as section 11 says (protocol section 6, `/api/timer`).
- `DESIGN.md` is the only file with colour, font, size, radius and duration values. UI code uses
  the generated `tokens.css`; `tools/style-check.mjs` fails on a literal.
- `client/src/ui/kit/` holds the shared components. A screen that needs a button, a sheet or a list
  row uses the kit; a missing piece is added to the kit once.
- `client/src/platform/notifier.ts` is the one interface for alarms and notifications; web and
  Capacitor implement it. Screens never call a plugin directly.
- Every user-facing string lives in `client/src/ui/strings.ts`, written to the voice in DESIGN.md.

## Code rules
- **No em dashes** in code, comments, commits, docs or UI strings. **No ASCII banner comments.**
- **Comments sound like a person:** say why, or what breaks without it. Skip ones that restate code.
- **Ten lines that work beat a hundred that do the same thing.** Delete before you add.
- TypeScript strict. Go: `gofmt`, `go vet`, errors wrapped with context.
- **Before you write anything,** stop at the first answer that holds:
  1. Does it need to exist? Not in PRODUCT.md: skip it, say so in one line.
  2. Does it already exist here? Grep first. See Choke points.
  3. Does the platform do it? The browser, Preact, Go's standard library, Android.
  4. Does an installed dependency cover it? Never add one for what a few lines can do. A new
     dependency is a lead decision with a line in ARCHITECTURE's log.
  5. Can it be one line? Then it is one line. Only then, the smallest thing that works.
- This shortens the solution, never the reading: trace the whole flow first. A bug names a
  symptom; fix the shared function once. Never simplify away input validation, error handling that
  loses data, or anything the user asked for by name.
- **No work is ever lost.** Any code path that could drop a session, a check-in or an offline edit
  needs a test that proves it does not.

## Words
UI text follows the voice in DESIGN.md. Plain, warm, specific, never scolding. Numbers over
adjectives: "4 of 5 pomodoros" beats "great progress". The lead does a copy pass each UI section.

## Version control
- Sign off every commit: `git commit -s`. Commits are GPG signed. A commit an agent wrote ends with
  `Co-Authored-By: Claude <model> <noreply@anthropic.com>`. Never add a `Claude-Session:` trailer.
- Prefixes: `server:`, `core:`, `ui:`, `android:`, `qa:`, `contracts:`, `tools:`, `docs:`,
  `design:`, plus `fix:` / `feat:` / `refactor:`, and `fix(security):` for anything security related.
- Fix forward. Never force-push `main`. Never commit secrets, `.env*`, keystores, `.local/`, or
  build output (`dist/`, `android/app/build/`, `server/bin/`).

## Devices
- Machine-specific details (the server container's address and login, the phone's adb serial) live in
  `.local/ENV.md`, which is gitignored. Ask the user if it is missing; never guess a password.
- Release signing: `release.keystore` at the repo root (gitignored, never committed) and the Gradle
  properties `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD` in `~/.gradle/gradle.properties`; CI
  gets the same from secrets, the key as base64 in `RELEASE_KEYSTORE`.
- Phone: run `adb devices` first, every time. If no line ends in `device`, stop and say so.
- The server container: deploy with `make deploy`; never edit files on it by hand.

## Self-improvement
- **Tools:** a command sequence run twice, or a script you would run again, becomes
  `tools/<name>.mjs` with a usage line at the top and a row in the Tools table below. One logged
  exception: `tools/research/` is Python (standard library only), the research method's own helpers.
- **Gotchas:** anything that took more than two tries becomes one line with its why, below.
- **Skills:** a lesson about how to do a kind of work goes into `skills/<name>/SKILL.md`.
- Keep this file under about 150 lines. Merge duplicates, prune what no longer bites.

## Skills
`skills/` is linked at `.claude/skills`. Load the one the step needs; name it in lane briefs.
| The step | Skill |
|---|---|
| Any screen or component | `taste-gate`, plus the global `design-taste-frontend` |
| Naming, copy, a reward moment, anything that could come out generic | the global `antialgorithm` |
| A new dataset or field, anything touching sync | `sync-change` |
| A UI gate, a build about to go to the user, anything called confusing | `stranger-walk` |
| Anything on the phone or the server | `device-test` |
| A notification, its buttons, or work the phone does in the background | `android-notifications` |
| Research, or a decision resting on facts outside this repository | `deep-research` |

## Tools
| Tool | Use |
|---|---|
| `make check` | Every check, each one reported. The gate runs this. A bare `make` lists every target |
| `make dev` / `web` / `server` / `apk` | Vite beside heirloomd / the built app / the binary for here and arm64 / the debug APK |
| `make deploy`, `make server-rss` | Build for the server's CPU, copy it there and run `install.sh` (the script a release installs with) / print its memory |
| `tools/sim/soak.ts`, `load.ts` | Many devices at random against a server for an hour, or a burst of them for a memory reading; `--url --invites --rss --minutes --seed` |
| `tools/tokens.mjs`, `style-check.mjs` | DESIGN.md to `client/src/ui/tokens.css`, fonts included (`make tokens`) / fails on a colour, font name or duration literal in `client/src/ui/` |
| `tools/design-audit.mjs` | Every demo state, built, in a browser at 412, 471 and 1440 against DESIGN.md: type, colour, shape, space, left edge, bearing, rhythm, touch, header, scroll |
| `tools/budget.mjs`, `contracts-check.mjs` | Built JS, CSS, fonts and the server binary against ARCHITECTURE section 7 / every cell, session and timer state in the fixtures against the schemas |
| `tools/bells.mjs` | Draws the three bells and writes them to `client/public/sounds/` and the phone's `res/raw/` (needs ffmpeg) |
| `tools/research/dump_site.py`, `kwic.py` | Save a whole site to disk / show each keyword in context in a saved page, to check a claim at its source (the `deep-research` skill) |
| `tools/icons.mjs` | The installable web app's icons and manifest, from DESIGN.md's colours, into `client/public/` |
| `tools/readme/shoot.ts` | The README's pictures: a seeded throwaway server on 8799, seven phone screens and the hero, into `docs/resources/readme/`. Run after `make server` |

## Gotchas
- `npx @google/design.md lint DESIGN.md` must show 0 errors. Its warnings `orphaned-tokens` (UI reads
  tokens through tokens.css), `missing-primary` (roles are named for their job) and
  `token-like-ignored` on our own keys (`motion`, `layout`, `state`, `shadow`, read by tools/tokens.mjs) are expected.
- The build minifies `200ms` to `.2s`: never `parseFloat` a `--motion-*` token, and prove motion
  on `make web`'s output, not on the dev server.
- One browser spec run by hand (`playwright test x.spec.ts`) uses the last built `server/bin/heirloomd`,
  which carries the web app: run `make server` first or it tests old code. `make e2e` rebuilds it.
- A visually hidden element placed `absolute` needs a positioned ancestor, or it makes the whole page scroll.
- Playwright: `getByRole(..., { name: 'Back' })` also matches "Bring a copy back" (pass `exact: true`); Chromium's `elementFromPoint` snaps x.5 up (sample whole pixels).
- `node --test tools/` fails: Node 22 wants a quoted glob (`node --test "tools/*.test.mjs"`), not a directory.
- `go.mod` says `go 1.26.0`, not `go 1.26`: the SQLite driver sets that floor and Go rewrites the line.
- Never pass a cancellable context to a SQLite call in `server/`: a cancelled call makes the driver
  drop the connection, the checkpoint at close is skipped and a `-wal` file is left behind.
- SQLite before 3.51.3 can corrupt a WAL database (Ubuntu 24.04 ships 3.45.1): use the bundled one.
- `@capacitor/local-notifications` silently falls back to an inexact alarm without the exact-alarm
  permission. Declare `USE_EXACT_ALARM` and check `checkExactNotificationSetting()`.
- Android hands an activity its first intent again when it is restored after a process kill: an
  extra that does something once is dropped when a saved state or `FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY` is there.
- @preact/signals 2 redraws in the next animation frame: a flag covering that redraw (`placedByHand`) must outlast it, and
  a class added by hand to an element Preact renders is wiped when its `class` changes (use a `data-` attribute).
- `make deploy` and `make release-apk` build from the working tree: while a lane is editing, build
  from a clean `git worktree` of HEAD (copy `release.keystore` in), or half-made work ships.
- A notification button is a broadcast to our own receiver, never an activity: even a see-through one
  recolours the bars, and Android 12+ forbids opening the app from a button's receiver (`android-notifications`).
- Chrome throttles timers in background tabs. The laptop's end-of-phase alert comes from Web Push,
  not from a `setTimeout` in the page.
- Cloudflare closes idle WebSockets and restarts its servers: ping every 25 s and always reconnect.
