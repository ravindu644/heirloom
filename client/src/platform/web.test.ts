// The browser notifier and the bell against a clock that moves only when told and a fake
// Notification, so throttled tabs and denied permissions take no time and no browser.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { T0, fakeTime, settle } from '../sync/fakes.ts';
import { REST_MS, bellOnDemand, createBell } from './sound.ts';
import { LATE_MS, createWebNotifier, whenVisible } from './web.ts';
import type { NotificationApi, WebEnv } from './web.ts';

const MIN = 60_000;

function rig({ permission = 'granted' as NotificationPermission, hidden = false, notifications = true } = {}, env: Partial<WebEnv> = {}) {
  const time = fakeTime();
  const page = { hidden, show: () => {} };
  const rings: number[] = [];
  const shown: { title: string; body?: string }[] = [];
  const closed: string[] = [];
  const asked: number[] = [];
  class FakeNotification {
    static permission = permission;
    static async requestPermission() {
      asked.push(time.now());
      return FakeNotification.permission;
    }
    constructor(title: string, options?: NotificationOptions) {
      shown.push({ title, body: options?.body });
      this.close = () => closed.push(title);
    }
    close: () => void;
  }
  const notifier = createWebNotifier({
    now: time.now,
    schedule: time.schedule,
    hidden: () => page.hidden,
    onShow: (look) => (page.show = look),
    bell: () => rings.push(time.now()),
    Notification: notifications ? (FakeNotification as NotificationApi) : undefined,
    ...env,
  });
  const ring = (inMs: number, title = 'Time for a break') => ({ at: T0 + inMs, title, body: '5 minutes' });
  return { time, page, rings, shown, closed, asked, notifier, ring, FakeNotification };
}

