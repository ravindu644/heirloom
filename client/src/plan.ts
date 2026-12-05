// What the notifier is asked to ring and show for the timer as it stands: the bell, the line
// beside the countdown, the buttons. Kept apart from main.tsx so its words and its cases have
// a test; a browser test cannot see a phone's notification.

import { GONE } from './core/real.ts';
import { midnight } from './core/stats.ts';
import type { TimerState, TimerView } from './core/timer.ts';
import type { Task } from './core/today.ts';
import type { Paused, Ring } from './platform/notifier.ts';
import type { Reminder } from './platform/reminders.ts';
import { result, ring } from './ui/strings.ts';

export interface PlanFrom {
  state: TimerState;
  view: TimerView;
  /** The task the lap is on, as Today shows it, when this device holds it open. */
  on?: { title: string; laps: number; estimate: number | null };
  /** Which lap of the day this is: today's laps so far and one. For a lap on no task. */
  today: number;
  /** The breaks after this lap: its task's own where it has them. */
  lengths: { short_ms: number; long_ms: number };
  /** How far the server's clock is ahead of this device's, in ms. `view` is in server time, a `Ring` in the device's. */
  ahead: number;
  /** The task Focus would start the next lap on, null for none: a break's "Start the next lap now" starts it. */
  chosen?: string | null;
}

export function planFor({ state, view, on, today, lengths, ahead, chosen = null }: PlanFrom): Ring | Paused | null {
  if (state.phase === 'idle') return null;
  const work = state.phase === 'work';
  // The countdown names the task and its own count; with no task it is the lap of the day. The
  // set of four is said nowhere: only the break it decides.
  const during = !work ? ring.breakRunning(state.phase === 'long') : on ? ring.lapOn(on.title, on.laps + 1, on.estimate) : ring.lapOn(null, today, null);
  // A break is left the way Focus leaves it: "Done for now". The buttons name the run they were
  // drawn for: a notification can outlive it, and a tap on a stale one must not act on the next.
  // A break's buttons carry the task the next lap would start on, for the server to apply the tap.
  const actions = { ...(work ? { pause: ring.pause } : { next: ring.lapNow, task: chosen }), resume: ring.resume, stop: work ? ring.stop : ring.breakStop, run: state.run };
  // Paused: no bell, and a notification that stands still, to resume or stop from.
  if (view.paused) return { paused: true, during, left: ring.paused(view.left_ms), actions };
  if (view.ends_at === null) return null;
  // The server names a bell by its run and its end in server time; the same pair lets the page
  // know a push it hears of is for the bell it has planned.
  const push = state.run === null ? undefined : { run: state.run, at: view.ends_at };
  const said = work
    ? // The bell counts what the countdown counted: the task's lap where there is a task.
      { title: on ? ring.lapOnDone(on.title, on.laps + 1) : ring.lapDone, body: result.take(view.next.phase === 'long' ? lengths.long_ms : lengths.short_ms) }
    : { title: ring.breakOver, body: ring.lapNext };
  return { at: view.ends_at - ahead, ...said, during, push, actions };
}

/**
 * The morning note (protocol section 12), one reminder per day that has tasks, at `morning`; none
 * when it is null. Each day is a key of its own, so a day's note keeps its id while what it says changes.
 */
export function morningNotes(days: readonly { day: string; titles: string[]; laps: number }[], morning: string | null): Reminder[] {
  if (morning === null) return [];
  return days.map(({ day, titles, laps }) => ({ habit: `morning-${day}`, title: ring.morningTitle(titles.length, laps), body: ring.morningBody(titles), lines: titles, time: morning, days: 127, day, doneToday: false }));
}

// ponytail: a count no template holds, so it can be found and made a slot again; plan.test.ts fills
// the templates back and compares them with ring.morningTitle and morningBody.
const SOME = 97;

/**
 * The morning note's words as templates, for the phone's service to say them while the page is
 * away (Words.remind): the same strings as ring.morningTitle and morningBody, cut where a number or
 * a title goes.
 */
export function morningWords(): { tasks: string[]; laps: string[]; titles: string[] } {
  const tasks = (n: number) => ring.morningTitle(n, 0);
  const laps = (n: number) => ring.morningTitle(1, n).slice(tasks(1).length);
  return {
    tasks: [tasks(1), tasks(SOME).replace(String(SOME), '{t}')],
    laps: [laps(1), laps(SOME).replace(String(SOME), '{l}')],
    titles: [ring.morningBody(['{a}']), ring.morningBody(['{a}', '{b}']), ring.morningBody(['{a}', '{b}', ...Array<string>(SOME).fill('')]).replace(String(SOME), '{n}')],
  };
}

/**
 * The task rows the phone's service needs to plan reminders as the page would (Keep.tasks): each
 * open row, each series' newest as the new day reads it (today.ts roll: done or deleted, it
 * decides whether the series goes on), and the subtasks of those that are not deleted. A row done
 * or deleted and left behind changes nothing planned, and a year of a daily task is 365 of them.
 * plan.test.ts runs today.json's roll and remind cases on this set and on the whole.
 */
export function keptRows(tasks: readonly Task[], utcOffsetMin: number): Set<string> {
  // ponytail: today.ts's series, dayOf and deletedAhead, which it keeps to itself, said again here.
  const series = (id: string) => id.replace(/-\d{8}$/, '');
  const dayOf = (t: Task) => /-(\d{4})(\d{2})(\d{2})$/.exec(t.id)?.slice(1).join('-') ?? t.due ?? '';
  const ahead = (t: Task) => t.deleted !== null && t.deleted !== GONE && t.deleted < midnight(dayOf(t), utcOffsetMin);
  const newest = new Map<string, Task>();
  for (const t of tasks) {
    const held = newest.get(series(t.id));
    const later = !held || (t.due ?? '') > (held.due ?? '') || ((t.due ?? '') === (held.due ?? '') && t.id > held.id);
    if (t.parent === null && !ahead(t) && later) newest.set(series(t.id), t);
  }
  const kept = new Set<string>();
  for (const t of tasks) if (t.parent === null && ((t.done === null && t.deleted === null) || newest.get(series(t.id)) === t)) kept.add(t.id);
  for (const t of tasks) if (t.parent !== null && t.deleted === null && kept.has(t.parent)) kept.add(t.id);
  return kept;
}

/**
 * What a task reminder's Start does on the page, when the server could not take it (protocol
 * section 12, "Start"): nothing (false) while a lap is counting or paused, which is never cut
 * short from the shade; else a lap on its task, in place of a break as the server does, and on no
 * task when the row is held done or deleted, as `next` does. A row not held yet (a series' day
 * not written) keeps its id.
 */
export function startFrom(state: TimerState, view: TimerView, id: string | undefined, held: Task | null): string | null | false {
  if (state.phase === 'work' && !view.over) return false;
  return held && (held.done !== null || held.deleted !== null) ? null : (id ?? null);
}
