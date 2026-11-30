// The browser's Notifier: the bell, and a notification when the tab is out of sight.
//
// What a page cannot do: ring from a closed tab, or from a laptop asleep. A hidden tab's timers are
// throttled too (Chrome lets one fire up to a minute late after five minutes hidden, and pauses
// timers while the machine sleeps). So one timer per plan, set from outside any timer callback so
// Chrome does not count it as a chain and throttle it harder, a fresh look whenever the tab comes
// back into view, and a lateness cut-off. The server's Web Push covers the closed tab and the
// sleeping one; push.ts keeps this browser subscribed.
//
// Who rings, push or page, so that a bell is never rung twice nor missed (the worker posts `rang`
// to every open window and shows the notification only when no window of the app is visible):
// - Visible: the page's timer is on time. It rings the bell; the worker shows nothing. If the push
//   comes first, `rang` arrives with nothing shown, and the page rings then. One bell.
// - Hidden, tab open: whichever is first. The worker's notification and the page's own share the
//   tag heirloom-ring, so one replaces the other quietly. `rang` with a notification shown forgets
//   the plan, so the throttled timer that fires later stays quiet.
// - Tab closed: the worker's notification alone.
// - Laptop asleep: nothing can ring. On waking, a push less than 60 s old (its TTL) is shown; the
//   page rings by itself if it looks first and the bell is under LATE_MS old.

import { FOLLOWS, MOMENT_MS, isPaused } from './notifier.ts';
import type { Sound } from '../sync/settings.ts';
import type { Call, Notifier, Ring } from './notifier.ts';
import { createPush } from './push.ts';
import { upcoming } from './reminders.ts';
import type { Reminder } from './reminders.ts';
import type { PushEnv } from './push.ts';
import { createBell } from './sound.ts';
import type { Bell } from './sound.ts';
/** A ring this late is still worth hearing: past it, the person has moved on. Covers the throttle. */
export const LATE_MS = 2 * 60_000;
/** A habit reminder this late is still worth showing. */
export const REMIND_LATE_MS = 60 * 60_000;
/** A called lap starts only within its first minute (protocol section 15). */
const CALL_MINUTE_MS = 60_000;

/** The parts of `Notification` used here, so a test can hand in its own. */
export interface NotificationApi {
  readonly permission: NotificationPermission;
  requestPermission(): Promise<NotificationPermission>;
  new (title: string, options?: NotificationOptions): unknown;
}

export interface WebEnv {
  now(): number;
  schedule(run: () => void, ms: number): () => void;
  hidden(): boolean;
  /** Runs `look` each time the page comes back into view. */
  onShow(look: () => void): void;
  bell(): void;
  /** The bell `bell()` rings from now on: settings.sound, from keep(). */
  choose?(sound: Sound): void;
  /** Plays one of the bells once, from Settings. */
  preview?(sound: Sound): void;
  /** Missing where the browser has no notifications. */
  Notification?: NotificationApi;
  /** Takes the service worker's notifications with this tag out of the system's list. */
  closeShown?(tag: string): void;
  /** Web Push, where the page has a service worker and a server to ask. */
  push?: PushEnv & {
    /** Runs `hear` with each message from the service worker. */
    onMessage(hear: (data: unknown) => void): void;
  };
}

/** The service worker's word that a push rang this run's end. `shown`: whether it showed the notification. */
interface Rang {
  t: 'rang';
  run: string;
  at: number;
  shown?: boolean;
}
const isRang = (m: unknown): m is Rang => typeof m === 'object' && m !== null && (m as Rang).t === 'rang';

