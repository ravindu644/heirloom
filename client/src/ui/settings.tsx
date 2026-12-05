import type { ReadonlySignal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Admins } from '../sync/admins.ts';
import type { Engine } from '../sync/engine.ts';
import type { Invites } from '../sync/invites.ts';
import type { Resets } from '../sync/resets.ts';
import type { Rooms } from '../sync/rooms.ts';
import { holderOf, makePicture, ownPicture, usePicture } from './picture.ts';
import { isPlain } from '../sync/server.ts';
import type { ServerChoice } from '../sync/server.ts';
import { SOUNDS, type Settings as SettingsData, type SettingsView, type Sound } from '../sync/settings.ts';
import { Button } from './kit/button.tsx';
import { cx } from './kit/cx.ts';
import { Field } from './kit/field.tsx';
import { Fold } from './kit/fold.tsx';
import form from './kit/form.module.css';
import links from './kit/links.module.css';
import { Name, Note } from './kit/note.tsx';
import { Panel } from './kit/panel.tsx';
import { Person } from './kit/person.tsx';
import { AdminsPanel, InvitesPanel, ResetsPanel } from './people.tsx';
import { Brand } from './kit/brand.tsx';
import { Stepper } from './kit/stepper.tsx';
import { Switch } from './kit/switch.tsx';
import { useWide } from './kit/wide.ts';
import css from './settings.module.css';
import { Lengths, targetTop } from './kit/lengths.tsx';
import * as s from './strings.ts';

// The schema allows a lap of a whole day. These are where a stepper stops being the way to get there.
// Whether the app has moved from one screen to another since it was opened: then there is a step of its own to go back to.
// Leaving an address with no screen named in it (the app's own first placing) is not such a move.
let moved = false;
addEventListener('hashchange', (event) => void (new URL(event.oldURL).hash && (moved = true)));
const cameFrom = () => moved;


/**
 * Reached from the person, not from the five destinations: the account, then everything that is
 * a choice. Each change is saved as it is made, and reaches the person's other devices, except
 * "ring here", which is this device's own.
 */
// The build, set by vite.config.ts from package.json and git.
const VERSION: string = import.meta.env.VITE_VERSION ?? '';
const COMMIT: string = import.meta.env.VITE_COMMIT ?? '';
const SOURCE = 'https://github.com/ravindu644/heirloom';
// The line as the words have it, and where the commit stands in it, to draw it in its own face.
const version = s.about.version(VERSION, COMMIT);
const at = COMMIT ? version.lastIndexOf(COMMIT) : version.length;

interface Props {
  engine: Engine;
  settings: SettingsData;
  invites: Invites;
  admins: Admins;
  resets: Resets;
  rooms: Rooms;
  /** The phone app's server; left out in a browser. */
  server?: ServerChoice;
  canSave?: boolean;
  /** True while the device will not let heirloom notify: the bell's switch then says why nothing would ring. */
  ringBlocked?: ReadonlySignal<boolean>;
  /** The phone app: true while Android may stop heirloom in the background to save battery. */
  mayStop?: ReadonlySignal<boolean>;
  /** Opens Android's own screen to let heirloom run unrestricted. */
  letRun?: () => void;
  /** Plays a bell once, as it will ring: the tap that picks it. */
  preview?: (sound: Sound) => void;
  onSignIn: () => void;
}

