// A repeating task moves on when its day comes, ticked or not (protocol section 12, "A new day").
// The user's case: "Read DevOps PDF ~4", four laps on Thursday, never ticked; Friday morning Today
// still showed Thursday's row at "4 of 4", dated "yesterday". The server's clock is real, and the
// app takes its time from the server, so a browser cannot be moved to tomorrow: yesterday is
// written from a Node device of the account instead, and the browsers open on today.
import type { Page } from '@playwright/test';
import { localDay } from '../../client/src/core/stats.ts';
import { stampMs } from '../../client/src/core/hlc.ts';
import { inStep, serverCells, serverRows, until } from '../sync/harness.ts';
import { accountWith, go, list, server, signIn, squaresOf, startButton, taskRow, titles, username } from './app.ts';
import { expect, test } from './devices.ts';

const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const LAP = 25 * MIN;
// This machine's zone, which the browsers and the Node device share: east of UTC in minutes.
const OFF = -new Date().getTimezoneOffset();
const today = () => localDay(Date.now(), OFF);
const midnight = (day: string) => Date.parse(`${day}T00:00:00Z`) - OFF * MIN;
const yesterday = () => localDay(midnight(today()) - 12 * HOUR, OFF);
const compact = (day: string) => day.replaceAll('-', '');
const TITLE = 'Read DevOps PDF';

// Through the sheet, as a person deletes a task.
async function deleteTask(page: Page, title: string) {
  await taskRow(page, title).getByRole('button', { name: new RegExp(title) }).click();
  await page.getByRole('dialog', { name: 'Task' }).getByRole('button', { name: 'Delete', exact: true }).click();
}