describe('the web notifier', () => {
  it('rings at the time', () => {
    const { time, rings, notifier, ring } = rig();
    notifier.plan(ring(25 * MIN));
    time.advance(25 * MIN - 1);
    assert.deepEqual(rings, []);
    time.advance(1);
    assert.deepEqual(rings, [T0 + 25 * MIN]);
    time.advance(60 * MIN);
    assert.equal(rings.length, 1);
  });

  it('a new plan replaces the old one, and the old one never rings', () => {
    const { time, rings, notifier, ring } = rig();
    notifier.plan(ring(25 * MIN));
    time.advance(10 * MIN);
    notifier.plan(ring(30 * MIN)); // extended by five minutes on another device
    time.advance(60 * MIN);
    assert.deepEqual(rings, [T0 + 30 * MIN]);
  });

  it('planning the same ring again keeps it, even within a moment of the bell', () => {
    const { time, rings, notifier, ring } = rig();
    notifier.plan(ring(25 * MIN));
    time.advance(25 * MIN - 500);
    notifier.plan(ring(25 * MIN));
    time.advance(MIN);
    assert.deepEqual(rings, [T0 + 25 * MIN]);
  });

  it('null cancels', () => {
    const { time, rings, notifier, ring } = rig();
    notifier.plan(ring(25 * MIN));
    time.advance(5 * MIN);
    notifier.plan(null); // paused
    time.advance(60 * MIN);
    assert.deepEqual(rings, []);
  });

  it('a plan in the past, or within a moment of now, does not ring', () => {
    const { time, page, rings, notifier, ring } = rig();
    notifier.plan(ring(-60 * MIN)); // the app opened an hour after the bell
    notifier.plan(ring(200)); // finish tapped: the phase ends now
    time.advance(60 * MIN);
    page.show();
    assert.deepEqual(rings, []);
  });

  it('a hidden page with permission gets the bell and a notification', () => {
    const { time, rings, shown, notifier, ring } = rig({ hidden: true });
    notifier.plan(ring(25 * MIN));
    time.advance(25 * MIN);
    assert.equal(rings.length, 1);
    assert.deepEqual(shown, [{ title: 'Time for a break', body: '5 minutes' }]);
  });

  it('a bell out of sight leaves once it is answered here or on the phone, not for the phase an automatic start made at it', () => {
    const { time, closed, notifier, ring } = rig({ hidden: true });
    const on = (run: string | null) => ({ stamp: null, state: { run } as never });
    notifier.plan({ ...ring(25 * MIN, 'Lap 1 done'), actions: { pause: 'Pause', resume: 'Resume', stop: 'Stop', run: 'r1' } }, on('r1'));
    time.advance(25 * MIN);
    notifier.plan(null, on('r1'));
    notifier.plan(null, on('r1_'));
    assert.deepEqual(closed, [], 'the lap over, or a break that started by itself at the bell');
    notifier.plan(null, on('r2'));
    assert.deepEqual(closed, ['Lap 1 done'], 'the break taken by hand');
    notifier.plan(null, on(null));
    assert.deepEqual(closed, ['Lap 1 done'], 'closed once');
  });

  it('a called lap out of sight leaves after its minute, when the lap together has started', () => {
    const { time, shown, closed, notifier } = rig({ hidden: true });
    notifier.call({ id: 'c1', room: 'r', at: T0 + 5 * MIN, title: 'The lap together starts', body: 'Room' } as never);
    time.advance(5 * MIN);
    assert.equal(shown.length, 1);
    // The lap starts and the call leaves the room: what was shown still goes at the minute's end.
    notifier.call(null);
    time.advance(MIN - 1);
    assert.deepEqual(closed, []);
    time.advance(1);
    assert.deepEqual(closed, ['The lap together starts']);
  });

  it('a visible page gets only the bell', () => {
    const { time, rings, shown, notifier, ring } = rig({ hidden: false });
    notifier.plan(ring(25 * MIN));
    time.advance(25 * MIN);
    assert.equal(rings.length, 1);
    assert.deepEqual(shown, []);
  });

  it('without permission, or without notifications at all, the bell rings and nothing throws', () => {
    for (const opts of [{ permission: 'denied' as const }, { permission: 'default' as const }, { notifications: false }]) {
      const { time, rings, shown, notifier, ring } = rig({ hidden: true, ...opts });
      notifier.plan(ring(25 * MIN));
      time.advance(25 * MIN);
      assert.equal(rings.length, 1);
      assert.deepEqual(shown, []);
    }
  });

  it('a constructor that throws, as Chrome on Android does, still leaves the bell', () => {
    class Refusing {
      static permission = 'granted' as const;
      static requestPermission = async () => 'granted' as const;
      constructor() {
        throw new TypeError('Illegal constructor');
      }
    }
    const { time, rings, notifier, ring } = rig({ hidden: true }, { Notification: Refusing });
    notifier.plan(ring(MIN));
    assert.doesNotThrow(() => time.advance(MIN));
    assert.equal(rings.length, 1);
  });

  it('a throttled timer that fires late rings once, and the look on showing the tab does not ring again', () => {
    const { time, page, rings, notifier, ring } = rig({ hidden: true });
    notifier.plan(ring(25 * MIN));
    // The tab was throttled: nothing ran at the bell, then the clock is 40 s past it.
    time.jump(25 * MIN + 40_000);
    page.show();
    assert.deepEqual(rings, [T0 + 25 * MIN + 40_000]);
    time.advance(MIN); // the held-back timer finally runs
    page.show();
    assert.equal(rings.length, 1);
  });

  it('a held-back ring rings before a new plan replaces it', () => {
    const { time, rings, notifier, ring } = rig({ hidden: true });
    notifier.plan(ring(25 * MIN));
    time.jump(25 * MIN + 10_000);
    notifier.plan(ring(30 * MIN)); // another device started the break before this tab woke
    time.advance(10 * MIN);
    assert.deepEqual(rings, [T0 + 25 * MIN + 10_000, T0 + 30 * MIN]);
  });

  it('a ring far past its time, after the laptop slept, stays quiet', () => {
    const { time, page, rings, notifier, ring } = rig();
    notifier.plan(ring(25 * MIN));
    time.jump(25 * MIN + LATE_MS + 1);
    page.show();
    time.advance(MIN);
    assert.deepEqual(rings, []);
  });

  it('a timer that fires early by the wall clock waits for the real time', () => {
    // The clock was set back a minute after planning, so the timer runs a minute before the bell.
    let early = MIN;
    const { time, rings, notifier, ring } = rig({}, { schedule: (run, ms) => time.schedule(run, ms - early + (early = 0)) });
    notifier.plan(ring(25 * MIN));
    time.advance(24 * MIN);
    assert.deepEqual(rings, []);
    time.advance(MIN);
    assert.deepEqual(rings, [T0 + 25 * MIN]);
  });

  it('allow reports granted, denied and unsupported, and asks only when it can still ask', async () => {
    assert.equal(await rig({ permission: 'granted' }).notifier.allow(), true);
    assert.equal(await rig({ permission: 'denied' }).notifier.allow(), false);
    assert.equal(await rig({ notifications: false }).notifier.allow(), false);

    const yes = rig({ permission: 'default' });
    yes.FakeNotification.requestPermission = async () => (yes.FakeNotification.permission = 'granted');
    assert.equal(await yes.notifier.allow(), true);

    const no = rig({ permission: 'default' });
    no.FakeNotification.requestPermission = async () => (no.FakeNotification.permission = 'denied');
    assert.equal(await no.notifier.allow(), false);

    const denied = rig({ permission: 'denied' });
    await denied.notifier.allow();
    assert.deepEqual(denied.asked, []);
  });
});

