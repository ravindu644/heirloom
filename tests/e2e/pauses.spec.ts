// A lap keeps where its pauses were (protocol section 6, "Pauses"), for drawing only: the user's
// hour of dinner inside a lap was drawn as an hour of focus. The room's lane and Progress's day
// draw the gap; every number stays what it was without it. Real minutes cannot be waited, so a
// Node device of each account writes the laps with past times, as a device that lived them would.
// Two accounts hold the same laps, one with `pauses` and one without (an older build's): every
// figure must be the same for both.
import type { Page } from '@playwright/test';
import type { RoomMessage } from '../../client/src/sync/engine.ts';
import { serverRows, until } from '../sync/harness.ts';
import type { Device as Node } from '../sync/harness.ts';
import { accountWith, go, signIn, startButton, server, username } from './app.ts';
import { expect, test } from './devices.ts';

const MIN = 60000;
const HOUR = 60 * MIN;

// Someone's lane on the room's screen, by their name.
const lane = (page: Page, who: string) =>
  page.getByRole('region', { name: 'Who is focusing now' }).locator('article').filter({ has: page.locator('p b').getByText(who, { exact: true }) });
/** The blocks a lane draws, left to right in the order drawn, as % of its width. */
const blocks = (where: ReturnType<Page['locator']>) =>
  where.locator('[class*="_lap_"]').evaluateAll((els) => els.map((el) => ({ left: parseFloat((el as HTMLElement).style.left), width: parseFloat((el as HTMLElement).style.width) })));
const todaySaid = async (where: ReturnType<Page['locator']>) => /(\d+h(?: \d+m)?|\d+m) today/.exec((await where.innerText()).replace(/\s+/g, ' '))?.[1] ?? '';

// Both laps today, wherever this runs: the first began two hours ago.
const roomToday = () => Date.now() - new Date(new Date().toDateString()).getTime() > 2.5 * HOUR;

/**
 * Today's laps, the same for both accounts: one that rang two hours ago with a 20 minute pause
 * after its first 10, and one running now, begun 40 minutes ago, paused the same way and resumed.
 * With `drawn` false the pauses are left out, as a build before them wrote the laps.
 */
function seed(node: Node, t: number, drawn: boolean) {
  const done = t - 2 * HOUR;
  const live = t - 40 * MIN;
  node.engine.write('task', 'essay', { title: 'essay' });
  node.engine.write('session', 'paused-lap', {
    kind: 'work', task: 'essay', started: done, ended: done + 45 * MIN, planned_ms: 25 * MIN, paused_ms: 20 * MIN, outcome: 'rang', device: node.engine.device,
    ...(drawn && { pauses: [[done + 10 * MIN, done + 30 * MIN]] }),
  });
  node.engine.write('timer', 'current', {
    state: {
      phase: 'work', run: 'running-lap', task: null, started: live, paused_at: null, paused_ms: 20 * MIN, planned_ms: HOUR, set_index: 1,
      ...(drawn && { pauses: [[live + 10 * MIN, live + 30 * MIN]] }),
    },
  });
  return { done, live };
}
const sent = (node: Node) => until(() => node.engine.unsent.value === 0 && node.engine.sync.value === 'in-step', 10000, 'the laps were not sent');

