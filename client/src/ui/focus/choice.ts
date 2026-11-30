import { effect, signal } from '@preact/signals';
import type { ReadonlySignal } from '@preact/signals';
import type { TaskView, Today } from '../../sync/today.ts';

/**
 * The task Start will begin, when that is not simply Today's next one: null inside is a lap for
 * nothing in particular, chosen by hand for the lap to come. It is the screen's own, synced
 * nowhere, and is kept while the app is open. A lap on a task leaves that task as the choice,
 * wherever the lap was started, until another is chosen; the screen lets it go when the task is
 * done or deleted, or the day turns. A lap for nothing leaves no choice behind, and Focus goes
 * back to Today's next: a first lap started with an empty list must not hold the day to no task.
 */
export const picked = signal<{ day: string; task: string | null } | null>(null);

// A lap may start from Today's row, from another device, or by itself after a break. So the
// timer is watched for the app's life, not the screen's, from the first time the screen is shown.
let watched: unknown;
let unwatch = () => {};
export function followLaps(timer: { state: ReadonlySignal<{ phase: string; run: string | null; task: string | null }> }, day: () => string) {
  if (watched === timer) return;
  unwatch();
  watched = timer;
  let seen: string | null | undefined;
  unwatch = effect(() => {
    const { phase, run, task } = timer.state.value;
    // Only a run not seen before is a lap starting: one that stands paused or rung leaves a
    // choice made after it alone.
    if (phase === 'work' && run !== seen) picked.value = task === null ? null : { day: day(), task };
    seen = run;
  });
}

/**
 * Today's open tasks a lap can be started on, and the one the next lap is for: the one chosen on
 * Focus or the one the last lap was on, while it is still one of them, and Today's next one
 * otherwise. Focus draws it; the phone's "Start the next lap now" in a break starts the same one.
 */
export function chooseFrom(today: Pick<Today, 'next' | 'later' | 'day'>): { open: TaskView[]; chosen: TaskView | null } {
  const nextTask = today.next.value;
  const open = [nextTask, ...today.later.value].filter((task): task is TaskView => !!task && !task.running);
  const pick = picked.value;
  const kept = pick?.day === today.day.value && (pick.task === null || open.some((task) => task.id === pick.task));
  return { open, chosen: kept ? (open.find((task) => task.id === pick.task) ?? null) : nextTask };
}