describe('a pause, in the browser', () => {
  it('rings nowhere, and the buttons of the phone are no business of the page', () => {
    const { time, rings, notifier, ring } = rig();
    notifier.plan(ring(MIN));
    notifier.plan({ paused: true, during: 'Lap 1 of 4, paused', left: '0:30 left' });
    notifier.onAction(() => assert.fail('a page has no buttons'));
    time.advance(60 * MIN);
    assert.deepEqual(rings, []);
  });
});

describe('can the browser ring', () => {
  it('false only when notifications are refused; not asked yet, or no Notification at all, still rings', async () => {
    assert.equal(await rig({ permission: 'granted' }).notifier.canRing(), true);
    assert.equal(await rig({ permission: 'default' }).notifier.canRing(), true);
    assert.equal(await rig({ permission: 'denied' }).notifier.canRing(), false);
    assert.equal(await rig({ notifications: false }).notifier.canRing(), true);
    const asking = rig({ permission: 'default' });
    await asking.notifier.canRing();
    assert.deepEqual(asking.asked, []);
  });
});

describe('the bell', () => {
  it('before unlock, play is a quiet no-op and makes no audio context', () => {
    let made = 0;
    const bell = createBell(() => {
      made++;
      throw new Error('unreachable');
    });
    assert.doesNotThrow(() => bell.play());
    assert.equal(made, 0);
  });

  it('where audio cannot start, unlock and play stay quiet', () => {
    const bell = createBell(() => {
      throw new ReferenceError('AudioContext is not defined');
    });
    assert.doesNotThrow(() => {
      bell.unlock();
      bell.play();
    });
  });

  it('a context the browser keeps suspended does not play', () => {
    let strikes = 0;
    const ctx = {
      state: 'suspended',
      resume: () => Promise.reject(new Error('not allowed')),
      createOscillator: () => (strikes++, {}),
    } as unknown as AudioContext;
    const bell = createBell(() => ctx);
    bell.unlock();
    bell.play();
    assert.equal(strikes, 0);
  });
});

describe('the chosen bell, in a page', () => {
  // A running context that decodes what it is given, or refuses to (a browser without Ogg).
  const audio = (decodes: boolean) => {
    const log = { oscillators: 0, clips: [] as unknown[] };
    const param = { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} };
    const node = { frequency: param, gain: param, connect: (next: unknown) => next, start() {}, stop() {} };
    const ctx = {
      state: 'running',
      currentTime: 0,
      destination: {},
      resume: async () => {},
      createOscillator: () => (log.oscillators++, node),
      createGain: () => node,
      decodeAudioData: async (data: ArrayBuffer) => (decodes ? { from: data } : Promise.reject(new Error('cannot decode'))),
      createBufferSource: () => ({ connect: () => {}, start() {}, set buffer(clip: unknown) { log.clips.push(clip); } }),
    } as unknown as AudioContext;
    return { log, ctx };
  };

  it('rings the chosen file once it is decoded, and the drawn bell before that', async () => {
    const { log, ctx } = audio(true);
    const asked: string[] = [];
    const files = new Map([['chime', new ArrayBuffer(1)]]);
    const bell = createBell(() => ctx, async (sound) => (asked.push(sound), files.get(sound)!));
    bell.choose('chime');
    bell.play();
    assert.equal(log.oscillators, 0, 'nothing before a gesture');
    bell.unlock();
    bell.play();
    assert.ok(log.oscillators > 0, 'the drawn bell while the file is on its way');
    await settle();
    await settle();
    bell.play();
    assert.deepEqual(log.clips, [{ from: files.get('chime') }]);
    bell.choose('chime');
    assert.deepEqual(asked, ['chime'], 'the same bell again is not fetched again');
  });

  it('a file that cannot be fetched or decoded leaves the drawn bell', async () => {
    for (const [decodes, load] of [
      [false, async () => new ArrayBuffer(1)],
      [true, async () => Promise.reject(new Error('offline'))],
    ] as const) {
      const { log, ctx } = audio(decodes);
      const bell = createBell(() => ctx, load);
      bell.unlock();
      bell.choose('school');
      await settle();
      await settle();
      bell.play();
      assert.deepEqual(log.clips, []);
      assert.ok(log.oscillators > 0);
    }
  });

  it('the browser takes the bell from what keep() carries', () => {
    const chosen: string[] = [];
    const { notifier } = rig({}, { choose: (sound) => chosen.push(sound) });
    notifier.keep(null);
    notifier.keep({ ringing: { sound: 'struck', vibrate: true, silent: true } } as Parameters<typeof notifier.keep>[0]);
    assert.deepEqual(chosen, ['struck']);
  });
});

