import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { asTask, mornings, rolled, timedAhead } from './today.ts';

const IST = 330;
const task = (id: string, row: Record<string, unknown>) => asTask(id, { title: id, ...row })!;
// A daily task set on Monday 2026-11-23 at 18:00, and the app not opened since.
const read = task('read', { due: '2026-11-23', repeat: { every: 'day' }, time: '18:00', estimate: 2 });

describe('timedAhead', () => {
  it('a series not rolled yet: today\'s row too, under its own id; once rolled, today is held and no longer ahead', () => {
    assert.deepEqual(timedAhead([read], '2026-11-25', 3, IST), [
      { id: 'read-20261125', title: 'read', day: '2026-11-25', time: '18:00' },
      { id: 'read-20261126', title: 'read', day: '2026-11-26', time: '18:00' },
      { id: 'read-20261127', title: 'read', day: '2026-11-27', time: '18:00' },
    ]);
    const after = rolled([read], '2026-11-25', IST);
    assert.deepEqual(timedAhead(after, '2026-11-25', 3, IST).map((t) => t.id), ['read-20261126', 'read-20261127']);
  });

  it('a day whose row is held, done or deleted, gives none; one deleted ahead is written again, so it does', () => {
    const done = task('read-20261126', { due: '2026-11-26', repeat: { every: 'day' }, time: '18:00', done: 1 });
    assert.deepEqual(timedAhead([read, done], '2026-11-25', 3, IST).map((t) => t.day), ['2026-11-27']);
    const undone = { ...done, done: null, deleted: Date.parse('2026-11-25T12:00:00Z') };
    assert.deepEqual(timedAhead([read, undone], '2026-11-25', 3, IST).map((t) => t.day), ['2026-11-25', '2026-11-26', '2026-11-27']);
  });

  it('ended, or no time, nothing', () => {
    assert.deepEqual(timedAhead([{ ...read, deleted: 1 }], '2026-11-25', 3, IST), []);
    assert.deepEqual(timedAhead([{ ...read, repeat: null }], '2026-11-25', 3, IST), []);
    assert.deepEqual(timedAhead([{ ...read, time: null }], '2026-11-25', 3, IST), []);
  });
});

describe('mornings', () => {
  it('each day\'s Today as the new day would leave it: the series at 0 laps, an overdue one-off carried with its laps left, empty days left out', () => {
    const essay = task('essay', { due: '2026-11-24', estimate: 3, order: 'W' });
    const laps = (id: string) => ({ read: 2, essay: 1 })[id] ?? 0;
    assert.deepEqual(mornings([read, essay], '2026-11-24', 2, IST, laps), [
      { day: '2026-11-24', titles: ['read', 'essay'], laps: 2 + 2 },
      { day: '2026-11-25', titles: ['read', 'essay'], laps: 2 + 2 },
    ]);
    assert.deepEqual(mornings([{ ...read, repeat: null }], '2026-11-24', 2, IST, laps), [
      { day: '2026-11-24', titles: ['read'], laps: 0 },
      { day: '2026-11-25', titles: ['read'], laps: 0 },
    ]);
    assert.deepEqual(mornings([{ ...read, repeat: null, done: 1 }], '2026-11-24', 2, IST, laps), []);
  });
});