export function Settings({ engine, settings, invites, admins, resets, rooms, server: choice, canSave = true, ringBlocked, mayStop, letRun, preview, onSignIn }: Props) {
  const account = engine.account.value;
  const sync = engine.sync.value;
  const unsent = engine.unsent.value;
  const server = new URL(engine.server, location.origin).host;
  const all = settings.all.value;
  const two = useWide();
  const pins = [0, 1, 2, 3, 4, 5, 6].filter((bit) => (all.rest_days >> bit) & 1).length;
  const role = engine.role.value;
  // Plain http to anything but this device itself: what is sent can be read on the way. One
  // check for the phone app and the browser, core's.
  const plain = choice ? choice.plain : isPlain(location.origin);
  // The morning note's time, kept while it is off so switching it on again brings the same one back.
  const morningKept = useRef('07:00');
  if (all.morning !== null) morningKept.current = all.morning;
  // What is being typed, over the time it was typed over: a time changed elsewhere replaces it, as in the stepper.
  const [morningDraft, setMorningDraft] = useState<{ text: string; over: string | null } | null>(null);
  const keepMorning = (time: string) => {
    setMorningDraft(null);
    if (time && time !== all.morning) settings.set({ morning: time });
  };
  const [refusal, setRefusal] = useState('');
  const [copy, setCopy] = useState('');
  const file = useRef<HTMLInputElement>(null);
  // Why a sign out was refused is true only until something changes: the edits go out, or the connection does.
  const sent = unsent === 0;
  useEffect(() => setRefusal(''), [sync, sent]);
  if (!account) return null;

  const signOut = async () => {
    const result = await engine.signOut();
    // Signed out, the address must not stay on Settings: the next sign in opens on Focus.
    if (result.ok) location.replace('#/focus');
    setRefusal(result.ok ? '' : result.error === 'unsent' ? s.status.signOutUnsent(engine.unsent.value, s.device()) : s.status.signOutFailed);
  };
  const refused = sync === 'signed-out';

  // A copy to keep: the browser saves it as a file named for the day.
  const save = () => {
    const name = s.settings.file(new Date().toLocaleDateString('en-CA'));
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([settings.exportAll()], { type: 'application/json' })), download: name });
    link.click();
    URL.revokeObjectURL(link.href);
    setCopy(s.settings.exported(name));
  };
  const bring = async (chosen: File | undefined) => {
    if (!chosen) return;
    const result = settings.importAll(await chosen.text());
    setCopy(result.ok ? s.settings.imported(result.cells) : s.settings.importErrors[result.error]);
    // The same file chosen again is a choice again.
    file.current!.value = '';
  };

  // Your picture: as your rooms show it, or as it was just made here until they do. What was
  // made is let go once the rooms say a picture other than the one they said when it was made:
  // this one arrived, or another device changed it since.
  const picked = useRef<HTMLInputElement>(null);
  const [made, setMade] = useState<{ url: string | null; over: string | null } | null>(null);
  const [pictureSaid, setPictureSaid] = useState('');
  const hash = ownPicture(rooms);
  const shown = usePicture(rooms, hash, holderOf(engine, rooms));
  useEffect(() => {
    if (made && hash !== made.over) setMade(null);
  }, [hash]);
  // A picture's URL holds its bytes until it is let go: replaced, taken off or the screen left.
  useEffect(() => () => void (made?.url && URL.revokeObjectURL(made.url)), [made]);
  const mine = made ? (made.url ?? undefined) : (shown ?? undefined);
  const sendPicture = async (bytes: Uint8Array | null) => {
    const result = await rooms.setPicture(bytes);
    if (!result.ok) return setPictureSaid(s.people.errors[result.error] ?? s.people.failed);
    setPictureSaid('');
    setMade({ url: bytes ? URL.createObjectURL(new Blob([bytes.slice()])) : null, over: hash });
  };
  const choosePicture = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const bytes = await makePicture(file);
    if (!bytes) return setPictureSaid(s.settings.pictureUnread);
    await sendPicture(bytes);
  };

  // Light or dark, each device its own; the choice is put on the page where the app starts.
  const themePanel = (
    <Panel title={s.settings.theme}>
      <div class={cx(form.choices, form.share)} role="group" aria-label={s.settings.theme}>
        {(['system', 'light', 'dark'] as const).map((theme) => (
          <button key={theme} type="button" class={form.choice} aria-pressed={settings.theme.value === theme} onClick={() => settings.setTheme(theme)}>
            {s.settings.themes[theme]}
          </button>
        ))}
      </div>
    </Panel>
  );

  const accountPanel = (
    <Panel title={s.settings.account}>
      <Person name={account.username} picture={mine} pending={!made && shown === undefined} />
      {/* The sentence holds the server's address, which is there to be copied. */}
      <p class="copies">{refused ? s.settings.refused(s.device(), server) : s.settings.where(s.device(), server)}</p>
      {/* Said once more here, under the account: a fact, not an alarm. */}
      {plain && <Note>{s.server.plain}</Note>}
      <div class={css.actions}>
        {/* The server has already signed this device out: the way back in comes first. */}
        {refused && (
          <Button kind="primary" onClick={onSignIn}>
            {s.status.signInAgain}
          </Button>
        )}
        <Button onClick={signOut}>{s.status.signOut}</Button>
      </div>
      {refusal && <p role="alert">{refusal}</p>}
      {/* Your circle in the rooms: chosen here, made small here, and shown above as it will be seen. */}
      <div class={css.picture}>
        <Name>{s.settings.picture}</Name>
        <Note>{s.settings.pictureNote}</Note>
        <div class={css.actions}>
          <Button onClick={() => picked.current!.click()}>{mine ? s.settings.pictureChange : s.settings.pictureChoose}</Button>
          {mine && (
            <Button kind="quiet" onClick={() => void sendPicture(null)}>
              {s.settings.pictureOff}
            </Button>
          )}
          <input ref={picked} type="file" accept="image/*" hidden onChange={(event) => void choosePicture(event.currentTarget)} />
        </div>
        <Fold role="alert">{pictureSaid && <p>{pictureSaid}</p>}</Fold>
      </div>
    </Panel>
  );

  // Who can come in, for those whose role has a say in it. A member is shown nothing: no panel, nothing greyed.
  const people = (
    <>
      {role !== 'member' && <InvitesPanel invites={invites} />}
      {role === 'owner' && <AdminsPanel admins={admins} rooms={rooms} holder={holderOf(engine, rooms)} />}
      {/* The owner's alone: an admin could otherwise take any account, the owner's too, by resetting it. */}
      {role === 'owner' && <ResetsPanel resets={resets} />}
    </>
  );

  // What tunes the timer: a lap and its breaks, what starts by itself, and how a lap ends.
  const timer = (
    <>
      <Panel title={s.settings.lengths}>
        <Lengths of={all} onSet={(change) => settings.set(change)} />
        <Note>{s.settings.lengthsNote}</Note>
      </Panel>

      <Panel title={s.settings.auto}>
        <Switch label={s.settings.autoBreak} on={all.auto_break} onChange={(auto_break) => settings.set({ auto_break })} />
        <Switch label={s.settings.autoWork} on={all.auto_work} onChange={(auto_work) => settings.set({ auto_work })} />
        <Note>{s.settings.autoNote}</Note>
      </Panel>

      <Panel title={s.settings.finish}>
        <Switch label={s.settings.celebrate} note={s.settings.celebrateNote} on={all.celebrate} onChange={(celebrate) => settings.set({ celebrate })} />
      </Panel>
    </>
  );

  // What the days ask of you: the target and the days off.
  const days = (
    <>
      <Panel title={s.settings.target}>
        <Stepper
          text={s.settings.targetText(all.day_target)}
          less={s.settings.targetLess}
          more={s.settings.targetMore}
          onLess={() => settings.set({ day_target: Math.max(0, Math.min(targetTop(all.work_ms), all.day_target - 1)) })}
          onMore={() => settings.set({ day_target: Math.min(targetTop(all.work_ms), all.day_target + 1) })}
          top={all.day_target >= targetTop(all.work_ms)}
          floor={all.day_target <= 0}
        />
        <Note>{s.settings.targetNote}</Note>
      </Panel>

      <Panel title={s.settings.restDays}>
        {/* Two at most, as the streak allows two a week: with both pinned the other five take no press. */}
        <div class={cx(form.choices, form.days)} role="group" aria-label={s.settings.restDays}>
          {s.habits.weekdays.map((name, bit) => {
            const on = (all.rest_days & (1 << bit)) !== 0;
            return (
              <button key={name} type="button" class={cx(form.choice, form.weekday)} aria-pressed={on} disabled={!on && pins >= 2} onClick={() => settings.set({ rest_days: all.rest_days ^ (1 << bit) })}>
                {name}
              </button>
            );
          })}
        </div>
        <Note>{s.settings.restNote}</Note>
      </Panel>
    </>
  );

  // What reaches you when the app is not looked at: the bell and the morning note.
  const notifications = (
    <>
      <Panel title={s.settings.bell}>
        {/* The panel's own title names the three: a second "The bell" over them would say it twice. */}
        <div class={cx(form.choices, form.share)} role="group" aria-label={s.settings.bell}>
          {SOUNDS.map((sound) => (
            <button key={sound} type="button" class={form.choice} aria-pressed={all.sound === sound} onClick={() => (settings.set({ sound }), preview?.(sound))}>
              {s.settings.sounds[sound]}
            </button>
          ))}
        </div>
        <Switch label={s.settings.ringHere(s.device())} note={ringBlocked?.value ? s.settings.ringBlocked : s.settings.ringHereNote} on={settings.ringHere.value} onChange={(ring) => settings.setRingHere(ring)} />
        {/* The phone app only, each phone its own; with Ring here off there is no bell for them to change. */}
        {!canSave && <Switch label={s.settings.vibrate} note={s.settings.vibrateNote} on={settings.vibrate.value} off={!settings.ringHere.value} onChange={(on) => settings.setVibrate(on)} />}
        {!canSave && <Switch label={s.settings.ringOnSilent} note={s.settings.ringOnSilentNote} on={settings.ringOnSilent.value} off={!settings.ringHere.value} onChange={(on) => settings.setRingOnSilent(on)} />}
        {/* The phone app only: with Ring here off it has nothing to ring, so it takes no press. */}
        {!canSave && <Switch label={s.settings.keepInStep} note={s.settings.keepInStepNote} on={settings.keepInStep.value} off={!settings.ringHere.value} onChange={(on) => settings.setKeepInStep(on)} />}
        {/* Asked from this tap only, never at start; gone once Android says it is set (looked at again
            when the app comes back), and while nothing runs in the background for it to keep alive. */}
        {!canSave && mayStop?.value && settings.ringHere.value && settings.keepInStep.value && (
          <div class={css.with}>
            <Button kind="link" class={links.own} onClick={letRun}>
              {s.settings.letRun}
            </Button>
            <Note>{s.settings.letRunNote}</Note>
          </div>
        )}
      </Panel>

      <Panel title={s.settings.morning}>
        <Switch label={s.settings.morningOn} note={s.settings.morningNote} on={all.morning !== null} onChange={(on) => settings.set({ morning: on ? morningKept.current : null })} />
        {/* Picked as a task's time is, and saved when it is set (change, leaving the field, Enter),
            not on every keystroke: each write is a synced cell that replans every reminder. A field
            cleared by hand is no time, and off is the switch's to say. */}
        {all.morning !== null && (
          <Field
            key="at"
            label={s.settings.morningAt}
            type="time"
            value={morningDraft && morningDraft.over === all.morning ? morningDraft.text : all.morning}
            onInput={(event) => setMorningDraft({ text: event.currentTarget.value, over: all.morning })}
            onChange={(event) => keepMorning(event.currentTarget.value)}
            onBlur={(event) => keepMorning(event.currentTarget.value)}
            onKeyDown={(event) => event.key === 'Enter' && keepMorning(event.currentTarget.value)}
          />
        )}
      </Panel>
    </>
  );

  // Everyone else: the rooms, who can come in (by role), then your copy and About.
  const others = (
    <>
      <Panel title={s.settings.rooms}>
        <Switch label={s.settings.shareTask} note={s.settings.shareTaskNote} on={all.share_task} onChange={(share_task) => settings.set({ share_task })} />
        <Switch label={s.settings.hideRooms} note={s.settings.hideRoomsNote} on={all.rooms_hidden} onChange={(rooms_hidden) => settings.set({ rooms_hidden })} />
      </Panel>

      {people}

      <Panel title={s.settings.copy}>
        <Note>
          {s.settings.copyNote} {s.settings.importNote}
        </Note>
        {/* Where a file cannot be saved (the phone app), the screen says where one can, and never "Saved". */}
        {!canSave && <p class="copies">{s.settings.exportElsewhere(server)}</p>}
        <div class={css.actions}>
          {canSave && <Button onClick={save}>{s.settings.export}</Button>}
          <Button kind="quiet" onClick={() => file.current!.click()}>
            {s.settings.import}
          </Button>
          {/* Unseen, and inside the row: as a part of the panel it would cost a gap. */}
          <input ref={file} type="file" accept=".json,application/json" hidden onChange={(event) => bring(event.currentTarget.files?.[0])} />
        </div>
        {/* What became of the copy opens in place; the region is always there for a screen reader. */}
        <Fold role="status">{copy && <p>{copy}</p>}</Fold>
      </Panel>

      {/* About, last and for everyone: the name, what it is, the build, and where its source lives. */}
      <Panel
        title={
          <span class={css.brand}>
            <Brand name={s.brand} />
          </span>
        }
      >
        <Note>{s.about.what}</Note>
        <p>
          {/* The commit in the figures face, to be read out in a bug report. */}
          {version.slice(0, at)}
          {COMMIT && <span class={css.commit}>{COMMIT}</span>}
          {version.slice(at + COMMIT.length)}
        </p>
        {/* A new tab in a browser; in the phone app the WebView hands a link off its own address to the system's browser. */}
        <a class={css.source} href={SOURCE} target="_blank" rel="noopener">
          {s.about.source}
        </a>
      </Panel>
    </>
  );

  return (
    <div class={css.settings}>
      <header>
        <h1>{s.settings.title}</h1>
        {/* Back is a step back in the app. Opened straight on Settings (a link, a reload) there is no such step: it goes to Focus. */}
        <Button kind="link" class={links.end} onClick={() => (cameFrom() ? history.back() : location.replace('#/focus'))}>
          {s.settings.back}
        </Button>
      </header>
      {/* Time things stand together (the user: "time related stuff goes nearby"). On a phone you
          come first, then the timer, your days, notifications and everyone else. With two columns
          the timer, your days and notifications are on the left, you and everyone else on the
          right, and the page is written in that order. */}
      {two ? (
        <div class={css.cols}>
          <div class={css.col}>
            {timer}
            {days}
            {notifications}
          </div>
          <div class={css.col}>
            {accountPanel}
            {themePanel}
            {others}
          </div>
        </div>
      ) : (
        <>
          {accountPanel}
          {themePanel}
          {timer}
          {days}
          {notifications}
          {others}
        </>
      )}
    </div>
  );
}