// Enough of an AudioContext for a strike, counting what the bell asks of it.
function fakeAudio() {
  const log = { made: 0, resumed: 0, suspended: 0, oscillators: 0 };
  const param = { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} };
  const node = { frequency: param, gain: param, connect: (next: unknown) => next, start() {}, stop() {} };
  const make = () => {
    log.made++;
    return {
      currentTime: 0,
      destination: {},
      createOscillator: () => (log.oscillators++, node),
      createGain: () => node,
      resume: async () => void log.resumed++,
      suspend: async () => void log.suspended++,
    } as unknown as AudioContext;
  };
  return { log, make };
}

describe('the bell on demand (the phone)', () => {
  it('opens no audio until it rings, then strikes, and lets the stream go once the bell has died away', async () => {
    const time = fakeTime();
    const { log, make } = fakeAudio();
    const ring = bellOnDemand(make, time.schedule);
    assert.equal(log.made, 0);
    ring();
    await settle();
    assert.deepEqual([log.made, log.resumed, log.suspended], [1, 1, 0]);
    assert.ok(log.oscillators > 0);
    time.advance(REST_MS - 1);
    assert.equal(log.suspended, 0);
    time.advance(1);
    await settle();
    assert.equal(log.suspended, 1);
  });

  it('a second ring inside the rest keeps the stream open for that one too, on the same context', async () => {
    const time = fakeTime();
    const { log, make } = fakeAudio();
    const ring = bellOnDemand(make, time.schedule);
    ring();
    await settle();
    time.advance(REST_MS / 2);
    ring();
    await settle();
    time.advance(REST_MS - 1);
    assert.equal(log.suspended, 0);
    time.advance(1);
    await settle();
    assert.deepEqual([log.made, log.suspended], [1, 1]);
  });

  it('where audio cannot be made, a ring is quiet', () => {
    const ring = bellOnDemand(() => {
      throw new ReferenceError('AudioContext is not defined');
    }, fakeTime().schedule);
    assert.doesNotThrow(ring);
  });
});

describe('in front again, in the browser', () => {
  it('runs when the page comes back into view, not when it goes out of it', () => {
    const listeners: (() => void)[] = [];
    const doc = { hidden: true, addEventListener: (_: string, run: () => void) => listeners.push(run) };
    let runs = 0;
    whenVisible(doc as unknown as Document)(() => runs++);
    listeners.forEach((l) => l());
    assert.equal(runs, 0);
    doc.hidden = false;
    listeners.forEach((l) => l());
    assert.equal(runs, 1);
  });
});

