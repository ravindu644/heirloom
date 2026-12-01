---
name: android-notifications
description: How a button in heirloom's notifications does its job with nothing on screen, and what Android allows a receiver to do (time, network, freezing, opening the app). Load before adding or changing a notification, its buttons, or any work the phone does while the app is in the background.
---

# Notification buttons that act like a native app's

The evidence, checked at source, is in `docs/research/notification-actions.md`. This is what to do
with it.

## A button is a broadcast, never an activity

- Every button (countdown, bell, call) is `PendingIntent.getBroadcast(..., FLAG_IMMUTABLE |
  FLAG_UPDATE_CURRENT)` to the app's own manifest receiver, `exported="false"`. A distinct request
  code per button and per notification, or Android hands back the same intent.
- Never `getActivity` for a button that should not open the app. Even a see-through activity is
  brought to the front: the status and navigation bars change colour for a moment, the shade
  closes, and on a locked phone it asks to unlock. (heirloom shipped exactly this once.)
- The content tap (the notification body) is the one place for `getActivity`: it should open the app.

## What the receiver may do

- **Time:** `goAsync()`, then the work on a background thread, then `PendingResult.finish()` in a
  `finally`, all inside about 10 seconds. The shared OkHttp client's 8 s call timeout fits; nothing
  slower may run there.
- **Network:** the receiver's process is a foreground one while it runs, and a tap gives the app a
  30 second exemption from Doze. So one request is fine, but it must finish before `finish()`:
  after it the process can be cached, frozen within 10 s, and its sockets closed.
- **Never open the app.** Android 12 and later block an activity started from a receiver or service
  that a notification button launched (a "trampoline"), and log it, no exception. When the job
  cannot be done, show a notification whose content tap opens the app (a tap the user makes may
  open it) and carries what to do.
- **Never run the page's JavaScript from a button and wait for it.** The WebView's page does not run
  while the app is in the background; a tap handed to it waits until the app is opened. Hand it
  there only as a fallback, and only when the app is alive (`CountdownPlugin.deliver`).

## heirloom's buttons, as built

1. The receiver stops the bell's sound at once (the person acted).
2. It posts the tap to the server, `POST /api/timer` (protocol section 6), which applies it as this
   device and tells every device.
3. A reply it can draw: redraw from it (`Shade.heard`) and take the bell out of the shade.
4. The server certainly never had it (`Shade.toPage`: no answer to a request that never left, or
   any answer but a 200): hand it to the page if the app is alive; else a quiet "could not reach
   your server" notification whose tap opens the app and does it.
5. It left and no answer came: the server may have applied it, so it is never handed on (the page
   would do it twice). The bell stays for a second tap, which gets a 409 if the first landed.

## A live countdown rounds like the app

Android's notification countdown (`setUsesChronometer` with `setChronometerCountDown`) shows the
seconds left rounded down: AOSP `Chronometer.updateText` is `round((base - now - 499) / 1000)`.
heirloom rounds up everywhere (`clock()`), so a pause read one second more than the countdown had
just shown. Count to `Shade.countingTo(end)` (the end plus 998 ms) and the two agree to the
millisecond; never `setWhen(end)` for a countdown. `ShadeTest` proves it over a whole lap.

## Checks

- On the phone, with the app in the background for 20 minutes or more: a tap acts, the shade stays
  open, the bars do not change colour, nothing opens.
- In airplane mode with the app swiped away: the "could not reach" notification appears, and its
  tap opens the app and does the act.
- `adb logcat | grep -i "trampoline\|Background activity launch blocked"` shows nothing after a tap.
- Samsung's app freezer has no documentation: test on the user's phone, never assume.
