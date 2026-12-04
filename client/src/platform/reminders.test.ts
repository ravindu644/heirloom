// When reminders fall, in the device's own zone: planned days, today when not done, summer time,
// stable ids, and the cap.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FIRST_ID, FIRST_TASK_ID, LAST_ID, LAST_TASK_ID, MAX_DUE, isReminderId, upcoming } from './reminders.ts';

const habit = (id: string, time: string, days = 0b1111111, doneToday = false) => ({ habit: id, title: id, body: '', time, days, doneToday });
const local = (ms: number) => new Date(ms).toString().slice(0, 21);

describe('upcoming reminders', () => {
  process.env.TZ = 'Asia/Colombo';
  // Tuesday 24 November 2026, 10:00 in Colombo.
  const now = Date.UTC(2026, 10, 24, 4, 30);

  it('skips today when done, keeps it when not, and a day the habit is not planned gets none', () => {
    assert.equal(local(upcoming([habit('a', '18:00')], now)[0]!.at), 'Tue Nov 24 2026 18:00');
    assert.equal(local(upcoming([habit('a', '18:00', 0b1111111, true)], now)[0]!.at), 'Wed Nov 25 2026 18:00');
    // Weekends only: Saturday and Sunday, twice in fourteen days.
    assert.deepEqual(upcoming([habit('a', '09:00', 0b1100000)], now).map((d) => local(d.at)), [
      'Sat Nov 28 2026 09:00', 'Sun Nov 29 2026 09:00', 'Sat Dec 05 2026 09:00', 'Sun Dec 06 2026 09:00',
    ]);
  });

  it('a reminder keeps its id from one day to the next, and ids stay in their range and apart', () => {
    const today = upcoming([habit('a', '18:00'), habit('b', '18:00')], now);
    const tomorrow = upcoming([habit('a', '18:00'), habit('b', '18:00')], now + 86_400_000);
    const before = new Map(today.map((d) => [d.sig, d.id]));
    const shared = tomorrow.filter((d) => before.has(d.sig));
    assert.equal(shared.length, 26);
    assert.ok(shared.every((d) => before.get(d.sig) === d.id));
    assert.equal(new Set(today.map((d) => d.id)).size, today.length);
    assert.ok(today.every((d) => d.id >= FIRST_ID && d.id <= LAST_ID));
  });

  it('a habit time that is not a time, or no planned days, gives nothing', () => {
    assert.deepEqual(upcoming([habit('a', '7:30'), habit('b', '25:00'), habit('c', '08:00', 0)], now), []);
  });

  it('keeps the nearest when there are too many', () => {
    const many = upcoming(Array.from({ length: 40 }, (_, i) => habit(`h${i}`, '20:00')), now);
    assert.equal(many.length, MAX_DUE);
    assert.ok(many.every((d, i) => i === 0 || many[i - 1]!.at <= d.at));
  });

  it('follows the wall clock across summer time', () => {
    process.env.TZ = 'Europe/London';
    try {
      // Tuesday 20 October 2026; summer time ends on Sunday the 25th.
      const due = upcoming([habit('a', '07:30')], Date.UTC(2026, 9, 20, 12));
      assert.ok(due.every((d) => local(d.at).endsWith('07:30')));
      const utcHours = new Set(due.map((d) => new Date(d.at).getUTCHours()));
      assert.deepEqual([...utcHours].sort(), [6, 7]);
    } finally {
      process.env.TZ = 'Asia/Colombo';
    }
  });

  it('a habit kept several times a day: one entry per time, ids apart, and 20 such habits held to the cap, nearest first', () => {
    const times = ['08:00', '12:00', '16:00', '20:00'];
    const set = Array.from({ length: 20 }, (_, h) => times.map((time, k) => habit(`habit${h}#${k}`, time))).flat();
    const due = upcoming(set, now);
    // 20 habits x 4 times x 14 days is 1120; Android takes 500 alarms from an app, we hold 400.
    assert.equal(due.length, MAX_DUE);
    assert.ok(due.every((d, i) => i === 0 || due[i - 1]!.at <= d.at));
    assert.equal(new Set(due.map((d) => d.id)).size, due.length);
    // The nearest 400 reach five days ahead: the rest come in as these pass.
    assert.equal(local(due.at(-1)!.at), 'Sun Nov 29 2026 08:00');
  });

  it('a place done today drops only its own reminder', () => {
    const set = [habit('h#0', '12:00'), habit('h#1', '16:00', 0b1111111, true), habit('h#2', '20:00')];
    const today = upcoming(set, now).filter((d) => local(d.at).startsWith('Tue Nov 24'));
    assert.deepEqual(today.map((d) => local(d.at)), ['Tue Nov 24 2026 12:00', 'Tue Nov 24 2026 20:00']);
  });

  describe('a task', () => {
    const task = (id: string, time: string, day: string) => ({ habit: id, title: id, body: '', time, days: 127, doneToday: false, day });

    it('is reminded once, at its time on its day, whatever its days say', () => {
      assert.deepEqual(upcoming([task('t1', '15:30', '2026-11-26')], now).map((d) => local(d.at)), ['Thu Nov 26 2026 15:30']);
      assert.deepEqual(upcoming([{ ...task('t1', '15:30', '2026-11-26'), days: 0 }], now).length, 1);
    });

    it('never for a moment already past', () => {
      assert.deepEqual(upcoming([task('t1', '09:00', '2026-11-24')], now), []);
      assert.deepEqual(upcoming([task('t1', '11:00', '2026-11-24')], now).map((d) => local(d.at)), ['Tue Nov 24 2026 11:00']);
      assert.deepEqual(upcoming([task('t1', '15:30', '2026-11-23')], now), []);
    });

    it('a day beyond the window waits until it comes in', () => {
      assert.deepEqual(upcoming([task('t1', '08:00', '2026-12-08')], now), []);
      assert.equal(upcoming([task('t1', '08:00', '2026-12-07')], now).length, 1);
      // A week on, the 8th is inside.
      assert.equal(upcoming([task('t1', '08:00', '2026-12-08')], now + 7 * 86_400_000).length, 1);
    });

    it('a day that is not a day, or a time that is not a time, gives nothing', () => {
      assert.deepEqual(upcoming([task('a', '15:30', '2026-02-30'), task('b', '15:30', 'tomorrow'), task('c', '3pm', '2026-11-26')], now), []);
    });

    it('takes ids of its own: never a habit\'s, even with the same id string, and the same id next time', () => {
      const set = [habit('x', '15:30'), task('x', '15:30', '2026-11-26'), ...Array.from({ length: 50 }, (_, i) => task(`t${i}`, '16:00', '2026-11-27'))];
      const due = upcoming(set, now);
      const tasks = due.filter((d) => d.id >= FIRST_TASK_ID);
      const habits = due.filter((d) => d.id < FIRST_TASK_ID);
      assert.equal(tasks.length, 51);
      assert.ok(tasks.every((d) => d.id <= LAST_TASK_ID && isReminderId(d.id)));
      assert.ok(habits.every((d) => d.id >= FIRST_ID && d.id <= LAST_ID));
      assert.equal(new Set(due.map((d) => d.id)).size, due.length);
      const again = upcoming(set, now + 3_600_000);
      assert.deepEqual(again.filter((d) => d.id >= FIRST_TASK_ID).map((d) => d.id).sort(), tasks.map((d) => d.id).sort());
    });

    it('carries its lines through, and other lines are another notification', () => {
      const note = { ...task('morning-2026-11-25', '07:00', '2026-11-25'), lines: ['Viva practice', 'Pointers'] };
      const [due] = upcoming([note], now);
      assert.deepEqual(due!.lines, ['Viva practice', 'Pointers']);
      assert.equal(upcoming([task('t1', '15:30', '2026-11-26')], now)[0]!.lines, undefined);
      // The body may say the same ("A, B and 3 more") while a title in the list changed: sent again.
      const [renamed] = upcoming([{ ...note, lines: ['Viva practice', 'Pointers, chapter 3'] }], now);
      assert.equal(renamed!.id, due!.id);
      assert.notEqual(renamed!.sig, due!.sig);
    });

    it('a repeating series planned days ahead keeps its id and sig once the day\'s row is written', () => {
      // Before: Wednesday's and Thursday's rows are planned under the ids they will have. After
      // the new day writes Wednesday's row, that row is the same reminder, under the same key.
      const planned = [task('walk-11-25', '18:00', '2026-11-25'), task('walk-11-26', '18:00', '2026-11-26'), { ...task('morning-2026-11-25', '07:00', '2026-11-25'), lines: ['walk'] }];
      const before = upcoming(planned, now);
      const after = upcoming(planned, now + 86_400_000);
      const was = new Map(before.map((d) => [d.sig, d.id]));
      const kept = after.filter((d) => was.has(d.sig));
      assert.equal(kept.length, 2);
      assert.ok(kept.every((d) => was.get(d.sig) === d.id));
      assert.equal(new Set(before.map((d) => d.id)).size, before.length);
    });
  });
});
