// The one way the app rings. The browser and the phone each implement it; screens never reach
// past it to a plugin, so "ring here" and the phone's exact alarm stay in one place.

import type { TimerState } from '../core/timer.ts';
import { AUTO_SUFFIX } from '../sync/focus.ts';
import type { Sound } from '../sync/settings.ts';
import type { Reminder } from './reminders.ts';

/** What to ring and when. `at` is this device's own clock, in ms. The words come from the caller. */
export interface Ring {
  at: number;
  title: string;
  body: string;
  /** The words for the phase while it runs, such as "Lap 2 of 4". The phone shows them over a live
   * countdown to `at`; the browser has the screen itself and ignores them. */
  during?: string;
  /** How the server's push names this bell: the timer's run and its `ends_at`, in server time.
   * The browser uses it to know the push has rung this very bell. */
  push?: { run: string; at: number };
  /** The countdown's buttons, worded by the caller. While it runs the phone shows Pause and Stop. */
  actions?: Actions;
  /** The bell's own buttons, in order (DESIGN.md, "A bell you can answer"). The phone shows them. */
  answers?: { act: Answer; label: string }[];
}

/** What the bell's buttons answer: start the break, start the next lap, or be done for now. */
export type Answer = 'break' | 'next' | 'rest';

/** A tap on one of the countdown's buttons, or a task reminder's Start (protocol section 12): a lap on its task. */
export type Act = 'pause' | 'resume' | 'stop' | 'start' | Answer;

/** The words on the countdown's buttons, and the timer's run they are drawn for. */
export interface Actions {
  /** A lap's only: a break never pauses. */
  pause?: string;
  resume: string;
  stop: string;
  /** In a break, Focus's "Start the next lap now" in the place of Pause: Focus has no Pause in a break. */
  next?: string;
  /** With `next`, here and on the bell's "Start the next lap": the task Focus would start the lap on,
   * null for none. The phone sends it with the tap for the server to apply: the server cannot ask Focus. */
  task?: string | null;
  /** Comes back with a tap, so the app can drop one made on a notification for a run since replaced. */
  run: string | null;
}

/**
 * A lap or a break standing still: no bell. The phone keeps a notification with `during` over
 * `left` (the time left, as the caller words it, "12:34 left") and Resume and Stop.
 */
export interface Paused {
  paused: true;
  during: string;
  left: string;
  actions?: Actions;
}

export const isPaused = (plan: Ring | Paused | null): plan is Paused => plan !== null && 'paused' in plan;

/** A called lap this account is in (protocol.md section 15, Start together): a notification at
 * `at`, this device's own clock, in ms, that it starts. The words come from the caller. */
export interface Call {
  /** The call's id: the page and the phone's background service may each say the same call. */
  id: string;
  /** Its room: a room message that says the call is over takes its alarm off. */
  room: string;
  at: number;
  title: string;
  body: string;
}

/** The timer cell a plan was made from: its stamp (null with no cell yet) and its value. The phone
 * keeps the newer of this and what its background service hears; the browser ignores it. */
export interface Timer {
  stamp: string | null;
  state: TimerState;
}

/**
 * The words the phone's background service says things with when the page is not there to
 * (ARCHITECTURE section 6). Templates fill `{t}`, `{room}`, `{name}`, `{text}` and `{time}`.
 */
export interface Words {
  /** The bell, by the lap's place in its set (0 to 3): as the push words of a closed tab. */
  bell: { lap: string[]; take: string[]; next: string[]; break: string };
  /** Over the countdown of a lap started elsewhere, before the app has its task. */
  during: { work: string; short: string; long: string };
  /** A lap on a task the service knows, as the page says it: `{n}` its lap, `{e}` the estimate, `{title}`. */
  task: { lap: string; estimated: string; done: string };
  /** The countdown's buttons; `done` ends a break. */
  actions: { pause: string; resume: string; stop: string; done: string; next: string };
  /** The bell's answers: the break by the lap's place in its set (0 to 3), the next lap, done for now. */
  answer: { break: string[]; next: string; rest: string };
  /** A paused phase: "Paused, {t} left". */
  left: string;
  note: { title: string; body: string };
  /** A new call from someone else, its button, and its text once in or when the server could not be reached. */
  call: { title: string; body: string; in: string; out: string; youre: string; unreached: string };
  /** Under `call.unreached`, when a countdown or bell button's tap reached neither the server nor the page. */
  unsent: string;
  /** Alone, when a button's tap went out and was never answered: it may have been done, so nothing is done again. */
  unsure: string;
  /** The alarm of a call you are in: `body` for your own call, `with` for someone else's. */
  starts: { title: string; body: string; with: string };
  /**
   * A task's reminder body, `{time}`, and the morning note's words as ring.morningTitle and
   * morningBody say them: `tasks` for 1 and `{t}`, `laps` for 1 and `{l}` (none for 0), `titles` for
   * one `{a}`, two `{a}` `{b}`, and more, `{n}` the rest (plan.ts morningWords). `start`: a task
   * reminder's button.
   */
  remind: { task: string; tasks: string[]; laps: string[]; titles: string[]; start: string };
  /** The service's own notification. */
  keeping: string;
  channels: { keep: string; rooms: string; bell: string; remind: string };
}