export function createWebNotifier(env: WebEnv): Notifier {
  let planned: Ring | null = null;
  // The last plan given, kept while "ring here" is off, so switching it on plans it again.
  let wanted: Ring | null = null;
  let here = true;
  // Push waits until main has said both whether this device rings and who is signed in, so a
  // device with "ring here" off is never subscribed for a moment at load.
  let told = false;
  let signedIn = false;
  let said = false;
  let cancel = () => {};
  const push = env.push && createPush(env.push);
  const granted = () => env.Notification?.permission === 'granted';
  // What this page showed, by tag, so it can leave once it is about something gone: the bell once
  // it is answered (here or on the phone), a call after its minute, a reminder once checked in.
  const shown = new Map<string, { close?(): void }>();
  const show = (title: string, body: string, tag: string) => {
    try {
      shown.set(tag, new env.Notification!(title, { body, tag }) as { close?(): void });
    } catch {
      // Chrome on Android refuses the constructor outside a service worker.
    }
  };
  const close = (tag: string) => {
    shown.get(tag)?.close?.();
    shown.delete(tag);
    env.closeShown?.(tag);
  };
  // The run the bell out of sight was for, by the page or the worker; undefined: none showing.
  let rungRun: string | null | undefined;
  const subscribe = () => void (told && here && signedIn && granted() && push?.subscribe());

  // Rings the plan now, then forgets it, so each plan rings at most once.
  const ring = () => {
    if (!planned) return;
    const { title, body, at } = planned;
    const run = planned.actions?.run ?? planned.push?.run ?? null;
    planned = null;
    cancel();
    if (env.now() - at > LATE_MS) return;
    env.bell();
    const N = env.Notification;
    // A visible page has the screen itself; a notification on top of it is noise.
    if (N?.permission === 'granted' && env.hidden()) {
      show(title, body, 'heirloom-ring');
      rungRun = run;
    }
  };
  const look = () => {
    if (!planned || env.now() < planned.at) return false;
    ring();
    return true;
  };

  // A timer can fire early by the wall clock (the clock was set back), so it looks again first.
  const arm = () => {
    cancel();
    if (planned) cancel = env.schedule(() => look() || arm(), planned.at - env.now());
  };


  env.push?.onMessage((m) => {
    const p = planned?.push;
    if (!isRang(m) || !p || p.run !== m.run || p.at !== m.at) return;
    // A worker that does not say whether it showed one decided by whether a window was visible,
    // and this is the only window that rings.
    if (m.shown ?? env.hidden()) {
      planned = null;
      cancel();
      rungRun = m.run;
    } else ring();
  });

  // Habit reminders. A page cannot schedule a notification for when it is closed, so this is the
  // honest minimum: while a tab is open, a notification at the reminder's time, if permitted and
  // the habit is not done. A closed tab reminds of nothing.
  let habits: Reminder[] = [];
  // Reminders due after this and up to now have been looked at.
  let since = env.now();
  let stopReminding = () => {};
  const remind = () => {
    stopReminding();
    const now = env.now();
    const ok = here && granted();
    // One shown before and no longer due today (checked in, here or on the phone, or the day is over) leaves.
    const today = new Date(now).setHours(0, 0, 0, 0);
    const due = new Set(ok ? upcoming(habits, now, 1, undefined, today - 1).map((d) => `heirloom-remind-${d.id}`) : []);
    for (const tag of [...shown.keys()]) if (tag.startsWith('heirloom-remind-') && !due.has(tag)) close(tag);
    // A throttled or sleeping tab may look long after: an hour late is still a reminder, more is not.
    for (const d of ok ? upcoming(habits, since, 2) : []) {
      if (d.at > now) break;
      if (now - d.at > REMIND_LATE_MS) continue;
      show(d.title, d.body, `heirloom-remind-${d.id}`);
    }
    since = now;
    const [next] = ok ? upcoming(habits, now, 2, 1) : [];
    // A timer that fires early finds nothing due yet and is set again.
    stopReminding = next ? env.schedule(remind, next.at - now) : () => {};
  };
  // A called lap. In view the app starts the lap itself, so a notification would be noise; out of
  // sight, one at its minute while the tab is open. No push: a closed tab misses it, as it would a reminder.
  let call: Call | null = null;
  let stopCall = () => {};
  // Apart from stopCall: a new call, the tab shown or the call ending must not keep it up.
  let callShownFor = () => {};
  const callAt = () => {
    stopCall();
    stopCall = () => {};
    const c = call;
    if (!c || !here) return;
    const late = env.now() - c.at;
    // A timer that fires early by the wall clock is set again.
    if (late < 0) return void (stopCall = env.schedule(callAt, -late));
    call = null;
    if (late <= LATE_MS && granted() && env.hidden()) {
      show(c.title, c.body, 'heirloom-call');
      // The lap together starts only within its minute: the notification goes with it.
      callShownFor();
      callShownFor = env.schedule(() => close('heirloom-call'), CALL_MINUTE_MS - late);
    }
  };
  env.onShow(() => {
    if (!look()) arm();
    remind();
    callAt();
  });

  const plan = (next: Ring | null) => {
    // A due ring that the throttle held back still rings before it is replaced.
    look();
    if (next && planned?.at === next.at) {
      planned = next;
      return;
    }
    planned = next && next.at - env.now() >= MOMENT_MS ? next : null;
    arm();
  };

  return {
    plan(next, timer) {
      // A bell out of sight that was answered (the timer is on another run, or idle) leaves; not the
      // phase an automatic start made at it, which follows on from the bell.
      const now = timer?.state.run;
      if (rungRun !== undefined && timer && now !== rungRun && now !== `${rungRun}${FOLLOWS}`) {
        close('heirloom-ring');
        rungRun = undefined;
      }
      // Paused rings nowhere; the page itself shows the time standing still.
      wanted = isPaused(next) ? null : next;
      plan(here ? wanted : null);
    },
    // A page has no buttons in the shade.
    onAction() {},
    async allow() {
      const N = env.Notification;
      if (!N || N.permission === 'denied') return false;
      const ok = N.permission === 'granted' || (await N.requestPermission()) === 'granted';
      if (ok) subscribe();
      return ok;
    },
    reminders(set) {
      habits = set;
      remind();
    },
    call(next) {
      // Past its time: nothing, unless it is the call already waiting here, held back by the throttle.
      call = next && (next.at > env.now() || next.at === call?.at) ? next : null;
      callAt();
    },
    ringHere(on) {
      const first = !told;
      told = true;
      if (on === here) {
        // At start: the browser may hand out a different subscription, or the words may have changed.
        if (first) subscribe();
        return;
      }
      here = on;
      remind();
      callAt();
      if (on) {
        plan(wanted);
        subscribe();
      } else {
        // Not through plan(): a held-back bell must not ring at the moment the person says not here.
        planned = null;
        cancel();
        // Off from the start: it was unsubscribed when it was switched off.
        if (!first) void push?.unsubscribe(true);
      }
    },
    account(change) {
      // Main says 'in' again for every new session (engine.account is set only when one opens),
      // even one with no 'out' between: a refused token signed in again. Only the first is the load.
      if (change === 'in' && said) void push?.renew();
      said = true;
      signedIn = change === 'in';
      if (signedIn) subscribe();
      else void push?.unsubscribe(false);
    },
    reword: subscribe,
    // No Notification API at all still rings: the bell sounds while the page is open.
    canRing: async () => env.Notification?.permission !== 'denied',
    // A closed tab is reached by Web Push, not by a connection of its own, and no browser stops it to save battery.
    // A browser keeps no connection of its own while closed; it only takes the bell chosen.
    keep(link) {
      if (link) env.choose?.(link.ringing.sound);
    },
    background: async () => ({ unrestricted: true }),
    askUnrestricted() {},
    room() {},
    preview: (sound) => env.preview?.(sound),
  };
}

