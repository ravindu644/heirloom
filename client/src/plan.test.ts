import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IDLE, act, view } from './core/timer.ts';
import type { TimerState } from './core/timer.ts';
import { isPaused } from './platform/notifier.ts';
import { readFileSync } from 'node:fs';
import { asTask, mornings, plan as lists, roll, timedAhead } from './core/today.ts';
import { keptRows, morningNotes, morningWords, planFor, startFrom } from './plan.ts';
import { result, ring } from './ui/strings.ts';

const MIN = 60000;
const T0 = Date.UTC(2026, 10, 24, 10);
const lengths = { short_ms: 5 * MIN, long_ms: 15 * MIN };
const lapOn = (from: TimerState, task: string | null, now = T0) => act(from, { do: 'start', phase: 'work', run: 'w', task, planned_ms: 25 * MIN }, now);
const plan = (state: TimerState, now: number, on?: { title: string; laps: number; estimate: number | null }, ahead = 0, today = 1, chosen?: string | null) =>
  planFor({ state, view: view(state, now), on, today, lengths, ahead, chosen });

test('nothing running plans nothing', () => {
  assert.equal(plan(IDLE, T0), null);
});

test('a lap on a task: the countdown and the bell both count the task, the title last', () => {
  const state = lapOn(IDLE, 'essay');
  const ring = plan(state, T0 + MIN, { title: 'Essay draft', laps: 0, estimate: 3 }, 2000);
  assert.ok(ring && !isPaused(ring));
  assert.equal(ring.during, 'Lap 1, 3 estimated: Essay draft');
  assert.equal(ring.title, 'Lap 1 done: Essay draft');
  assert.equal(ring.body, result.take(5 * MIN));
  assert.deepEqual(ring.actions, { pause: 'Pause', resume: 'Resume', stop: 'Stop', run: 'w' }, 'a lap has Pause, and no Start the next lap now');
  // The end is moved from the server's clock to the device's.
  assert.equal(ring.at, T0 + 25 * MIN - 2000);
  assert.deepEqual(ring.push, { run: 'w', at: T0 + 25 * MIN });
});

test('the estimate changed while the lap runs: other words, the same bell', () => {
  const state = lapOn(IDLE, 'essay');
  const before = plan(state, T0 + MIN, { title: 'Essay draft', laps: 0, estimate: 4 });
  const after = plan(state, T0 + 2 * MIN, { title: 'Essay draft', laps: 0, estimate: 2 });
  assert.ok(before && !isPaused(before) && after && !isPaused(after));
  assert.equal(after.during, 'Lap 1, 2 estimated: Essay draft');
  assert.equal(after.at, before.at);
  assert.equal(after.title, before.title);
});

test('a task with no estimate, and a lap past the estimate, read plainly', () => {
  const state = lapOn(IDLE, 'essay');
  const none = plan(state, T0, { title: 'Essay draft', laps: 0, estimate: null });
  const past = plan(state, T0, { title: 'Essay draft', laps: 3, estimate: 2 });
  assert.equal(none?.during, 'Lap 1: Essay draft');
  assert.equal(past?.during, 'Lap 4, 2 estimated: Essay draft');
});

test('a lap for nothing in particular, or on a task this device does not hold open: the lap of the day, and no word of the set', () => {
  // The second lap of the set, the third of the day.
  const second = lapOn(act(lapOn(IDLE, null), { do: 'stop' }, T0 + MIN), null, T0 + 2 * MIN);
  const ring = plan(second, T0 + 3 * MIN, undefined, 0, 3);
  assert.ok(ring && !isPaused(ring));
  assert.equal(ring.during, 'Lap 3 today');
  assert.equal(ring.title, 'Lap done.');
  assert.doesNotMatch(JSON.stringify(ring), /set|of 4/);
});

test('a lap begun before midnight, on no task, is a lap of today: it ends today', () => {
  const ring = plan(lapOn(IDLE, null), T0 + MIN, undefined, 0, 1);
  assert.equal(ring?.during, 'Lap 1 today');
});

