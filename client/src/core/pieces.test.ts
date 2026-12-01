import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pieces } from './pieces.ts';
import { IDLE, act, asTimer } from './timer.ts';

describe('pieces', () => {
  it('no pauses, one piece; each pause inside the lap cuts it, in order', () => {
    assert.deepEqual(pieces(0, 100), [[0, 100]]);
    assert.deepEqual(pieces(0, 100, []), [[0, 100]]);
    assert.deepEqual(pieces(0, 100, [[10, 20], [50, 60]]), [[0, 10], [20, 50], [60, 100]]);
  });

  it('a pause at either end leaves no empty piece', () => {
    assert.deepEqual(pieces(0, 100, [[0, 20]]), [[20, 100]]);
    assert.deepEqual(pieces(0, 100, [[80, 100]]), [[0, 80]]);
  });

  it('a pause outside the lap, backwards or out of order is drawn through', () => {
    assert.deepEqual(pieces(0, 100, [[-10, 5], [30, 20], [90, 120]]), [[0, 100]]);
    assert.deepEqual(pieces(0, 100, [[50, 60], [10, 20]]), [[0, 50], [60, 100]]);
  });
});

describe('a timer state with pauses', () => {
  const lap = act(IDLE, { do: 'start', phase: 'work', run: 'r', task: null, planned_ms: 1500000 }, 1800000000000);

  it('a malformed pauses is dropped and the timer stands; a good one is kept', () => {
    assert.deepEqual(asTimer({ ...lap, pauses: [[1, 'x']] }), lap);
    assert.deepEqual(asTimer({ ...lap, pauses: 'no' }), lap);
    assert.deepEqual(asTimer({ ...lap, pauses: [[1, 2]] }), { ...lap, pauses: [[1, 2]] });
  });

  it('an extend keeps the pauses; a resume when not paused adds none', () => {
    const paused = act(lap, { do: 'pause' }, 1800000060000);
    const resumed = act(paused, { do: 'resume' }, 1800000120000);
    assert.deepEqual(act(resumed, { do: 'extend', ms: 300000 }, 1800000180000).pauses, [[1800000060000, 1800000120000]]);
    assert.equal(act(resumed, { do: 'resume' }, 1800000180000), resumed);
  });
});
