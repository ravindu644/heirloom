// The rules behind the Today screen: contracts/protocol.md section 12.

import type { Session } from './stats.ts';
import { GONE, KEPT_MS, asDeleted, isDay, isLength, isMoment, isTime } from './real.ts';
import { fill, localDay, midnight } from './stats.ts';
import { weekday } from './streak.ts';
import { view } from './timer.ts';
import type { TimerState } from './timer.ts';

export type Repeat = { every: 'day' } | { every: 'week'; days: number } | null;

/** A task row with every field in its place: what is missing or malformed reads as unset. */
export interface Task {
  id: string;
  title: string;
  notes: string;
  project: string | null;
  estimate: number | null;
  parent: string | null;
  due: string | null;
  repeat: Repeat;
  when: string | null;
  /** `15:30` on its due day. A stored value that is no time of day reads as null. */
  time: string | null;
  /** The task's own lengths for a lap and the breaks after one. Null: the account's. */
  work_ms: number | null;
  short_ms: number | null;
  long_ms: number | null;
  done: number | null;
  /** '' when the row has none yet: it sorts first. */
  order: string;
  deleted: number | null;
}

const DAY_MS = 86400000;

const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const time = (v: unknown): number | null => (isMoment(v) ? v : null);

/** A repeat rule as the schema has it, or null for anything else. */
export function asRepeat(v: unknown): Repeat {
  const r = v as { every?: unknown; days?: unknown } | null;
  if (r?.every === 'day') return { every: 'day' };
  const days = r?.days;
  return r?.every === 'week' && typeof days === 'number' && Number.isInteger(days) && days >= 1 && days <= 127
    ? { every: 'week', days }
    : null;
}

/**
 * A row is a task when it has a title. A row still arriving cell by cell, or one a newer build
 * wrote differently, is not one yet: it is kept and sent on, and shown when its title comes.
 */
export function asTask(id: string, row: Readonly<Record<string, unknown>>): Task | null {
  if (typeof row.title !== 'string') return null;
  const estimate = row.estimate;
  const due = text(row.due);
  return {
    id,
    title: row.title,
    notes: text(row.notes) ?? '',
    project: text(row.project),
    estimate: typeof estimate === 'number' && Number.isInteger(estimate) && estimate >= 1 ? estimate : null,
    parent: text(row.parent),
    due: isDay(due) ? due : null,
    repeat: asRepeat(row.repeat),
    when: text(row.when) || null,
    time: isTime(row.time) ? row.time : null,
    work_ms: isLength(row.work_ms) ? row.work_ms : null,
    short_ms: isLength(row.short_ms) ? row.short_ms : null,
    long_ms: isLength(row.long_ms) ? row.long_ms : null,
    done: time(row.done),
    order: text(row.order) ?? '',
    deleted: asDeleted(row.deleted),
  };
}

/** The most laps an estimate is offered: four rows of eight squares, which is what a row can draw. A row that holds more is read as it is. */
export const ESTIMATE_MAX = 32;

/** One line of text as one task: "pointers chapter 3 ~4". A larger estimate than the top is taken as the top. Null when there is no title in it. */
export function quickAdd(line: string): { title: string; estimate: number | null } | null {
  const trimmed = line.trim();
  const found = /(?:^|\s)~([1-9]\d?)$/.exec(trimmed);
  const title = found ? trimmed.slice(0, found.index).trim() : trimmed;
  return title ? { title, estimate: found ? Math.min(ESTIMATE_MAX, Number(found[1])) : null } : null;
}