test('a lap paused for 20 minutes and resumed: the room\'s lane and Progress\'s day draw it as two pieces with the gap where the pause was, and the room\'s "today", the day\'s minutes and its card say what they say without the gap', async ({ deviceA: viewer, deviceB: mine, deviceC: older }) => {
  test.skip(!roomToday(), 'too near midnight for a lap two hours ago today');
  test.setTimeout(90000);
  const t = Date.now();
  const [paused, plain, watcher] = [username('pz'), username('pzold'), username('pzview')];
  const [np, nq, nv] = [await accountWith(paused), await accountWith(plain), await accountWith(watcher)];
  const { done, live } = seed(np, t, true);
  seed(nq, t, false);
  await Promise.all([sent(np), sent(nq)]);

  // One room for the three, made from Node.
  const heard: RoomMessage[] = [];
  nv.engine.onRoom((msg) => void heard.push(structuredClone(msg)));
  const made = await nv.engine.request('/api/rooms/create', { name: 'study hall' });
  expect(made.ok).toBe(true);
  const room = (made as { data: { room: string } }).data.room;
  await until(() => heard.some((m) => m.type === 'room' && (m as any).room === room && (m as any).code), 5000, 'the room never came');
  const code = (heard.find((m) => (m as any).room === room && (m as any).code) as any).code;
  for (const n of [np, nq]) expect((await n.engine.request('/api/rooms/join', { code })).ok).toBe(true);

  // What the server says of each, at one server_time: the pieces, and the same totals.
  const member = (msg: any, name: string) => msg.members?.find((m: any) => m.name === name);
  await until(() => heard.some((m: any) => m.room === room && member(m, paused)?.run && member(m, plain)?.run), 5000, 'the room never showed both laps running');
  const msg = heard.findLast((m: any) => m.room === room && member(m, paused)?.run && member(m, plain)?.run) as any;
  const [p, q] = [member(msg, paused), member(msg, plain)];
  expect(p.laps, 'member.laps: the lap that rang, cut at its pause').toEqual([[done, done + 10 * MIN], [done + 30 * MIN, done + 45 * MIN]]);
  expect(q.laps, 'member.laps of a row with no pauses: one piece').toEqual([[done, done + 45 * MIN]]);
  expect(p.run.pieces, 'member.run.pieces: the running lap, cut at its pause, the last open').toEqual([[live, live + 10 * MIN], [live + 30 * MIN, null]]);
  expect(q.run.pieces).toEqual([[live, null]]);
  expect(p.today_ms, 'the lap that rang counts its 25 minutes, pauses or not').toBe(25 * MIN);
  expect(q.today_ms).toBe(25 * MIN);
  expect(p.run.ms, 'the running lap counts the same, pauses or not').toBe(q.run.ms);
  expect(Math.abs(p.run.ms - (msg.server_time - live - 20 * MIN))).toBeLessThan(1000);
  expect([p.week_ms, p.today_laps]).toEqual([q.week_ms, q.today_laps]);

  // The room on a screen: four blocks for the one with pauses, two for the other.
  await signIn(viewer.page, watcher);
  await expect(startButton(viewer.page)).toBeVisible();
  await go(viewer.page, 'Room');
  await expect(lane(viewer.page, paused).locator('[class*="_lap_"]')).toHaveCount(4, { timeout: 5000 });
  await expect(lane(viewer.page, plain).locator('[class*="_lap_"]')).toHaveCount(2);
  const [a1, a2, r1, r2] = await blocks(lane(viewer.page, paused));
  // The lap that rang spans 45 minutes on the lane: read the other lengths against it.
  const perMin = (a2!.left + a2!.width - a1!.left) / 45;
  const minutes = (pct: number) => Math.round(pct / perMin);
  expect([minutes(a1!.width), minutes(a2!.left - a1!.left - a1!.width), minutes(a2!.width)], 'the lap that rang: 10 minutes, a 20 minute gap, 15 minutes').toEqual([10, 20, 15]);
  expect([minutes(r1!.width), minutes(r2!.left - r1!.left - r1!.width)], 'the running lap: 10 minutes, then a 20 minute gap').toEqual([10, 20]);
  expect(r2!.width, 'the running lap is drawn on as far as now').toBeGreaterThan(perMin * 9);
  await expect.poll(async () => [await todaySaid(lane(viewer.page, paused)), await todaySaid(lane(viewer.page, plain))].join(' / '), { message: 'the room\'s "today" of the two' }).toMatch(/^(.+) \/ \1$/);

  // Progress's day, on each account's own laptop.
  for (const [d, name] of [[mine, paused], [older, plain]] as const) {
    await signIn(d.page, name);
    // On a lap: Focus offers Pause, not a start.
    await expect(d.page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
    await go(d.page, 'Progress');
    await expect(d.page.getByText(/^Progress, week of /)).toBeVisible();
  }
  const day = (page: Page) => page.locator('section').filter({ has: page.getByRole('heading', { name: /lap by lap$/, level: 2 }) }).first();
  const essay = (page: Page) => day(page).getByRole('listitem').filter({ has: page.locator('[class*="_title_"]').getByText('essay', { exact: true }) });
  for (const page of [mine.page, older.page]) await expect(essay(page).locator('[class*="_time_"]'), 'the essay card counts 25 minutes').toHaveText('25m');
  await expect(essay(mine.page).locator('[class*="_lap_"]'), 'the essay card\'s sliver: two pieces').toHaveCount(2);
  await expect(essay(older.page).locator('[class*="_lap_"]'), 'a row from before pauses: one piece').toHaveCount(1);
  const [s1, s2] = await blocks(essay(mine.page));
  const scale = (s2!.left + s2!.width - s1!.left) / 45;
  expect(Math.round((s2!.left - s1!.left - s1!.width) / scale), 'the gap in the sliver, in minutes').toBe(20);
  // The day's figure: the same for both, read until neither is mid-tick.
  const figure = (page: Page) => day(page).locator('[class*="_big_"]').innerText().then((s) => s.replace(/\s+/g, ' ').trim());
  await expect.poll(async () => `${await figure(mine.page)} / ${await figure(older.page)}`, { message: 'the day\'s figure of the two' }).toMatch(/^(.+) \/ \1$/);
});

test('Resume on Focus after a 30 minute pause keeps the pause where it was: the timer cell\'s pauses say from when to when, and paused_ms is its length', async ({ deviceA: a }) => {
  test.skip(!roomToday(), 'too near midnight for a lap begun 40 minutes ago today');
  const name = username('pzres');
  const node = await accountWith(name);
  const started = Date.now() - 40 * MIN;
  const pausedAt = started + 10 * MIN;
  node.engine.write('timer', 'current', { state: { phase: 'work', run: 'r-paused', task: null, started, paused_at: pausedAt, paused_ms: 0, planned_ms: HOUR, set_index: 0 } });
  await sent(node);
  await signIn(a.page, name);
  const resume = a.page.getByRole('button', { name: 'Resume', exact: true });
  await expect(resume).toBeVisible();
  const before = Date.now();
  await resume.click();
  await expect(a.page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  const timer = async () => (await serverRows(server, name, 'timer')).get('current')?.state as any;
  await expect.poll(async () => (await timer())?.paused_at, { message: 'the server never heard the resume', timeout: 10000 }).toBeNull();
  const state = await timer();
  expect(state.pauses, 'the pause is not kept').toHaveLength(1);
  const [[from, to]] = state.pauses;
  expect(from).toBe(pausedAt);
  expect(to - from).toBe(state.paused_ms);
  expect(to).toBeGreaterThanOrEqual(before - 1000);
  expect(to).toBeLessThanOrEqual(Date.now() + 1000);
});
