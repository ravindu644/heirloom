// A tap the server applies (protocol section 6): the phone's notification buttons go to
// POST /api/timer, because the app's page may be asleep when they are tapped. The server acts as
// the device that asked, and every device hears it at once, the asker's own page included.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { eventStamp, stampMs } from '../../client/src/core/hlc.ts';
import { localDay } from '../../client/src/core/stats.ts';
import { createFocus } from '../../client/src/sync/focus.ts';
import { account, converge, inStep, offline, online, serverRows, signedIn, sleep, startServer, stopAll, until } from './harness.ts';
import type { Device, Server } from './harness.ts';

let server: Server;
before(async () => {
  server = await startServer();
});
const open: { close(): void }[] = [];
after(async () => {
  for (const o of open) o.close();
  await stopAll();
  await server.stop();
});

const MIN = 60000;
const schedule = (run: () => void, ms: number) => {
  const t = setTimeout(run, ms);
  return () => clearTimeout(t);
};
const hex32 = () => Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');

let names = 0;
/** One account: the phone, whose buttons ask the server, and the laptop that listens. */
async function pair(tag: string) {
  const name = `${tag}${++names}`;
  const phone = await account(server, name);
  const laptop = await signedIn(server, name);
  await converge([phone, laptop]);
  return { name, phone, laptop };
}

/** What the phone's service sends: the kept token and device, never through the page's engine. */
async function tap(d: Device, body: Record<string, unknown>) {
  const link = d.engine.link.value!;
  const res = await fetch(`${server.url}/api/timer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: link.token, device: link.device, ...body }),
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

/** A timer state, as a device writes it: written on `d` and sent, so the server holds it. */
async function holds(d: Device, state: Record<string, unknown>, all: Device[]) {
  d.engine.write('timer', 'current', { state: { task: null, paused_at: null, paused_ms: 0, set_index: 0, ...state } });
  await converge(all);
  return d.engine.stamp('timer', 'current', 'state')!;
}

const timerOf = (d: Device) => d.engine.timer.value as any;
const stampOf = (d: Device) => d.engine.stamp('timer', 'current', 'state');

/** Every cell of a row that came in over this device's socket, frame by frame. */
const heard = (d: Device, dataset: string, row: string) =>
  d.net.frames.filter((f) => f.dir === 'in' && f.msg.type === 'cells').map((f) => (f.msg.cells as any[]).filter((c) => c.dataset === dataset && c.row === row));

test('pause, then resume, from the phone\'s buttons: the laptop and the phone\'s own page each see the new state within a second, stamped as the phone', async (t) => {
  const { phone, laptop } = await pair('tap_pause');
  const run = hex32();
  const before = await holds(laptop, { phase: 'work', run, started: Date.now() - 2 * MIN, planned_ms: 25 * MIN }, [phone, laptop]);

  let asked = performance.now();
  const paused = await tap(phone, { act: 'pause', run });
  assert.equal(paused.status, 200, `pause: ${paused.status} ${JSON.stringify(paused.body)}`);
  assert.equal(paused.body.state.run, run);
  assert.equal(typeof paused.body.state.paused_at, 'number', 'the reply is not paused');
  assert.ok(paused.body.stamp.endsWith(phone.engine.device), `the stamp ${paused.body.stamp} is not the phone's`);
  assert.ok(paused.body.stamp > before, 'the stamp is not newer than the cell it replaces');
  for (const [who, d] of [['laptop', laptop], ['phone', phone]] as const) {
    await until(() => stampOf(d) === paused.body.stamp, 1000, `the ${who} did not hear the pause within a second`);
    t.diagnostic(`pause heard on the ${who} ${(performance.now() - asked).toFixed(0)} ms after the tap`);
    assert.deepEqual(timerOf(d), paused.body.state, `the ${who} shows another state than the reply`);
  }

  await sleep(400);
  asked = performance.now();
  const resumed = await tap(phone, { act: 'resume', run });
  assert.equal(resumed.status, 200, `resume: ${resumed.status} ${JSON.stringify(resumed.body)}`);
  const s = resumed.body.state;
  assert.equal(s.paused_at, null);
  assert.ok(s.paused_ms >= 400, `paused_ms ${s.paused_ms} for a pause of 400 ms or more`);
  // The pause, kept for drawing: from where it began to where it ended, the total its length.
  assert.deepEqual(s.pauses, [[paused.body.state.paused_at, paused.body.state.paused_at + s.paused_ms]]);
  for (const [who, d] of [['laptop', laptop], ['phone', phone]] as const) {
    await until(() => stampOf(d) === resumed.body.stamp, 1000, `the ${who} did not hear the resume within a second`);
    t.diagnostic(`resume heard on the ${who} ${(performance.now() - asked).toFixed(0)} ms after the tap`);
    assert.deepEqual(timerOf(d), s);
  }
});