test('a daily task with laps yesterday and never ticked is today\'s next morning: 0 of 4, no date, its checklist open, one row on both laptops; yesterday keeps its laps in Progress; today\'s deleted, yesterday\'s does not come back', async ({ deviceA: a, deviceB: b }) => {
  const [day1, day2] = [yesterday(), today()];
  const name = username('newday');
  const node = await accountWith(name);
  const noon = midnight(day1) + 12 * HOUR;
  node.engine.write('task', 'pdf', { title: TITLE, estimate: 4, due: day1, repeat: { every: 'day' }, order: 'V' });
  node.engine.write('task', 'pdf-a', { title: 'chapter 1', parent: 'pdf', order: 'A', done: noon - HOUR });
  node.engine.write('task', 'pdf-b', { title: 'chapter 2', parent: 'pdf', order: 'B' });
  for (let k = 0; k < 4; k++) {
    const started = noon + k * 30 * MIN;
    node.engine.write('session', `lap-${k}`, { kind: 'work', task: 'pdf', started, ended: started + LAP, planned_ms: LAP, paused_ms: 0, outcome: 'rang', device: node.engine.device });
  }
  await until(() => inStep(node.engine), 10000, 'yesterday was not sent');

  // Both laptops open on day 2 at once, so each may write the new day before it hears the other's.
  await Promise.all([a, b].map((d) => signIn(d.page, name)));
  for (const d of [a, b]) {
    await expect(startButton(d.page)).toBeVisible();
    await go(d.page, 'Today');
    await expect(d.page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
  }

  const next = `pdf-${compact(day2)}`;
  for (const d of [a, b]) {
    const row = taskRow(d.page, TITLE);
    await expect(row, 'today\'s row is not at 0 laps').toContainText('0 of 4');
    expect(await squaresOf(row)).toEqual([0, 0, 0, 0]);
    await expect(row, 'today\'s row carries a date').not.toContainText(/yesterday|\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d/);
    // One row on the whole of Today: not yesterday's beside it, in Today or Upcoming.
    await expect.poll(() => titles(d.page), { message: 'not one row of the series on Today' }).toEqual([TITLE]);
    // Upcoming is not drawn when it is empty: no row of it with the title, whether it is there or not.
    await expect(list(d.page, 'Upcoming').getByText(TITLE)).toHaveCount(0);
    // The checklist starts fresh: both open, the one ticked yesterday too.
    const band = row.getByRole('button', { name: '0 of 2 subtasks', exact: true });
    await expect(band).toBeVisible();
    await band.click();
    for (const sub of ['chapter 1', 'chapter 2']) await expect(row.getByRole('checkbox', { name: `Done: ${sub}`, exact: true })).toHaveAttribute('aria-checked', 'false');
  }

  // What the server holds: the new day's rows by id, and yesterday's left as it was.
  const rows = await serverRows(server, name, 'task');
  // A field never written is not in the map, so unset reads as null either way.
  const open = (id: string, at = rows) => [at.get(id)?.done ?? null, at.get(id)?.deleted ?? null];
  expect(rows.get(next)).toMatchObject({ title: TITLE, estimate: 4, due: day2, repeat: { every: 'day' } });
  expect(rows.get(`pdf-a-${compact(day2)}`)).toMatchObject({ title: 'chapter 1', parent: next });
  expect(rows.get(`pdf-b-${compact(day2)}`)).toMatchObject({ title: 'chapter 2', parent: next });
  for (const id of [next, `pdf-a-${compact(day2)}`, `pdf-b-${compact(day2)}`, 'pdf']) expect(open(id), `${id} is not open`).toEqual([null, null]);
  expect(rows.get('pdf')?.due).toBe(day1);
  expect(typeof rows.get('pdf-a')?.done, 'yesterday\'s ticked subtask was unticked').toBe('number');
  expect([...rows.keys()].sort()).toEqual(['pdf', 'pdf-a', 'pdf-b', next, `pdf-a-${compact(day2)}`, `pdf-b-${compact(day2)}`].sort());
  // Stamped at the midnight that began the day, so any edit a person makes today wins over the copy.
  const copied = (await serverCells(server, name)).filter((c) => c.dataset === 'task' && c.row.endsWith(`-${compact(day2)}`));
  expect(copied.length).toBeGreaterThan(0);
  expect([...new Set(copied.map((c) => stampMs(c.stamp)))], 'the new day\'s cells are not stamped at its midnight').toEqual([midnight(day2)]);

  // Yesterday's laps stay with yesterday's task in Progress.
  await go(a.page, 'Progress');
  const year = a.page.getByRole('slider', { name: 'The days since your first lap. Arrow keys choose a day.' });
  await year.focus();
  await a.page.keyboard.press('End');
  await a.page.keyboard.press('ArrowUp');
  const long = new Date(`${day1}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).replace(',', '');
  const panel = a.page.locator('section').filter({ has: a.page.getByRole('heading', { name: `${long}, lap by lap`, level: 2 }) });
  const card = panel.getByRole('listitem').filter({ has: a.page.locator('[class*="_title_"]').getByText(TITLE, { exact: true }) });
  await expect(card).toContainText('4 laps.');

  // Today's row deleted: the series is over. Yesterday's is still passed and nothing is written, on both, after a reload.
  await go(a.page, 'Today');
  await deleteTask(a.page, TITLE);
  await expect.poll(async () => (await serverRows(server, name, 'task')).get(next)?.deleted, { message: 'the delete never reached the server' }).toBeTruthy();
  for (const d of [a, b]) {
    // Reloaded on Today, where both stood: its "Recently deleted" link says the rows are loaded.
    await d.page.reload();
    await expect(d.page.getByText(/^Recently deleted, \d+$/)).toBeVisible();
    // Long enough for a load's new-day pass to have written, had it meant to.
    await d.page.waitForTimeout(500);
    expect(await titles(d.page), 'a row of the series came back').toEqual([]);
  }
  const after = await serverRows(server, name, 'task');
  expect(after.get(next)?.deleted, 'today\'s row was brought back').toBeTruthy();
  expect(after.get('pdf')?.due).toBe(day1);
  expect(open('pdf', after), 'yesterday\'s row was changed').toEqual([null, null]);
  expect(after.size, 'a row was written after the delete').toBe(6);

  // Brought back from Recently deleted, the series starts again: today's row, as it was, on both.
  await a.page.getByRole('button', { name: /^Recently deleted, \d+$/ }).click();
  await a.page.getByRole('dialog', { name: 'Recently deleted' }).getByRole('button', { name: 'Restore' }).click();
  for (const d of [a, b]) {
    await expect(taskRow(d.page, TITLE)).toContainText('0 of 4');
    expect(await titles(d.page)).toEqual([TITLE]);
  }
  const restored = await serverRows(server, name, 'task');
  expect(open(next, restored)).toEqual([null, null]);
  expect(restored.size).toBe(6);
});

test('a daily task ticked yesterday is back today, fresh, written by the load: not yesterday\'s row, which stays in yesterday\'s Done', async ({ deviceA: a }) => {
  const [day1, day2] = [yesterday(), today()];
  const name = username('newdone');
  const node = await accountWith(name);
  node.engine.write('task', 'walk', { title: 'walk', estimate: 2, due: day1, repeat: { every: 'day' }, order: 'V', done: midnight(day1) + 18 * HOUR });
  await until(() => inStep(node.engine), 10000, 'yesterday was not sent');
  await signIn(a.page, name);
  await expect(startButton(a.page)).toBeVisible();
  await go(a.page, 'Today');
  const row = taskRow(a.page, 'walk');
  await expect(row).toContainText('0 of 2');
  await expect(row.getByRole('checkbox', { name: 'Done: walk', exact: true })).toHaveAttribute('aria-checked', 'false');
  await expect(row).not.toContainText(/yesterday|\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d/);
  // Done is today's: yesterday's tick is not in it.
  expect(await titles(a.page)).toEqual(['walk']);
  const rows = await serverRows(server, name, 'task');
  expect([...rows.keys()].sort()).toEqual(['walk', `walk-${compact(day2)}`]);
  expect(rows.get(`walk-${compact(day2)}`)).toMatchObject({ title: 'walk', estimate: 2, due: day2, repeat: { every: 'day' } });
  expect(rows.get(`walk-${compact(day2)}`)?.done ?? null).toBeNull();
  expect(rows.get('walk')).toMatchObject({ due: day1, done: midnight(day1) + 18 * HOUR });
});