test('the fourth lap in a row earns the long break, at the length given', () => {
  const fourth: TimerState = { ...lapOn(IDLE, null), set_index: 3 };
  const ring = plan(fourth, T0);
  assert.ok(ring && !isPaused(ring));
  assert.equal(ring.body, result.take(15 * MIN));
});

test('paused: no bell, the time left standing still, Resume and Stop', () => {
  const state = act(lapOn(IDLE, 'essay'), { do: 'pause' }, T0 + 12 * MIN + 26000);
  const still = plan(state, T0 + 40 * MIN, { title: 'Essay draft', laps: 0, estimate: 3 });
  assert.ok(still && isPaused(still));
  assert.equal(still.during, 'Lap 1, 3 estimated: Essay draft');
  assert.equal(still.left, 'Paused, 12:34 left');
  assert.equal(still.actions?.resume, 'Resume');
  // Resumed, the bell is planned again, later by the pause.
  const again = plan(act(state, { do: 'resume' }, T0 + 40 * MIN), T0 + 40 * MIN, { title: 'Essay draft', laps: 0, estimate: 3 });
  assert.ok(again && !isPaused(again));
  assert.equal(again.at, T0 + 25 * MIN + (40 * MIN - 12 * MIN - 26000));
});

test('a break: its name, what is next said with its noun, and the way out worded as Focus words it', () => {
  const rest = act(lapOn(IDLE, 'essay'), { do: 'start', phase: 'short', run: 'b', task: null, planned_ms: 5 * MIN }, T0 + 25 * MIN);
  const ring = plan(rest, T0 + 26 * MIN);
  assert.ok(ring && !isPaused(ring));
  assert.equal(ring.during, 'Short break');
  assert.equal(ring.title, 'Break over.');
  assert.equal(ring.body, 'Time for the next lap.');
  assert.equal(ring.actions?.stop, 'Done for now');
  // Focus has no Pause in a break: the notification offers what Focus does in its place.
  assert.equal(ring.actions?.next, 'Start the next lap now');
  assert.equal(ring.actions?.pause, undefined, 'a break never pauses');
  assert.equal(ring.actions?.task, null, 'no task chosen: the next lap is on none');
});

test("a break's Start the next lap now carries the task Focus would start, for the server to apply", () => {
  const rest = act(lapOn(IDLE, 'essay'), { do: 'start', phase: 'short', run: 'b', task: null, planned_ms: 5 * MIN }, T0 + 25 * MIN);
  const ring = plan(rest, T0 + 26 * MIN, undefined, 0, 1, 'maths');
  assert.equal(ring?.actions?.task, 'maths');
  const lap = plan(lapOn(IDLE, 'essay'), T0 + MIN, undefined, 0, 1, 'maths');
  assert.ok(lap && !isPaused(lap));
  assert.equal(lap.actions?.task, undefined, 'a lap starts nothing');
});

test('a lap whose bell has gone and is not yet answered still has its plan, for the moment the alarm is due', () => {
  const state = lapOn(IDLE, null);
  const ring = plan(state, T0 + 26 * MIN);
  assert.ok(ring && !isPaused(ring));
  assert.equal(ring.at, T0 + 25 * MIN);
});

test('the morning note: one per day with tasks at the set time, every title in its lines, none when it is off', () => {
  const days = [{ day: '2026-11-25', titles: ['Viva practice', 'Pointers', 'Laundry'], laps: 5 }, { day: '2026-11-26', titles: ['Pointers'], laps: 0 }];
  assert.deepEqual(morningNotes(days, null), []);
  const notes = morningNotes(days, '07:00');
  assert.deepEqual(notes.map((n) => [n.habit, n.day, n.time, n.lines]), [
    ['morning-2026-11-25', '2026-11-25', '07:00', ['Viva practice', 'Pointers', 'Laundry']],
    ['morning-2026-11-26', '2026-11-26', '07:00', ['Pointers']],
  ]);
  assert.equal(notes[0]!.title, ring.morningTitle(3, 5));
  assert.equal(notes[0]!.body, ring.morningBody(days[0]!.titles));
});