describe('habit reminders, in an open tab', () => {
  process.env.TZ = 'Asia/Colombo';
  // T0 is 10:00 in Colombo.
  const habit = (id: string, time: string, doneToday = false) => ({ habit: id, title: `${id}?`, body: 'b', time, days: 0b1111111, doneToday });

  it('one shown leaves once the habit is checked in, here or on the phone', () => {
    const { time, closed, notifier } = rig({ hidden: true });
    notifier.reminders([habit('walk', '10:30'), habit('read', '10:30')]);
    time.advance(30 * MIN);
    notifier.reminders([habit('walk', '10:30', true), habit('read', '10:30')]);
    assert.deepEqual(closed, ['walk?']);
  });

  it('shows each one due at its time, two at once included, and nothing more', () => {
    const { time, shown, notifier } = rig({ hidden: true });
    notifier.reminders([habit('walk', '10:30'), habit('read', '10:30'), habit('stretch', '11:00', true)]);
    time.advance(30 * MIN - 1);
    assert.equal(shown.length, 0);
    time.advance(1);
    assert.deepEqual(shown.map((n) => n.title).sort(), ['read?', 'walk?']);
    time.advance(60 * MIN);
    assert.equal(shown.length, 2);
  });

  it('shows nothing without permission, or with ring here off', () => {
    for (const setup of [{ permission: 'denied' as const }, { permission: 'default' as const }]) {
      const { time, shown, notifier } = rig({ hidden: true, ...setup });
      notifier.reminders([habit('walk', '10:30')]);
      time.advance(60 * MIN);
      assert.deepEqual(shown, []);
    }
    const { time, shown, notifier } = rig({ hidden: true });
    notifier.reminders([habit('walk', '10:30')]);
    notifier.ringHere(false);
    time.advance(60 * MIN);
    assert.deepEqual(shown, []);
  });

  it('a throttled tab that looks half an hour late still shows it; two hours late, not', () => {
    const late = rig({ hidden: true });
    late.notifier.reminders([habit('walk', '10:30')]);
    late.time.jump(60 * MIN);
    late.page.show();
    assert.equal(late.shown.length, 1);

    const later = rig({ hidden: true });
    later.notifier.reminders([habit('walk', '10:30')]);
    later.time.jump(150 * MIN);
    later.page.show();
    assert.equal(later.shown.length, 0);
  });
});


describe('a called lap, in an open tab', () => {
  const call = (inMs: number, body = 'Study club, with lina') => ({ id: 'c1', room: 'r_1', at: T0 + inMs, title: 'The lap together starts', body });

  it('out of sight, a notification at its minute; in view, nothing: the app starts the lap', () => {
    const hidden = rig({ hidden: true });
    hidden.notifier.call(call(10 * MIN));
    hidden.time.advance(10 * MIN - 1);
    assert.deepEqual(hidden.shown, []);
    hidden.time.advance(1);
    assert.deepEqual(hidden.shown, [{ title: 'The lap together starts', body: 'Study club, with lina' }]);
    hidden.notifier.call(call(10 * MIN));
    hidden.time.advance(MIN);
    assert.equal(hidden.shown.length, 1);

    const visible = rig();
    visible.notifier.call(call(10 * MIN));
    visible.time.advance(20 * MIN);
    assert.deepEqual([visible.shown, visible.rings], [[], []]);
  });

  it('a new call replaces the last, null clears it, and one already past sets nothing', () => {
    const { time, shown, notifier } = rig({ hidden: true });
    notifier.call(call(10 * MIN, 'Study club, with lina'));
    notifier.call(call(15 * MIN, 'Night owls, with ravi'));
    time.advance(20 * MIN);
    assert.deepEqual(shown.map((n) => n.body), ['Night owls, with ravi']);

    notifier.call(call(30 * MIN));
    time.advance(5 * MIN);
    notifier.call(null);
    time.advance(20 * MIN);
    assert.equal(shown.length, 1);

    notifier.call(call(-MIN));
    time.advance(MIN);
    assert.equal(shown.length, 1);
  });

  it('held back by the throttle, it still shows when the same call comes again after its minute', () => {
    const { time, shown, notifier } = rig({ hidden: true });
    notifier.call(call(10 * MIN));
    time.jump(10 * MIN + 30_000);
    notifier.call(call(10 * MIN));
    assert.equal(shown.length, 1);
  });

  it('nothing with ring here off; on again before its minute, it is set again', () => {
    const { time, shown, notifier } = rig({ hidden: true });
    notifier.call(call(10 * MIN));
    notifier.ringHere(false);
    time.advance(5 * MIN);
    notifier.ringHere(true);
    time.advance(5 * MIN);
    assert.equal(shown.length, 1);
    const off = rig({ hidden: true });
    off.notifier.ringHere(false);
    off.notifier.call(call(10 * MIN));
    off.time.advance(20 * MIN);
    assert.deepEqual(off.shown, []);
  });
});

describe('a bell from Settings, in a browser', () => {
  it('plays the chosen one once, and the page with nothing to play it with plays nothing', () => {
    const played: string[] = [];
    rig({}, { preview: (sound) => played.push(sound) }).notifier.preview('chime');
    assert.deepEqual(played, ['chime']);
    rig().notifier.preview('school');
  });
});