/** setTimeout as the notifiers take it: a function that cancels. */
export function timer(run: () => void, ms: number): () => void {
  const id = setTimeout(run, ms);
  return () => clearTimeout(id);
}

/** The bell in this page. The first tap or key anywhere unlocks it. */
function pageBell(): Bell {
  const bell = createBell(
    () => new AudioContext(),
    async (sound) => {
      const res = await fetch(`/sounds/${sound}.ogg`);
      if (!res.ok) throw new Error(`no bell ${sound}`);
      return res.arrayBuffer();
    },
  );
  // Every gesture, not just the first: unlock is cheap once running, and it revives a context the
  // system suspended. pointerup, not pointerdown: a touch's pointerdown does not count as a gesture.
  for (const type of ['pointerup', 'keydown']) addEventListener(type, bell.unlock, { capture: true, passive: true });
  return bell;
}

/** Runs `run` each time the page comes back into view: the browser's "the app is in front again". */
export function whenVisible(doc: Pick<Document, 'hidden' | 'addEventListener'>): (run: () => void) => void {
  return (run) => doc.addEventListener('visibilitychange', () => doc.hidden || run());
}

/** What the app hands the browser for Web Push. */
export interface PushFrom {
  request: PushEnv['request'];
  remembered: PushEnv['remembered'];
  remember: PushEnv['remember'];
  words: PushEnv['words'];
}

/** The page's push manager, once its service worker is active; none where nothing is registered. */
async function manager() {
  const sw = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;
  if (!sw || typeof PushManager === 'undefined' || !(await sw.getRegistration())) return undefined;
  return (await sw.ready).pushManager;
}

/** The app's notifier in the browser. Without `from` it rings only while the page is open. */
export function webNotifier(from?: PushFrom): Notifier {
  const bell = pageBell();
  return createWebNotifier({
    now: () => Date.now(),
    schedule: timer,
    hidden: () => document.hidden,
    onShow: whenVisible(document),
    bell: bell.play,
    choose: bell.choose,
    // The file the server carries (client/public/sounds). A tap played it, so the browser allows it.
    preview: (sound) => void new Audio(`/sounds/${sound}.ogg`).play().catch(() => {}),
    Notification: typeof Notification === 'undefined' ? undefined : Notification,
    closeShown: (tag) =>
      void navigator.serviceWorker
        ?.getRegistration()
        .then((r) => r?.getNotifications({ tag }))
        .then((list) => list?.forEach((n) => n.close()))
        .catch(() => {}),
    push: from && {
      ...from,
      manager,
      key: async () => ((await (await fetch('/api/push/key')).json()) as { key: string }).key,
      warn: (error) => console.warn('heirloom: push', error),
      onMessage: (hear) => navigator.serviceWorker?.addEventListener('message', (e) => hear(e.data)),
    },
  });
}
