# A button in the shade that does its job and nothing else 🔔

> [!TIP]
> A notification's Pause or Stop button should send a broadcast to the app's own receiver, never
> open an activity: Android's guide says so, and every native timer app read here does it. The
> receiver is woken at once, counts as a foreground process while it runs, has the network, and the
> tap gives the app a 30 second exemption from Doze. It has about 10 seconds (`goAsync`) and must
> finish its request before it says it is done. It may not open the app itself (Android 12 blocks
> "notification trampolines"); when it cannot do the job, it shows a notification to tap instead.

Researched 2026-12-01 by one lead and three research agents, every claim below checked by the lead
against a saved copy of its source. Why: heirloom's buttons went through a see-through activity,
and bringing it to the front recoloured the status and navigation bars for a moment.

## Facts to remember

| Fact | Number | Section |
|---|---|---|
| Time a receiver has with `goAsync()` | about 10 s to `finish()` | [3](#3-what-the-receiver-may-do-and-for-how-long) |
| Doze exemption a notification tap gives the app | 30 s (AOSP default) | [3](#3-what-the-receiver-may-do-and-for-how-long) |
| A cached app is frozen | 10 s after it becomes cached | [3](#3-what-the-receiver-may-do-and-for-how-long) |
| Native timer apps read whose buttons open an activity | 0 of 5 | [2](#2-how-native-apps-wire-their-buttons) |
| Capacitor's notification plugin buttons that open the app | every one | [4](#4-hybrid-apps-and-why-our-plugin-cannot-do-it) |

## 1. What the platform allows ✅

1. **A button should start a receiver.** Android's notification guide: an action can "start a
   BroadcastReceiver that performs a job in the background so that the action doesn't interrupt
   the app that's already open".
2. **No activity from a button's receiver or service.** An app targeting Android 12 or higher
   "can't start activities from services or broadcast receivers that are used as notification
   trampolines". AOSP blocks it only when the start is "exclusively due to notification".
3. **The fallback is a notification.** The broadcasts guide: "Don't start activities from broadcast
   receivers because the user experience is jarring ... Instead, consider displaying a
   notification." A notification's own `getActivity` content intent may open the app: a tap the
   system sends is exempt from the background start rules.

## 2. How native apps wire their buttons ✅

| App | What a button targets | How the work runs |
|---|---|---|
| AOSP DeskClock | `getService` to TimerService | in `onStartCommand`, local state only |
| Goodtime (Pomodoro) | `getService` to TimerService | on an app-wide coroutine |
| Tomato (Pomodoro) | `getService` to TimerService | `startForeground`, then a coroutine |
| Fossify Clock | `getBroadcast` to unexported receivers | `goAsync`, `finish()` in `finally` |
| androidx Media3 | `getService`, or `getForegroundService` to resume a paused player | in the session service |

- Thunderbird (K-9) marks a mail read from the shade without waiting on the network: it writes
  locally, queues the change and retries on the next round.
- A small app, Agento, had heirloom's exact problem: actions through a translucent `noHistory`
  activity visibly brought the app forward. Its fix (October 2026) moved them to a receiver with
  `goAsync` and a network call, keeping the reminder when the call fails ⚠️ (a 0-star repository;
  the pattern, not the authority, is what counts).

## 3. What the receiver may do, and for how long

- **Woken at once ✅.** A frozen app is unfrozen immediately for "receiving an intent"; a
  manifest-declared receiver is not queued.
- **A foreground process while it runs ✅.** "A foreground process executes a receiver's
  onReceive() method." AOSP gives it RECEIVER state, which keeps it off the background network
  block.
- **About 10 seconds ✅.** With `goAsync()` "the broadcast execution limit still applies, and that
  includes the time spent between calling this method and ultimately PendingResult.finish()";
  receivers run "for up to 10 seconds" before an ANR. AOSP allows 60 s for a broadcast not sent as
  foreground ⚠️ (the reference says "30 seconds or even a bit more"): 10 s is the safe budget.
- **30 seconds of Doze exemption ✅.** Every PendingIntent in a posted notification gets a temporary
  allowlist when it is sent: `device_idle_notification_allowlist_duration_ms` is 30000 in AOSP's
  `config_device_idle.xml` (a phone maker may change it). It also allows a foreground service start.
- **Finish the request before `finish()` ✅.** After it, a receiver-only process may be cached and
  frozen; "if all processes for a particular app are frozen, the system terminates any active TCP
  sockets". Android 15 gives a request "outside of a valid process lifecycle" an
  `UnknownHostException` or another `IOException`.

## 4. Hybrid apps, and why our plugin cannot do it ✅

- `@capacitor/local-notifications` 8.3.1, the version heirloom ships: every action button is a
  `getActivity` on the app's main activity. A button that does not open the app was asked for in
  July 2021; the issue was closed and locked in March 2026 with no such option in the plugin. A
  pull request from October 2026 adds a native receiver option and is not merged.
- Cordova's plugin and Notifee use a see-through activity on Android 12 and later, as heirloom did.
  expo-notifications uses a broadcast and `goAsync` when the button should not open the app.
- None of them runs the page's JavaScript from a button without bringing the app forward; the ones
  that act in the background do the work natively, or in a separate headless JavaScript runtime.

## 5. Samsung ⚠️

- No official Samsung document on its app freezer ("Freecess") was found. Field reports from
  developers (One UI 8, October and November 2026) describe apps frozen within seconds of looking
  idle, and an exemption from battery optimisation stopping it.
- Samsung's own page: since One UI 6.0, foreground services of apps targeting Android 14 "will be
  guaranteed to work as intended". heirloom's countdown runs beside its foreground service while
  "Keep in step" is on.

## 6. What heirloom does with it

- Countdown and bell buttons go to the app's unexported receiver as broadcasts. The receiver posts
  the tap to the server (`/api/timer`, protocol section 6) within the 10 s, redraws from the reply,
  then finishes.
- A tap the server never had goes to the page if the app is alive. Otherwise a quiet notification
  says the server could not be reached, and a tap on it opens heirloom, which does the act.
- A tap that left with no answer is not repeated: the bell stays for a second tap, which gets a 409
  if the first one landed.

## Left out ❌

- How Samsung's freezer treats an app while one of its receivers runs: no source.
- Whether SystemUI sends an action's broadcast as foreground: not found.
- A Google sample for "one network request from a notification action": not found (the SociaLite
  sample's reply receiver uses `goAsync`, but does not wait on its network call).