test('a button drawn for another run: 409 run with the timer as it stands, and nothing written', async () => {
  const { name, phone, laptop } = await pair('tap_stale');
  const run = hex32();
  const stamp = await holds(laptop, { phase: 'work', run, started: Date.now() - 2 * MIN, planned_ms: 25 * MIN }, [phone, laptop]);
  const state = timerOf(laptop);

  for (const act of ['pause', 'stop', 'break', 'next', 'rest']) {
    const res = await tap(phone, { act, run: hex32() });
    assert.equal(res.status, 409, `${act} on a stale run: ${res.status}`);
    assert.equal(res.body?.error, 'run', `${act}: ${JSON.stringify(res.body)}`);
    assert.deepEqual(res.body.state, state, `${act}: the 409 does not carry the timer as it stands`);
    assert.equal(res.body.stamp, stamp, `${act}: the 409 does not carry the timer's stamp`);
  }
  await sleep(300);
  assert.equal(stampOf(laptop), stamp, 'a refused tap moved the timer');
  assert.equal((await serverRows(server, name, 'session')).size, 0, 'a refused tap wrote a row');

  assert.equal((await tap(phone, { act: 'jump', run })).status, 400, 'an unknown act');
  assert.equal((await tap(phone, { act: 'pause' })).status, 400, 'no run');
  const wrong = await fetch(`${server.url}/api/timer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: 'not-a-token', device: phone.engine.device, act: 'pause', run }),
  });
  assert.equal(wrong.status, 401, 'a wrong token');
  assert.equal((await wrong.json()).error, 'token');
});

test('stop with the phone\'s page asleep writes the lap\'s row once, in the same push as the timer, stamped as the stop; neither page writes it again', async () => {
  const { name, phone, laptop } = await pair('tap_stop');
  // As the app runs on both: Focus watching the timer, ready to close a run it sees end.
  const focus = (d: Device) => {
    const f = createFocus(d.engine, { utcOffsetMin: () => 0, runId: hex32, schedule });
    open.push(f);
    return f;
  };
  focus(phone);
  focus(laptop);
  const run = hex32();
  const now = Date.now();
  const pauses = [[now - 150000, now - 120000]];
  await holds(laptop, { phase: 'work', run, started: now - 3 * MIN, paused_ms: 30000, pauses, planned_ms: 25 * MIN }, [phone, laptop]);
  offline(phone);

  const t0 = Date.now();
  const res = await tap(phone, { act: 'stop', run });
  const t1 = Date.now();
  assert.equal(res.status, 200, `stop: ${res.status} ${JSON.stringify(res.body)}`);
  assert.equal(res.body.state.phase, 'idle');
  // Lap 1 was stopped after a minute: it had its place, the next is lap 2.
  assert.equal(res.body.state.set_index, 1);
  await until(() => stampOf(laptop) === res.body.stamp, 1000, 'the laptop did not hear the stop within a second');

  // The phone's page wakes later, still showing the lap, and hears that it ended.
  online(phone);
  await until(() => inStep(phone.engine) && timerOf(phone).phase === 'idle', 8000, 'the phone\'s page never caught up');
  await converge([phone, laptop]);
  await sleep(500);
  await converge([phone, laptop]);

  const row = (await serverRows(server, name, 'session')).get(run);
  assert.ok(row, 'the stop wrote no row');
  const { id, ended, ...rest } = row;
  assert.ok((ended as number) >= t0 - 5 && (ended as number) <= t1 + 5, `ended ${ended} is not the moment of the stop`);
  assert.deepEqual(rest, { kind: 'work', task: null, started: now - 3 * MIN, planned_ms: 25 * MIN, paused_ms: 30000, pauses, outcome: 'stopped', device: phone.engine.device });
  for (const d of [phone, laptop]) {
    for (const field of Object.keys(rest).concat('ended')) assert.equal(d.engine.stamp('session', run, field), res.body.stamp, `session/${field} is not stamped as the stop`);
  }
  // Once: the laptop heard the row in one frame, with the timer cell, and nobody pushed it again.
  const frames = heard(laptop, 'session', run).filter((cells) => cells.length);
  assert.equal(frames.length, 1, `the row came in ${frames.length} frames`);
  const withTimer = laptop.net.frames.find((f) => f.dir === 'in' && f.msg.type === 'cells' && f.msg.cells.some((c: any) => c.row === run && c.dataset === 'session'));
  assert.ok(withTimer!.msg.cells.some((c: any) => c.dataset === 'timer' && c.stamp === res.body.stamp), 'the row and the timer did not come as one push');
  for (const [who, d] of [['phone', phone], ['laptop', laptop]] as const) {
    const pushed = d.net.frames.filter((f) => f.dir === 'out' && (f.msg.type === 'push' || f.msg.type === 'post') && (f.msg.cells ?? []).some((c: any) => c.dataset === 'session' && c.row === run));
    assert.equal(pushed.length, 0, `the ${who} wrote the row again`);
  }
});

test('break after a lap\'s bell: the lap\'s rang row stamped at the bell\'s cell, and the break the lap\'s task asks for', async (t) => {
  const { name, phone, laptop } = await pair('tap_break');
  // The task's own short break, not the account's.
  laptop.engine.write('settings', 'current', { short_ms: 4 * MIN });
  laptop.engine.write('task', 'thesis', { title: 'Thesis, chapter 2', short_ms: 7 * MIN });
  const run = hex32();
  const started = Date.now() - 30 * MIN;
  const written = await holds(laptop, { phase: 'work', run, task: 'thesis', started, planned_ms: 25 * MIN, set_index: 1 }, [phone, laptop]);

  const asked = performance.now();
  const res = await tap(phone, { act: 'break', run });
  assert.equal(res.status, 200, `break: ${res.status} ${JSON.stringify(res.body)}`);
  const s = res.body.state;
  assert.equal(s.phase, 'short');
  assert.equal(s.task, null, 'a break is for no task');
  assert.equal(s.planned_ms, 7 * MIN, 'not the task\'s own short break');
  assert.equal(s.set_index, 1, 'a break keeps the set_index');
  assert.match(s.run, /^[0-9a-f]{32}$/);
  assert.ok(Math.abs(s.started - Date.now()) < 2000, 'the break did not begin now');
  await until(() => stampOf(laptop) === res.body.stamp, 1000, 'the laptop did not hear the break within a second');
  t.diagnostic(`break heard on the laptop ${(performance.now() - asked).toFixed(0)} ms after the tap`);

  const row = (await serverRows(server, name, 'session')).get(run);
  assert.deepEqual(row, { id: run, kind: 'work', task: 'thesis', started, ended: started + 25 * MIN, planned_ms: 25 * MIN, paused_ms: 0, outcome: 'rang', device: phone.engine.device });
  // A bell's row is stamped when the timer cell that showed the run was written, counter 0, by the writer.
  await converge([phone, laptop]);
  assert.equal(laptop.engine.stamp('session', run, 'outcome'), eventStamp(stampMs(written), phone.engine.device));
});

test('next after a break\'s bell: the break\'s rang row, and a lap on the task named, as long as that task says', async () => {
  const { name, phone, laptop } = await pair('tap_next');
  laptop.engine.write('settings', 'current', { work_ms: 20 * MIN });
  laptop.engine.write('task', 'essay', { title: 'Essay on rivers', work_ms: 42 * MIN });
  const run = hex32();
  const started = Date.now() - 7 * MIN;
  const written = await holds(laptop, { phase: 'short', run, started, planned_ms: 5 * MIN, set_index: 1 }, [phone, laptop]);

  const res = await tap(phone, { act: 'next', run, task: 'essay' });
  assert.equal(res.status, 200, `next: ${res.status} ${JSON.stringify(res.body)}`);
  const s = res.body.state;
  assert.equal(s.phase, 'work');
  assert.equal(s.task, 'essay');
  assert.equal(s.planned_ms, 42 * MIN, 'not the task\'s own work_ms');
  assert.match(s.run, /^[0-9a-f]{32}$/);
  assert.notEqual(s.run, run);
  assert.ok(Math.abs(s.started - Date.now()) < 2000, 'the lap did not begin now');
  // After a short break at index 1, lap 3; unless the bell was on an earlier day (UTC, the harness's offset).
  assert.equal(s.set_index, localDay(started + 5 * MIN, 0) < localDay(Date.now(), 0) ? 0 : 2);
  await until(() => stampOf(laptop) === res.body.stamp && timerOf(laptop).run === s.run, 1000, 'the laptop did not hear the lap within a second');

  const row = (await serverRows(server, name, 'session')).get(run);
  assert.deepEqual(row, { id: run, kind: 'short', task: null, started, ended: started + 5 * MIN, planned_ms: 5 * MIN, paused_ms: 0, outcome: 'rang', device: phone.engine.device });
  await converge([phone, laptop]);
  assert.equal(laptop.engine.stamp('session', run, 'ended'), eventStamp(stampMs(written), phone.engine.device));
});

test('rest on the break an automatic start made (run + "_"): the break stops, and leaves its row', async () => {
  const { name, phone, laptop } = await pair('tap_rest');
  const run = hex32();
  const started = Date.now() - 90000;
  await holds(laptop, { phase: 'short', run: `${run}_`, started, planned_ms: 5 * MIN, set_index: 1 }, [phone, laptop]);

  const t0 = Date.now();
  const res = await tap(phone, { act: 'rest', run });
  assert.equal(res.status, 200, `rest: ${res.status} ${JSON.stringify(res.body)}`);
  assert.equal(res.body.state.phase, 'idle');
  assert.equal(res.body.state.set_index, 2, 'after a short break, the next lap is the one after');
  await until(() => stampOf(laptop) === res.body.stamp && timerOf(laptop).phase === 'idle', 1000, 'the laptop did not hear the rest within a second');

  // A break of a minute and a half, stopped: a row, with the stop's stamp.
  const row = (await serverRows(server, name, 'session')).get(`${run}_`);
  assert.ok(row, 'the break left no row');
  assert.equal(row.kind, 'short');
  assert.equal(row.outcome, 'stopped');
  assert.ok((row.ended as number) >= t0 - 5, 'ended is not the moment of the rest');
  await converge([phone, laptop]);
  assert.equal(laptop.engine.stamp('session', `${run}_`, 'outcome'), res.body.stamp);
});