/** The first day strictly after `day` that the rule allows. */
export function dayAfter(repeat: Repeat, day: string): string {
  // A mask with no day in it is no rule at all; it reads as every day rather than as never.
  const days = repeat?.every === 'week' && repeat.days & 127 ? repeat.days : 127;
  let ms = Date.parse(day) + DAY_MS;
  while (!((days >> weekday(ms)) & 1)) ms += DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * The next task of a series, made when one is marked done on `today`. Its id comes from the
 * series and its day alone, so two devices that mark the same task done offline make the same row.
 */
export function nextTask(id: string, due: string | null, today: string, repeat: Repeat): { id: string; due: string } {
  // Days missed are not owed: counted from today when the task was due before it.
  const next = dayAfter(repeat, due !== null && due > today ? due : today);
  return { id: rowFor(id, next), due: next };
}

/** The series a row is of: its id without a `-` and eight digits at the end. */
const series = (id: string) => id.replace(/-\d{8}$/, '');

/** The id of the series' row for `day`: `task-read-20261125`. */
const rowFor = (id: string, day: string) => `${series(id)}-${day.replaceAll('-', '')}`;

// The day a row was made for: the one in its id, or the first row's `due`. A row moved to another
// day keeps it, so moving today's row to tomorrow does not bring yesterday's back.
function dayOf(t: Task): string {
  const made = /-(\d{4})(\d{2})(\d{2})$/.exec(t.id);
  return made ? `${made[1]}-${made[2]}-${made[3]}` : (t.due ?? '');
}

// Deleted before the day it was made for began: only an older build's Undo of a tick did that,
// to a next row it had made at once. It is no day taken off; the series reads as if it were not there.
const deletedAhead = (t: Task, utcOffsetMin: number) => t.deleted !== null && t.deleted !== GONE && t.deleted < midnight(dayOf(t), utcOffsetMin);

/** A row to write for a series' day: its id, its day (none for a subtask), the row it copies, and the new row it is a subtask of. */
export type RowCopy = { id: string; due: string | null; copies: string; parent?: string };

// The series' row for `day`, copied from `of`, then each of `of`'s subtasks that is not deleted,
// in order, copied open under it: a checklist starts each day unticked.
function seriesRow(of: Task, tasks: readonly Task[], day: string): RowCopy[] {
  const id = rowFor(of.id, day);
  const subtasks = tasks.filter((t) => t.parent === of.id && t.deleted === null).sort(byOrder);
  return [{ id, due: day, copies: of.id }, ...subtasks.map((sub) => ({ id: rowFor(sub.id, day), due: null, copies: sub.id, parent: id }))];
}

/**
 * What a new day writes (protocol section 12, "A new day"): for each series whose newest row,
 * done or not, repeats and is not deleted, the series' row for the latest day its rule has
 * allowed since that row's own. Only the latest: days missed are not owed. A newest row deleted
 * ends the series. Where the day's row is held deleted ahead it is written again, and the device
 * clears its `deleted`; held any other way, nothing.
 */
export function roll(tasks: readonly Task[], today: string, utcOffsetMin: number): RowCopy[] {
  // A row with no day is older than any with one; ties go to the greater id.
  const newer = (a: Task, b: Task) => (a.due ?? '') > (b.due ?? '') || ((a.due ?? '') === (b.due ?? '') && a.id > b.id);
  const newest = new Map<string, Task>();
  for (const t of tasks) {
    const held = newest.get(series(t.id));
    // A subtask is no series of its own: it comes along with its parent's.
    if (t.parent === null && !deletedAhead(t, utcOffsetMin) && (!held || newer(t, held))) newest.set(series(t.id), t);
  }
  const ids = new Map(tasks.map((t) => [t.id, t]));
  return [...newest.values()].flatMap((t) => {
    if (!t.repeat || t.deleted !== null) return [];
    // The latest day on or before today that the rule allows: from a week back, step by step.
    let day = dayAfter(t.repeat, new Date(Date.parse(today) - 7 * DAY_MS).toISOString().slice(0, 10));
    for (let next = dayAfter(t.repeat, day); next <= today; next = dayAfter(t.repeat, day)) day = next;
    const held = ids.get(rowFor(t.id, day));
    return (t.due === null || day > t.due) && (!held || deletedAhead(held, utcOffsetMin)) ? seriesRow(t, tasks, day) : [];
  });
}

// The `n` local days from `from` on, `from` first.
const daysFrom = (from: string, n: number): string[] => Array.from({ length: n }, (_, i) => new Date(Date.parse(from) + i * DAY_MS).toISOString().slice(0, 10));

/** The tasks as they would stand on `day` once its new day is written: what `roll` names, copied open, as a device writes it. */
export function rolled(tasks: readonly Task[], day: string, utcOffsetMin: number): Task[] {
  const by = new Map(tasks.map((t) => [t.id, t]));
  for (const { id, due, copies, parent } of roll(tasks, day, utcOffsetMin)) by.set(id, { ...by.get(copies)!, id, due, parent: parent ?? null, done: null, deleted: null });
  return [...by.values()];
}

/**
 * A repeating task's time on the days of [from, from + n) whose row is not written yet
 * (protocol section 12, "A repeating task's time"): the row each day's new day would write,
 * under the id it will have, with the newest row's title and time. A day whose row is held is
 * no entry here: the row is its own.
 */
export function timedAhead(tasks: readonly Task[], from: string, n: number, utcOffsetMin: number): { id: string; title: string; day: string; time: string }[] {
  const by = new Map(tasks.map((t) => [t.id, t]));
  // ponytail: one roll per day of the window, 14 passes over the tasks; fine for a person's list.
  return daysFrom(from, n).flatMap((day) =>
    roll(tasks, day, utcOffsetMin).flatMap(({ id, due, copies }) => {
      const t = by.get(copies)!;
      // A subtask's copy has no day, and a weekly rule's latest day may be before this one: neither is this day's row.
      return due === day && t.time !== null ? [{ id, title: t.title, day, time: t.time }] : [];
    }),
  );
}

/**
 * Every task to remind of, by day and time: each open row with a day and a time, whatever its
 * day, subtasks too (not those of a deleted task, which are on no screen), and `timedAhead`'s
 * days of [from, from + n).
 */
export function timed(tasks: readonly Task[], from: string, n: number, utcOffsetMin: number): { id: string; title: string; day: string; time: string }[] {
  const by = new Map(tasks.map((t) => [t.id, t]));
  const held = tasks.flatMap((t) => {
    const shown = t.parent === null || by.get(t.parent)?.deleted === null;
    return t.due !== null && t.time !== null && t.done === null && t.deleted === null && shown ? [{ id: t.id, title: t.title, day: t.due, time: t.time }] : [];
  });
  return [...held, ...timedAhead(tasks, from, n, utcOffsetMin)].sort((a, b) => (`${a.day} ${a.time} ${a.id}` < `${b.day} ${b.time} ${b.id}` ? -1 : 1));
}

/**
 * The morning note of each day of [from, from + n) (protocol section 12, "The morning note"):
 * Today's list on that day as if its new day were written, titles in order, and the laps still
 * planned on it. A row not written yet has no laps. A day with nothing on it is left out.
 */
export function mornings(tasks: readonly Task[], from: string, n: number, utcOffsetMin: number, laps: (id: string) => number): { day: string; titles: string[]; laps: number }[] {
  return daysFrom(from, n).flatMap((day) => {
    const list = plan(rolled(tasks, day, utcOffsetMin), day, 0, utcOffsetMin).today;
    return list.length ? [{ day, titles: list.map((t) => t.title), laps: plannedLeft(list.map((t) => ({ estimate: t.estimate, laps: laps(t.id) }))) }] : [];
  });
}

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const MIDDLE = 'V';

// A key strictly between `a` and `b`, read as fractions in base 62. '' is the lowest there is,
// null the open top. Halves the gap, so a gap can be split about 380 times before a key passes
// 64 characters.
function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    // The common start is kept. `a` runs out first and reads as zeros from there; `b` cannot,
    // because no key ends in 0.
    let n = 0;
    while ((a[n] ?? '0') === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const low = a ? DIGITS.indexOf(a[0]!) : 0;
  const high = b !== null ? DIGITS.indexOf(b[0]!) : DIGITS.length;
  if (high - low > 1) return DIGITS[Math.round((low + high) / 2)]!;
  // Neighbouring digits. If `b` goes on, its first digit alone is already below it.
  if (b !== null && b.length > 1) return b[0]!;
  return DIGITS[low]! + midpoint(a.slice(1), null);
}

/**
 * An order key between two neighbours; null is the open end. 0-9 A-Z a-z, compared as a plain
 * string, never ending in 0. At the open ends it steps instead of halving, since the end of a
 * list is where nearly every row goes: 200 rows added one after another make a key of 7 characters.
 */
export function keyBetween(a: string | null, b: string | null): string {
  if (!a && !b) return MIDDLE;
  if (!b) {
    // One more in the first place that has room.
    const i = [...a!].findIndex((digit) => digit !== 'z');
    return i < 0 ? a + MIDDLE : a!.slice(0, i) + DIGITS[DIGITS.indexOf(a![i]!) + 1];
  }
  if (!a) {
    // One less in the first place that has room. A key cannot end in 0, so below a final 1 it goes a place deeper.
    const i = [...b].findIndex((digit) => digit !== '0');
    if (b[i] !== '1') return b.slice(0, i) + DIGITS[DIGITS.indexOf(b[i]!) - 1];
    return i < b.length - 1 ? b.slice(0, i + 1) : b.slice(0, i) + '0' + MIDDLE;
  }
  return midpoint(a, b);
}

const KEY_MAX = 64;

/**
 * The keys to write so that `id` sits just before `before` among its siblings, or at the end
 * with null (or with a `before` that is not among them). Nearly always one key, for the moved row.
 */
export function moveKeys(siblings: readonly Pick<Task, 'id' | 'order'>[], id: string, before: string | null): [id: string, order: string][] {
  const list = siblings.filter((other) => other.id !== id).sort(byOrder);
  const found = before === null ? -1 : list.findIndex((other) => other.id === before);
  const at = found < 0 ? list.length : found;
  const low = list[at - 1]?.order || null;
  const high = list[at]?.order ?? null;
  if (high === null || (low ?? '') < high) {
    const key = keyBetween(low, high);
    if (key.length <= KEY_MAX) return [[id, key]];
    // The gap has been halved until no key of 64 characters fits. Once in a few hundred moves
    // into one gap: the whole list gets fresh keys, short and evenly stepped.
    let last: string | null = null;
    return [...list.slice(0, at), { id }, ...list.slice(at)].map((row) => [row.id, (last = keyBetween(last, null))]);
  }
  // The neighbours hold the same key: two devices each picked it. Nothing sorts between them, so
  // the rows that share it from here on move up, into the room before the first larger key, and
  // the moved row takes the room they leave. Usually that is one row.
  const run = list.slice(at).filter((other) => other.order === high);
  const ceiling = list[at + run.length]?.order ?? null;
  let last = keyBetween(low, ceiling);
  return [[id, last], ...run.map((row): [string, string] => [row.id, (last = keyBetween(last, ceiling))])];
}

/** Rows sort by `order`, then by row id, so two devices that picked the same key still agree. */
export const byOrder = (a: Pick<Task, 'order' | 'id'>, b: Pick<Task, 'order' | 'id'>): number =>
  a.order !== b.order ? (a.order < b.order ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * The lists of the Today screen for one local day. Subtasks are under their parent's id, and in no list.
 * `running` is the task a lap is running or paused on: a row the new day has passed stays on Today while it does.
 */
export function plan(
  tasks: readonly Task[],
  day: string,
  now: number,
  utcOffsetMin: number,
  running: string | null = null,
): { today: Task[]; upcoming: Task[]; done: Task[]; deleted: Task[]; subtasks: Map<string, Task[]> } {
  const top = tasks.filter((t) => t.parent === null);
  // The latest day up to today that each series has a row for, deleted or not. A row of the
  // series made for a day before it is passed: the series has moved on, its laps stay where they ran.
  const reached = new Map<string, string>();
  for (const t of top) {
    if (deletedAhead(t, utcOffsetMin)) continue;
    const at = dayOf(t);
    if (at && at <= day && at > (reached.get(series(t.id)) ?? '')) reached.set(series(t.id), at);
  }
  const passed = (t: Task) => t.id !== running && (reached.get(series(t.id)) ?? '') > dayOf(t);
  const open = top.filter((t) => t.done === null && t.deleted === null && !passed(t));
  const today = open.filter((t) => t.due === null || t.due <= day).sort(byOrder);
  // Of a series, one row at a time: none on Upcoming while one is on Today, else its earliest.
  // The next row a tick made, and its Undo left, waits out of sight for its day.
  const later = open.filter((t) => t.due !== null && t.due > day);
  const first = new Map<string, Task>(today.map((t) => [series(t.id), t]));
  for (const t of later.toSorted((a, b) => (a.due !== b.due ? (a.due! < b.due! ? -1 : 1) : a.id < b.id ? -1 : 1))) {
    if (!first.has(series(t.id))) first.set(series(t.id), t);
  }
  const subtasks = new Map<string, Task[]>();
  for (const t of tasks.toSorted(byOrder)) {
    if (t.parent !== null && t.deleted === null) subtasks.set(t.parent, [...(subtasks.get(t.parent) ?? []), t]);
  }
  return {
    today,
    // In the person's order, as Today is: the day is what a row says, not where it stands.
    upcoming: later.filter((t) => first.get(series(t.id)) === t).sort(byOrder),
    done: top
      .filter((t) => t.deleted === null && t.done !== null && localDay(t.done, utcOffsetMin) === day)
      .sort((a, b) => a.done! - b.done! || byOrder(a, b)),
    deleted: top
      .filter((t) => t.deleted !== null && now - t.deleted < KEPT_MS)
      .sort((a, b) => b.deleted! - a.deleted! || byOrder(a, b)),
    subtasks,
  };
}

/**
 * Today's list as the screen shows it. `next` is the first task that is not running, lifted out
 * of the list. `later` is every other task in order, the running one included, in its place: its
 * row stays where it was while its square fills. `running` is that same task again, for the bar.
 */
export function upNext<T extends { id: string }>(today: readonly T[], timerTask: string | null): { running: T | null; next: T | null; later: T[] } {
  const running = today.find((t) => t.id === timerTask) ?? null;
  const next = today.find((t) => t !== running) ?? null;
  return { running, next, later: today.filter((t) => t !== next) };
}

/** Laps still planned: each task's estimate less the laps it has, never under 0. No estimate adds nothing. */
export const plannedLeft = (tasks: readonly { estimate: number | null; laps: number }[]): number =>
  tasks.reduce((left, t) => left + Math.max(0, (t.estimate ?? 0) - t.laps), 0);

/** How long those laps would take: each task's at its own lap length, or at `work_ms`, the account's, where it has none. */
export const plannedLeftMs = (tasks: readonly { estimate: number | null; laps: number; lengths: { work_ms: number | null } }[], work_ms: number): number =>
  tasks.reduce((left, t) => left + plannedLeft([t]) * (t.lengths.work_ms ?? work_ms), 0);

/**
 * The laps and squares of one task, oldest first: a lap that rang is a lap and a whole square,
 * a stopped one a lap and a square as full as it ran, one set aside nothing. The lap in progress
 * on the task is a square that fills and no lap yet, until its row is there; once its bell has
 * gone it is a lap and a whole square, row or no row, so a task never shows a full square beside
 * a count that has not moved.
 */
export function squares(sessions: readonly Session[], state: TimerState, now: number, task: string): { laps: number; squares: number[] } {
  const share = (ran: number, planned: number) => (planned > 0 ? Math.min(1, Math.max(0, ran / planned)) : 0);
  const mine = sessions.filter((s) => s.kind === 'work' && s.task === task && s.outcome !== 'void').toSorted((a, b) => a.started - b.started);
  const out = mine.map(fill);
  let laps = mine.length;
  if (state.phase === 'work' && state.task === task && !sessions.some((s) => s.id === state.run)) {
    const { over, left_ms } = view(state, now);
    if (over) laps += 1;
    out.push(over ? 1 : share(state.planned_ms - left_ms, state.planned_ms));
  }
  return { laps, squares: out };
}