/** What the phone's background service needs to keep step. `on`: its switch and Ring here, together. */
export interface Keep {
  server: string;
  account: string;
  token: string;
  device: string;
  cursor: number;
  on: boolean;
  words: Words;
  /** How the phone rings: the sound, the buzz, and whether it comes through Mute as an alarm. */
  ringing: { sound: Sound; vibrate: boolean; silent: boolean };
  /** settings.auto_break and auto_work: a bell that starts the next phase by itself offers only "Done for now". */
  auto: { break: boolean; work: boolean };
  /**
   * Every task row, by id, its cells as held (what the TS core reads of them, unchecked: the
   * service reads them as asTask does): to name a lap started elsewhere, and to plan task reminders
   * and the morning note while the page is away. `laps`: its laps' rows, id to outcome, on open
   * rows. A row that plans nothing (plan.ts keptRows) comes as its `done` or `deleted` alone. Left
   * out while not in step: the service keeps what it holds.
   */
  tasks?: Record<string, Partial<Record<(typeof TASK_FIELDS)[number], unknown>> & { laps?: Record<string, string> }>;
  /** settings.morning: the morning note's time, null for none. */
  morning?: string | null;
  /** The task Focus would start the next lap on (choice.ts), null for none: a break the service draws carries it as `Actions.task`. */
  chosen?: string | null;
}

/** The cells of a task row the phone's service keeps (ARCHITECTURE section 6, reminders while the app is closed). */
export const TASK_FIELDS = ['title', 'estimate', 'due', 'time', 'repeat', 'done', 'deleted', 'parent', 'order'] as const;

/** A plan closer than this to now is a phase already ending, such as a tap on finish: no bell. */
export const MOMENT_MS = 1000;

export interface Notifier {
  /**
   * Ring at `ring.at`, replacing whatever was planned. `Paused` cancels the bell and keeps a still
   * notification to resume from; `null` cancels everything: stopped, or nothing running. A plan with
   * the same `at` and other words changes the words only: the alarm stays as it is. `timer` is the
   * cell it was made from, for the phone.
   */
  plan(ring: Ring | Paused | null, timer?: Timer): void;
  /**
   * Hears the countdown's buttons. The phone delivers a tap made while the app was away, or that
   * opened it, as soon as this is called. The browser has no such buttons and never calls it.
   */
  onAction(heard: (act: Act, run: string | null, task?: string) => void): void;
  /** Ask the person for whatever this platform needs to show a notification. True when it can. Call it from a tap. */
  allow(): Promise<boolean>;
  /** The person's "ring here" for this device. Off: nothing is planned, and no push comes here. Starts on. */
  ringHere(on: boolean): void;
  /** Who is signed in: `in` or `out`. Push to this browser waits until both this and `ringHere` have been said. */
  account(change: 'in' | 'out'): void;
  /** The words a push would say may have changed (the break lengths): sent again only if they differ. */
  reword(): void;
  /**
   * Whether a ring due now would be heard. Never asks. False only when the person has refused
   * (permission denied); not asked yet is not refused, so it is true.
   */
  canRing(): Promise<boolean>;
  /** Every habit reminder wanted, whole: what this device holds is made to match it and nothing else. */
  reminders(set: Reminder[]): void;
  /**
   * The called lap this account is in, or null: out of it, taken back, or the call over. One at a
   * time; a new one replaces the last. A call whose time has passed sets nothing, and the same call
   * given again after its time leaves its notification where it is.
   */
  call(next: Call | null): void;
  /** Who the phone's background service keeps step as, and with what words; null signed out. The browser has none. */
  keep(link: Keep | null): void;
  /** Whether the platform may stop heirloom in the background to save battery. The browser: never asks, always true. */
  background(): Promise<{ unrestricted: boolean }>;
  /** Opens the platform's own request to let heirloom run unrestricted. Call it from a tap. */
  askUnrestricted(): void;
  /** Plays one bell once, from a tap in Settings: as a notification sounds, following the device's mode. */
  preview(sound: Sound): void;
  /**
   * A room message heard live from the server (protocol section 15), never one kept from before:
   * the phone takes a called lap's notification and alarm off when the call is taken back, replaced
   * or over. The browser has nothing of the kind.
   */
  room(msg: { type: 'room'; room: string }): void;
}

/**
 * The countdown's taps that reach the page: the phone sends a tap to the server first (protocol
 * section 6, "A tap the server applies"), and hands it here only when the server could not be
 * reached, or when the tap opened the app. Done for the run their button was drawn for. A tap for a run the page does
 * not hold may be for a lap the phone's service drew while the app was closed, which the page has
 * not caught up to yet: it waits until the page has caught up, and is done then if the run is the
 * timer's, else dropped (a notification left over from an earlier run). Call `look` whenever the
 * timer or the catching up changes. "Done for now" on a bell whose next phase started by itself
 * stops that phase: its run is the bell's with FOLLOWS after it. A reminder's Start has no run and
 * is done at once with its task, on the timer this device holds: it usually comes here because the
 * server could not be reached, and waiting to be in step could wait for hours. The caller starts
 * nothing over a lap counting or paused (plan.ts startFrom).
 */
/** What an automatic start adds to the run that rang. */
export const FOLLOWS = AUTO_SUFFIX;

export function heldTaps(run: () => string | null, caughtUp: () => boolean, act: (act: Act, task?: string) => void) {
  let waiting: [Act, string | null, string | undefined] | null = null;
  const look = () => {
    if (!waiting) return;
    const [a, r, task] = waiting;
    const now = run();
    if (a === 'start' || r === now || (a === 'rest' && r !== null && now === r + FOLLOWS)) {
      waiting = null;
      act(a, task);
    } else if (caughtUp()) waiting = null;
  };
  return {
    tap(a: Act, r: string | null, task?: string) {
      waiting = [a, r, task];
      look();
    },
    look,
  };
}
