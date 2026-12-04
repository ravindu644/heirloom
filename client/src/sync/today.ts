// What the Today screen is given. The lead wrote this interface so the ui lane and the core lane
// could build to it at the same time; the core lane fills in createToday.
// Rules: contracts/protocol.md section 12, and section 7 for the ghost.

import { batch, computed, effect, signal, untracked } from '@preact/signals-core';
import type { ReadonlySignal } from '@preact/signals-core';
import { midnight } from '../core/stats.ts';
import { GONE, isDay, isLength, isTime } from '../core/real.ts';
import { view } from '../core/timer.ts';
import { ESTIMATE_MAX, asRepeat, asTask, byOrder, keyBetween, mornings, moveKeys, plan, plannedLeft, plannedLeftMs, quickAdd, roll, squares, timed, upNext } from '../core/today.ts';
import type { Repeat, RowCopy, Task } from '../core/today.ts';
import { LAP_MAX_MS, createCounts, lapLengths } from './counts.ts';
import { createDay } from './day.ts';
import type { Engine, Row } from './engine.ts';
import type { Focus } from './focus.ts';

export type { Repeat } from '../core/today.ts';
export { ESTIMATE_MAX } from '../core/today.ts';

/** DESIGN.md's twelve project colours by name, in its order. */
export const COLORS = ['you', 'rest', 'ink', 'ghost', 'heat-2', 'amber', 'olive', 'teal', 'sky', 'indigo', 'plum', 'clay'] as const;
/** One of the twelve, or a colour the person picked: `#` and six hex digits. */
export type ProjectColor = (typeof COLORS)[number] | `#${string}`;
/** A hex in capitals is one too; it is written, and shown, in lower case. */
export const isColor = (value: unknown): value is ProjectColor =>
  typeof value === 'string' && ((COLORS as readonly string[]).includes(value) || /^#[0-9a-f]{6}$/i.test(value));
// One spelling of each colour: a name as it is, a hex in lower case.
const asColor = (value: unknown): ProjectColor | null => (isColor(value) ? (value.toLowerCase() as ProjectColor) : null);

export interface ProjectView {
  id: string;
  name: string;
  color: ProjectColor;
}

export interface SubtaskView {
  id: string;
  title: string;
  done: boolean;
}

export interface TaskView {
  id: string;
  title: string;
  notes: string;
  project: ProjectView | null;
  /** Whole laps, or null when the person gave none. A row from an older build may hold more than `ESTIMATE_MAX`. */
  estimate: number | null;
  /** The laps on this task: those that rang and those that were stopped. The "2" of "2 of 4". It may pass the estimate. */
  laps: number;
  /** One number per square, oldest first: 1 for a lap that rang, as full as it ran for one stopped or in progress. One more than `laps` while a lap is in progress on it. */
  squares: number[];
  /** The timer is on this task right now, running or paused. */
  running: boolean;
  /** Local day, `2026-11-24`, or null. */
  due: string | null;
  /** Free words for when in the day: "after dinner". */
  when: string | null;
  /** The time of day on `due`, `15:30`. Null when none is set, and while there is no `due` for it to be on (another device may have cleared the day as this one set the time). */
  time: string | null;
  repeat: Repeat;
  /** The task's own lengths for a lap and for the breaks after a lap on it, in ms. Null: the account's. */
  lengths: { work_ms: number | null; short_ms: number | null; long_ms: number | null };
  done: boolean;
  /** When it was deleted, in ms, or null while it is alive. It goes for good 30 days after, or at once by `purge`. */
  deleted: number | null;
  subtasks: SubtaskView[];
}

/** The three figures at the top of Today, and the day target. Times in ms. */
export interface DayFigures {
  done_ms: number;
  /** Today's laps, rang or stopped. */
  laps: number;
  /** One fill per lap of today, oldest first, for the day target's bar: 1 for a lap that rang, less for one stopped. As many as `laps`. */
  fills: number[];
  /**
   * How full the lap in progress is, 0 to 1, to draw after `fills`: null when there is none to
   * add. A lap whose bell has gone, or that rang and runs on in an extension, is in `fills` already.
   */
  open: number | null;
  /** Laps still planned on today's list, and how long they would take, each task's at its own lap length. */
  left_laps: number;
  left_ms: number;
  /** The day target in laps, 0 when none is set. */
  target: number;
  /** The ghost's whole day, for "Last Tuesday 3h 20m, 8 laps". Null on a first day. */
  ghost: { day: string; total_ms: number; laps: number } | null;
}

export interface TaskEdit {
  title?: string;
  notes?: string;
  project?: string | null;
  estimate?: number | null;
  due?: string | null;
  when?: string | null;
  /** `15:30`, or null for none. On a task with no day it sets the day to today as well. */
  time?: string | null;
  /** On a task with no day, or a day gone by, it sets the day to today as well. */
  repeat?: Repeat;
  /** The task's own lap length in ms, a second to `LAP_MAX_MS`, or null for the account's. */
  work_ms?: number | null;
  /** Its own break lengths in ms, a second to a day as in settings, or null for the account's. */
  short_ms?: number | null;
  long_ms?: number | null;
}

export interface Today {
  /** The local day, `2026-11-24`. It changes at midnight, and the lists with it. */
  readonly day: ReadonlySignal<string>;
  /** The first task to start: the first of today's open tasks, in order, that is not running. Null when there is none. It is not in `later`. */
  readonly next: ReadonlySignal<TaskView | null>;
  /** The task a lap is running on (counting or paused, bell not yet gone), if it is one of today's open tasks. The same task is also in `later`, in its place: this is the handle for the bar, not a third list. */
  readonly running: ReadonlySignal<TaskView | null>;
  /** Today's open tasks other than `next`, in order, the running one included, in its place. With `next` this is the whole list. */
  readonly later: ReadonlySignal<TaskView[]>;
  /** All of today's open tasks in order: `next` and the running one each in its place. For knowing where `next` sits. */
  readonly list: ReadonlySignal<TaskView[]>;
  /** Open tasks due after today, in the person's order, as Today is: not by day. */
  readonly upcoming: ReadonlySignal<TaskView[]>;
  /** Tasks done today, in the order they were done. */
  readonly done: ReadonlySignal<TaskView[]>;
  /** Deleted in the last 30 days, newest first. */
  readonly deleted: ReadonlySignal<TaskView[]>;
  readonly projects: ReadonlySignal<ProjectView[]>;
  /**
   * Every task to remind of, for the phone, by day and time: each open, not deleted one with a
   * day and a time on it, subtasks too (but not those of a deleted task, which are on no screen),
   * and each repeating series' time on the days of [today, today + days) its row is not written
   * yet, under the id that row will have. Reads signals, so an effect that calls it follows the
   * tasks and the day; not the clock.
   */
  timed(days: number): { id: string; title: string; day: string; time: string }[];
  /**
   * The morning note of each day of [today, today + days): Today's list as it will be that day,
   * its titles in order and the laps still planned on it. Days with no task are left out. Reads
   * signals like `timed`.
   */
  mornings(days: number): { day: string; titles: string[]; laps: number }[];
  /** Worked out at the engine's now, the lap in progress included. Call it on every tick. */
  figures(): DayFigures;
  /** Looks at the clock now: after the device slept, `day` and the lists are right as soon as this returns. */
  wake(): void;

  /** Quick add: "pointers chapter 3 ~4". Due today, at the end of the list. Returns the new id, or null for an empty title. */
  add(text: string): string | null;
  edit(id: string, fields: TaskEdit): void;
  /**
   * Done or not done: this row alone, a repeating one too (the new day brings its next). Done while a lap
   * is running or paused on the task ends that lap as Focus's stop does, in the same write; a
   * lap whose bell has gone is left alone. Not done again within the ten seconds of that stop,
   * with the timer untouched since, puts the lap back too. A subtask ends nothing.
   */
  setDone(id: string, done: boolean): void;
  /** To Recently deleted, for 30 days. */
  remove(id: string): void;
  restore(id: string): void;
  /** Deletes for good a task that is in Recently deleted, its subtasks with it: on no screen again, and no way back. Anything else is left alone. */
  purge(id: string): void;
  /**
   * Puts a task just before another in its list, or at the end with null. Its list is Today's
   * open tasks, or all of Upcoming whatever their days. It never changes the task's day.
   */
  move(id: string, before: string | null): void;
  /**
   * Carries a task out of Upcoming into Today, just before `before` (a task of Today) or at the
   * end with null: its day becomes today and its place is among today's, in one write. Its time
   * stays as it is. Returns where it stood, for `moveBack`; null, and nothing written, when the
   * task is not in Upcoming. Nothing is carried from Today into Upcoming: a day is given in the task.
   */
  moveToToday(id: string, before: string | null): TaskPlace | null;
  /** The Undo of `moveToToday`: the day and the place it had, in one write. Whatever else was edited since stays. */
  moveBack(id: string, was: TaskPlace): void;
  addSubtask(parent: string, title: string): string | null;
  /** A subtask's title, or done. Removing one is `remove`. */
  editSubtask(id: string, fields: { title?: string; done?: boolean }): void;
  /** The name is trimmed and cut at `PROJECT_NAME_MAX`; an empty one makes nothing. */
  addProject(name: string, color: ProjectColor): string | null;
  /** A name is trimmed and cut as in `addProject`; an empty one is ignored. */
  editProject(id: string, fields: { name?: string; color?: ProjectColor; archived?: boolean }): void;
  /** Deletes the project. Its tasks keep it and show none, so `restoreProject` gives each its project back. There is no shelf. */
  removeProject(id: string): void;
  /** The Undo of `removeProject`, here or on another device. */
  restoreProject(id: string): void;
  /** The day target in laps. 0 clears it. */
  setTarget(laps: number): void;
}

/** Where a task stood before it was carried into Today: what `moveBack` puts back. */
export interface TaskPlace {
  due: string | null;
  order: string;
}

export interface TodayEnv {
  /** The device's offset from UTC in minutes, east positive: 330 in Sri Lanka. */
  utcOffsetMin(): number;
  /** A new row id. */
  id(): string;
  /** Runs `run` once after `ms`. Returns a function that cancels it. */
  schedule(run: () => void, ms: number): () => void;
  /**
   * The one place a lap is ended and put back. A task marked done while its lap runs ends the
   * lap through it, and the done taken back in time puts the lap back through it. The app always
   * hands it over. Left out (the lists alone, with no Focus beside them), a done ends no lap.
   */
  focus?: Pick<Focus, 'stop' | 'undo'>;
}

/** The most characters a project's name holds: it is a label on a task's row, not a sentence. */
export const PROJECT_NAME_MAX = 24;
// Trimmed, and cut by whole characters: half of an emoji is not a character.
const projectName = (typed: string | undefined): string => [...(typed ?? '').trim()].slice(0, PROJECT_NAME_MAX).join('').trim();
// How often the square of the lap in progress is redrawn: a hundred steps in a 25 minute lap.
const PULSE_MS = 15000;

/** The projects to show, in order: named, and neither deleted nor archived. A colour this build does not know reads as ink; the cell is left as it is. */
export const projectViews = (rows: ReadonlyMap<string, Row>): ProjectView[] =>
  [...rows.values()]
    .filter((p) => typeof p.name === 'string' && typeof p.deleted !== 'number' && typeof p.archived !== 'number')
    .map((p) => ({ id: p.id, order: typeof p.order === 'string' ? p.order : '', name: p.name as string, color: asColor(p.color) ?? 'ink' }))
    .sort(byOrder)
    .map(({ id, name, color }) => ({ id, name, color }));


/** `close()` stops the midnight and lap timers: for tests and for Node, where a waiting timer keeps the process alive. */
export function createToday(engine: Engine, env: TodayEnv): Today & { close(): void } {
  const counts = createCounts(engine, env.utcOffsetMin);
  const taskRows = engine.rows('task');
  const projectRows = engine.rows('project');
  const settings = () => engine.rows('settings').value.get('current');
  const clock = createDay(engine, env);
  const { day, now: dayNow, wake: turn } = clock;

  // While a lap runs on a task its square fills, so the lists are worked out again every few
  // seconds, and once more at the bell. Nothing else here moves with the clock.
  const pulse = signal(0);
  let cancelPulse = () => {};
  const stopPulse = effect(() => {
    const s = engine.timer.value;
    void pulse.value;
    untracked(() => {
      cancelPulse();
      cancelPulse = () => {};
      const now = engine.now();
      const { over, ends_at } = view(s, now);
      if (s.phase !== 'work' || s.task === null || over || ends_at === null) return;
      cancelPulse = env.schedule(() => void pulse.value++, Math.min(PULSE_MS, ends_at - now));
    });
  });

  // Every row that is a task. Apart from the lists, so what depends on the tasks alone does not move with the clock.
  const held = computed(() => {
    const tasks = new Map<string, Task>();
    for (const [id, row] of taskRows.value) {
      const task = asTask(id, row);
      if (task) tasks.set(id, task);
    }
    return tasks;
  });

  // Each task's laps, rang or stopped, as its row counts them: for the morning note, which does
  // not move with the lap in progress.
  const lapsOf = computed(() => {
    const laps = new Map<string, number>();
    for (const s of counts.sessions.value) if (s.kind === 'work' && s.task !== null && s.outcome !== 'void') laps.set(s.task, (laps.get(s.task) ?? 0) + 1);
    return laps;
  });

  const model = computed(() => {
    const today = day.value;
    void pulse.value;
    const state = engine.timer.value;
    const now = engine.now();

    const projects = projectViews(projectRows.value);
    const project = new Map(projects.map((p) => [p.id, p]));

    const tasks = held.value;
    // The timer is on a lap for a task only until that lap rings. After the bell the task is
    // like any other in the list, so the top of the plan decides what the next lap is for.
    const lapOn = state.phase === 'work' && !view(state, now).over ? state.task : null;
    const lists = plan([...tasks.values()], today, now, env.utcOffsetMin(), lapOn);
    const sessions = counts.live(state, now);

    const show = (t: Task): TaskView => ({
      id: t.id,
      title: t.title,
      notes: t.notes,
      // A project that was deleted or archived is no longer shown on its tasks.
      project: (t.project !== null && project.get(t.project)) || null,
      estimate: t.estimate,
      ...squares(sessions, state, now, t.id),
      running: t.id === lapOn,
      due: t.due,
      when: t.when,
      // A time is a time on a day. One with no day is what two devices can leave between them: it shows as none.
      time: t.due === null ? null : t.time,
      repeat: t.repeat,
      lengths: { work_ms: t.work_ms, short_ms: t.short_ms, long_ms: t.long_ms },
      done: t.done !== null,
      deleted: t.deleted,
      subtasks: (lists.subtasks.get(t.id) ?? []).map((sub) => ({ id: sub.id, title: sub.title, done: sub.done !== null })),
    });
    const todays = lists.today.map(show);
    return {
      tasks,
      lists,
      projects,
      todays,
      ...upNext(todays, lapOn),
      left: plannedLeft(todays),
      upcoming: lists.upcoming.map(show),
      done: lists.done.map(show),
      deleted: lists.deleted.map(show),
    };
  });

  const task = (id: string) => model.peek().tasks.get(id);
  // A key after the last of a list: where a new row goes.
  const atEnd = (list: readonly { order: string }[]) => keyBetween(list.at(-1)?.order || null, null);

  // The rows a task is ordered among: its parent's subtasks, today's list, or all of Upcoming, whatever their days.
  function siblings(t: Task): Task[] {
    const { lists } = model.peek();
    if (t.parent !== null) return lists.subtasks.get(t.parent) ?? [];
    return lists.today.includes(t) ? lists.today : lists.upcoming;
  }

  // The keys to write so that a task given the day `due`, a day after today, stands by its day
  // in Upcoming: after the last row whose day is not later than its own. So Upcoming reads by
  // day until a hand moves a row, and a row a hand has moved stays where it was put.
  function byDay(id: string, due: string): [id: string, order: string][] {
    const rows = model.peek().lists.upcoming.filter((other) => other.id !== id);
    const after = rows.findLastIndex((other) => other.due! <= due);
    return moveKeys(rows, id, rows[after + 1]?.id ?? null);
  }

  // Writes what core's `roll` names: each day's row copied, and its subtasks copied open under
  // it. No one's act: every cell is stamped at the midnight that began its day, so any edit a
  // person makes that day wins; counter 1 once this device has heard the server, so a copy made
  // knowing everything wins over one an offline device made before it heard anything.
  function copyRows(rows: readonly RowCopy[]) {
    const tasks = held.peek();
    const counter = engine.caughtUpOnce?.peek() ? 1 : 0;
    let at = 0;
    for (const { id, due, copies, parent } of rows) {
      const { project, title, notes, estimate, repeat, when, time, work_ms, short_ms, long_ms, order } = tasks.get(copies)!;
      // A subtask follows its row, which comes first: the same midnight.
      if (due !== null) at = midnight(due, env.utcOffsetMin());
      const fields: Record<string, unknown> = parent ? { title, notes, estimate, order, parent } : { project, title, notes, estimate, repeat, when, time, work_ms, short_ms, long_ms, order, due };
      // Held already, it is a row an older build's Undo deleted ahead of its day: it comes back.
      if (!parent && tasks.has(id)) fields.deleted = null;
      engine.write('task', id, fields, at, counter);
    }
  }

  // A new day moves each repeating series on (protocol section 12, "A new day"): at load and when
  // the day turns, once per account and day. Only after this device has heard the server once
  // since it opened: copied before, a row would carry values another device has since changed,
  // and its fresh stamps would win over theirs. Offline there is nothing more to hear.
  let rolled = '';
  const stopRoll = effect(() => {
    const at = `${engine.account.value?.account} ${day.value}`;
    const sync = engine.sync.value;
    const heard = engine.caughtUpOnce?.value ?? sync === 'in-step';
    if (at === rolled || !(heard || sync === 'offline') || sync === 'signed-out') return;
    rolled = at;
    untracked(() => batch(() => copyRows(roll([...held.peek().values()], day.peek(), env.utcOffsetMin()))));
  });

  // The idle timer cell written by the stop that the last done made, and the task it was for.
  // While that cell stands, taking the done back asks Focus to take the stop back, and Focus
  // does for as long as it offers an undo: the ten seconds are its to count.
  let ended: { task: string; stamp: string | undefined } | null = null;
  const timerStamp = () => engine.stamp('timer', 'current', 'state');

  const today: Today & { close(): void } = {
    day,
    next: computed(() => model.value.next),
    running: computed(() => model.value.running),
    later: computed(() => model.value.later),
    list: computed(() => model.value.todays),
    upcoming: computed(() => model.value.upcoming),
    done: computed(() => model.value.done),
    deleted: computed(() => model.value.deleted),
    projects: computed(() => model.value.projects),

    timed: (days) => timed([...held.value.values()], day.value, days, env.utcOffsetMin()),

    mornings(days) {
      const laps = lapsOf.value;
      return mornings([...held.value.values()], day.value, days, env.utcOffsetMin(), (id) => laps.get(id) ?? 0);
    },

    figures() {
      const { left, todays } = model.value;
      const { you_ms, ghost } = counts.race();
      const target = settings()?.day_target;
      const fills = counts.fillsToday();
      return {
        done_ms: you_ms,
        laps: fills.length,
        fills,
        open: counts.fillOpen(),
        left_laps: left,
        left_ms: plannedLeftMs(todays, lapLengths(settings()).work_ms),
        target: typeof target === 'number' && Number.isInteger(target) && target > 0 ? target : 0,
        ghost: ghost && { day: ghost.day, total_ms: ghost.total_ms, laps: counts.lapsOn(ghost.day) },
      };
    },

    wake: turn,

    add(line) {
      const parsed = quickAdd(line);
      if (!parsed) return null;
      // The new task is due the day it really is. If the list is still showing yesterday, it must not land in Upcoming.
      if (day.peek() !== dayNow()) turn();
      const id = env.id();
      engine.write('task', id, { ...parsed, due: dayNow(), order: atEnd(model.peek().lists.today) });
      return id;
    },

    edit(id, fields) {
      const t = task(id);
      if (!t) return;
      const write: Record<string, unknown> = {};
      const title = fields.title?.trim();
      if (title) write.title = title;
      if (fields.notes !== undefined) write.notes = fields.notes;
      if (fields.project !== undefined) write.project = fields.project;
      const { estimate, due, when, time, repeat } = fields;
      // An estimate stops at the top. A row that held more is brought to it by the first edit of its estimate.
      if (estimate === null) write.estimate = null;
      else if (typeof estimate === 'number' && Number.isInteger(estimate) && estimate >= 1) write.estimate = Math.min(ESTIMATE_MAX, estimate);
      if (due === null || isDay(due)) write.due = due;
      if (when !== undefined) write.when = when?.trim().slice(0, 80) || null;
      if (time === null || isTime(time)) write.time = time;
      // A time is on a day. With none, it is today's, written with it so no device ever holds one without the other.
      if (isTime(time) && ('due' in write ? write.due : t.due) === null) {
        // The day it really is: a list still showing yesterday must not date it then.
        if (day.peek() !== dayNow()) turn();
        write.due = dayNow();
      }
      // The day cleared takes its time with it: left behind, 15:30 would come back, reminder and
      // all, on whatever day is picked next week. Only a time this build reads: another value is not ours to rewrite.
      if (write.due === null && t.time !== null) write.time = null;
      if (repeat !== undefined) write.repeat = asRepeat(repeat);
      // Given a repeat it had none of, with no day or a day gone by, it is today's: else the new
      // day would move it on at once. A rule changed on a row that already repeats keeps its day.
      const dueThen = 'due' in write ? write.due : t.due;
      if (write.repeat && !t.repeat && t.parent === null && due === undefined && (dueThen === null || (dueThen as string) < dayNow())) {
        if (day.peek() !== dayNow()) turn();
        write.due = dayNow();
      }
      // A lap no longer than the longest there is, a break as settings takes one; null gives the length back to the account.
      for (const name of ['work_ms', 'short_ms', 'long_ms'] as const) {
        const length = fields[name];
        if (length === null || (isLength(length) && (name !== 'work_ms' || length <= LAP_MAX_MS))) write[name] = length;
      }
      if (!Object.keys(write).length) return;
      // Given a day after today, or another one: it goes by its day among Upcoming's rows, in the same transaction.
      const dated = typeof write.due === 'string' && write.due > dayNow() && write.due !== t.due && t.parent === null;
      batch(() => {
        if (dated) {
          for (const [row, order] of byDay(id, write.due as string)) {
            if (row === id) write.order = order;
            else engine.write('task', row, { order });
          }
        }
        engine.write('task', id, write);
      });
    },

    setDone(id, done) {
      const t = task(id);
      if (!t || (t.done !== null) === done) return;
      const now = engine.now();
      const state = engine.timer.peek();
      // The work is finished, so the lap on it is: left counting, it read as a lap for nothing.
      // Not once its bell has gone: that lap rang, and its break is still offered.
      const lapOn = done && t.parent === null && state.phase === 'work' && state.task === id && !view(state, now).over;
      const lapBack = !done && ended?.task === id && ended.stamp === timerStamp();
      // One turn, so one store transaction: the task done and the lap it ends. A repeating row is
      // marked alone: the new day writes the series' next row when its day comes.
      batch(() => {
        engine.write('task', id, { done: done ? now : null });
        if (lapOn && env.focus) {
          env.focus.stop();
          ended = { task: id, stamp: timerStamp() };
        }
        if (lapBack) env.focus?.undo();
      });
    },

    remove(id) {
      if (task(id)?.deleted === null) engine.write('task', id, { deleted: engine.now() });
    },

    restore(id) {
      const t = task(id);
      if (t && t.deleted !== null) engine.write('task', id, { deleted: null });
    },

    purge(id) {
      // Only what is in Recently deleted: nothing goes for good that was not first deleted, and seen there.
      if (model.peek().lists.deleted.some((t) => t.id === id)) engine.write('task', id, { deleted: GONE });
    },

    move(id, before) {
      const t = task(id);
      if (!t) return;
      // One turn, so one store transaction, also when a neighbour has to make room.
      batch(() => {
        for (const [row, order] of moveKeys(siblings(t), id, before)) engine.write('task', row, { order });
      });
    },

    moveToToday(id, before) {
      const t = task(id);
      const { lists } = model.peek();
      if (!t || !lists.upcoming.includes(t)) return null;
      // The day it really is: a list still showing yesterday must not date it then.
      if (day.peek() !== dayNow()) turn();
      // One turn, so one store transaction: the day and the place together, and a neighbour's key when one has to make room.
      batch(() => {
        for (const [row, order] of moveKeys(model.peek().lists.today, id, before)) engine.write('task', row, row === id ? { due: dayNow(), order } : { order });
      });
      return { due: t.due, order: t.order };
    },

    moveBack(id, was) {
      if (task(id) && (was.due === null || isDay(was.due)) && typeof was.order === 'string') engine.write('task', id, { due: was.due, order: was.order });
    },

    addSubtask(parent, title) {
      const name = title.trim();
      const of = task(parent);
      // One level: a subtask has none of its own.
      if (!name || !of || of.parent !== null) return null;
      const id = env.id();
      engine.write('task', id, { parent, title: name, order: atEnd(model.peek().lists.subtasks.get(parent) ?? []) });
      return id;
    },

    editSubtask(id, fields) {
      const t = task(id);
      if (!t) return;
      const write: Record<string, unknown> = {};
      const title = fields.title?.trim();
      if (title) write.title = title;
      if (fields.done !== undefined && fields.done !== (t.done !== null)) write.done = fields.done ? engine.now() : null;
      if (Object.keys(write).length) engine.write('task', id, write);
    },

    addProject(name, color) {
      const title = projectName(name);
      const hue = asColor(color);
      if (!title || !hue) return null;
      const id = env.id();
      const keys = [...projectRows.peek().values()].map((p) => ({ order: typeof p.order === 'string' ? p.order : '' })).sort((a, b) => (a.order < b.order ? -1 : 1));
      engine.write('project', id, { name: title, color: hue, order: atEnd(keys) });
      return id;
    },

    editProject(id, fields) {
      const held = projectRows.peek().get(id);
      if (typeof held?.name !== 'string') return;
      const write: Record<string, unknown> = {};
      const name = projectName(fields.name);
      if (name) write.name = name;
      const hue = asColor(fields.color);
      if (hue) write.color = hue;
      if (fields.archived !== undefined && fields.archived !== (typeof held.archived === 'number')) write.archived = fields.archived ? engine.now() : null;
      if (Object.keys(write).length) engine.write('project', id, write);
    },

    removeProject(id) {
      const held = projectRows.peek().get(id);
      if (typeof held?.name === 'string' && typeof held.deleted !== 'number') engine.write('project', id, { deleted: engine.now() });
    },

    restoreProject(id) {
      if (typeof projectRows.peek().get(id)?.deleted === 'number') engine.write('project', id, { deleted: null });
    },

    setTarget(laps) {
      if (Number.isFinite(laps)) engine.write('settings', 'current', { day_target: Math.max(0, Math.floor(laps)) });
    },

    close() {
      stopRoll();
      stopPulse();
      cancelPulse();
      clock.close();
    },
  };
  return today;
}