test("the morning note's templates for the phone's service say what the page says, for every count and title", () => {
  const w = morningWords();
  const fill = (t: string, slots: Record<string, string>) => t.replace(/\{(\w+)\}/g, (all, k: string) => slots[k] ?? all);
  const title = (t: number, l: number) => (t === 1 ? w.tasks[0]! : fill(w.tasks[1]!, { t: String(t) })) + (l === 0 ? '' : l === 1 ? w.laps[0]! : fill(w.laps[1]!, { l: String(l) }));
  const body = (titles: string[]) => fill(w.titles[Math.min(titles.length, 3) - 1]!, { a: titles[0]!, b: titles[1] ?? '', n: String(titles.length - 2) });
  for (let t = 1; t <= 40; t++) for (let l = 0; l <= 40; l++) assert.equal(title(t, l), ring.morningTitle(t, l));
  const names = ['Read {b}', 'Gym', '3 more things', 'Essay', 'Laundry'];
  for (let n = 1; n <= names.length; n++) assert.equal(body(names.slice(0, n)), ring.morningBody(names.slice(0, n)));
});

test("the rows the phone's service is handed plan what all of them plan, in every roll and remind case", () => {
  const today = JSON.parse(readFileSync(new URL('../../contracts/fixtures/today.json', import.meta.url), 'utf8'));
  for (const c of [...today.roll, ...today.remind]) {
    const all = (c.tasks as ({ id: string } & Record<string, unknown>)[]).map((row) => asTask(row.id, row)!);
    const kept = keptRows(all, c.utc_offset_min);
    const some = all.filter((t) => kept.has(t.id));
    const ids = (ts: { id: string }[]) => ts.map((t) => t.id);
    for (let d = 0; d < 14; d++) {
      const day = new Date(Date.parse(c.today) + d * 86400000).toISOString().slice(0, 10);
      assert.deepEqual(roll(some, day, c.utc_offset_min), roll(all, day, c.utc_offset_min), `${c.name}: roll ${day}`);
      const [a, b] = [lists(all, day, 0, c.utc_offset_min, c.running ?? null), lists(some, day, 0, c.utc_offset_min, c.running ?? null)];
      assert.deepEqual([ids(b.today), ids(b.upcoming)], [ids(a.today), ids(a.upcoming)], `${c.name}: lists ${day}`);
    }
    assert.deepEqual(timedAhead(some, c.today, 14, c.utc_offset_min), timedAhead(all, c.today, 14, c.utc_offset_min), c.name);
    assert.deepEqual(mornings(some, c.today, 14, c.utc_offset_min, () => 0), mornings(all, c.today, 14, c.utc_offset_min, () => 0), c.name);
  }
});

test("a reminder's Start on the page: never over a lap counting or paused; in place of a break; no task for one done", () => {
  const counting = lapOn(IDLE, 'other');
  const paused = act(counting, { do: 'pause' }, T0 + MIN);
  const rung = counting;
  const brk = act(act(counting, { do: 'stop' }, T0 + 26 * MIN), { do: 'start', phase: 'short', run: 's', task: null, planned_ms: 5 * MIN }, T0 + 26 * MIN);
  const essay = asTask('essay', { title: 'Essay', done: null })!;
  assert.equal(startFrom(counting, view(counting, T0 + MIN), 'essay', essay), false);
  assert.equal(startFrom(paused, view(paused, T0 + 2 * MIN), 'essay', essay), false);
  assert.equal(startFrom(rung, view(rung, T0 + 26 * MIN), 'essay', essay), 'essay');
  assert.equal(startFrom(brk, view(brk, T0 + 27 * MIN), 'essay', essay), 'essay');
  assert.equal(startFrom(IDLE, view(IDLE, T0), 'task-read-20261206', null), 'task-read-20261206');
  assert.equal(startFrom(IDLE, view(IDLE, T0), 'essay', { ...essay, done: T0 }), null);
});
