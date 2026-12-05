package io.github.ravindu644.heirloom;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.util.AtomicFile;
import androidx.core.app.NotificationChannelCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Calendar;
import java.util.Iterator;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The one drawer for everything heirloom shows on the phone: the countdown, the bell, a called
 * lap's alarm, and room notes and calls. Two feeders keep it current, the page (CountdownPlugin)
 * and the background service (KeepService). Each says (timer stamp, state); the newer stamp wins,
 * the page on a tie, since its words are the richest (ARCHITECTURE section 6).
 *
 * What it holds lives in one JSON file in the no-backup folder, so the receiver and the service
 * can act after the process was killed. Not encrypted: the page's copy of the token sits in the
 * same sandbox, and a token can be revoked.
 *
 * The decisions are static functions over plain values, so the JVM tests reach them without a phone.
 */
final class Shade {

    /** A bell closer than this to now is a phase already ending, such as a tap on finish: no bell. */
    static final long MOMENT_MS = 1000;
    /** The bell takes ids 1 and 2 in turn; see bell(). */
    static final int BELL = 1;
    // The running countdown and the still one have ids of their own: see countdown().
    static final int COUNTDOWN = 7400;
    static final int PAUSED = 7401;
    static final int CALL = 7402;
    // Tagged by room id: one note and one new call per room in the shade.
    static final int NOTE = 7403;
    static final int CALLED = 7404;
    static final int KEEP = 7405;
    /** A button's tap that neither the server nor the page took, or that was never confirmed: tap to open the app. */
    static final int UNSENT = 7406;
    static final String OPEN = "io.github.ravindu644.heirloom.OPEN";
    /** Which bell's notification an answer came from, so it leaves the shade. */
    static final String BELL_ID = "io.github.ravindu644.heirloom.BELL_ID";
    /** Channels an earlier build made and this one no longer posts on. */
    static final String[] GONE = { "ring" };

    /** The app is on screen: nothing room-related shows, the screen already says it. From MainActivity. */
    static volatile boolean front;

    private static JSONObject held;

    private Shade() {}

    // The pure part: the JVM tests call these.

    /** Whether a feed's timer replaces the one held: a newer stamp, or the page's on a tie. Plain string order (protocol section 2). */
    static boolean takes(String held, String stamp, boolean page) {
        int c = nz(stamp).compareTo(nz(held));
        return c > 0 || (c == 0 && page);
    }

    /** A new server, account or token is someone else's phone as far as the drawer knows: everything goes. */
    static boolean wipes(JSONObject held, JSONObject keep) {
        for (String key : new String[] { "server", "account", "token" }) {
            if (!held.optString(key).equals(keep.optString(key))) return true;
        }
        return false;
    }

    /** The timer's view at `now`, server time (protocol section 6). `ends` is -1 while paused or idle. */
    static final class View {
        final long left;
        final long ends;
        final boolean paused;
        final boolean over;

        View(long left, long ends, boolean paused, boolean over) {
            this.left = left;
            this.ends = ends;
            this.paused = paused;
            this.over = over;
        }
    }

    static View view(JSONObject s, long now) {
        if ("idle".equals(s.optString("phase", "idle")) || s.isNull("started")) return new View(0, -1, false, false);
        long started = s.optLong("started");
        long pausedMs = s.optLong("paused_ms");
        long planned = s.optLong("planned_ms");
        boolean paused = !s.isNull("paused_at");
        long ends = paused ? -1 : started + pausedMs + planned;
        long ran = (paused ? s.optLong("paused_at") : now) - started - pausedMs;
        return new View(Math.max(0, planned - ran), ends, paused, ends >= 0 && now >= ends);
    }

    /**
     * What the notification's live countdown counts to, for a phase that ends at `end`. Android's
     * Chronometer shows round((base - now - 499) / 1000), which is the seconds left rounded down,
     * while heirloom rounds them up everywhere (clock() below, Focus): a pause then read one second
     * more than the countdown had shown. With 998 ms added it shows floor((left + 999) / 1000), the
     * same as clock(), and 00:00 at the end itself. AOSP core/java/android/widget/Chronometer.java.
     */
    static long countingTo(long end) {
        return end + 998;
    }

    /** The timer's face, as strings.ts `clock` says it: "18:42", from 100 minutes "5:59:59". Rounded up. */
    static String clock(long ms) {
        long s = (ms + 999) / 1000;
        return s < 6000
            ? String.format(Locale.ROOT, "%02d:%02d", s / 60, s % 60)
            : String.format(Locale.ROOT, "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60);
    }

    private static final Pattern SLOT = Pattern.compile("\\{(\\w+)\\}");

    // In one pass, as the page's template literals put them: a title that holds "{n}" stays as it is.
    static String fill(String template, String... pairs) {
        Matcher m = SLOT.matcher(template);
        StringBuffer out = new StringBuffer();
        while (m.find()) {
            String with = m.group();
            for (int i = 0; i + 1 < pairs.length; i += 2) if (pairs[i].equals(m.group(1))) with = pairs[i + 1];
            m.appendReplacement(out, Matcher.quoteReplacement(with));
        }
        return m.appendTail(out).toString();
    }

    /**
     * What the page would plan for a timer heard by the service, worded from the templates it handed
     * over: the same shape as a page's Ring or Paused, or null. `offset` is how far the server's clock
     * is ahead of this phone's; `now` is this phone's.
     */
    static JSONObject ringFor(JSONObject s, JSONObject w, long now, long offset) throws JSONException {
        return ringFor(s, w, now, offset, null);
    }

    /** `auto`: settings.auto_break and auto_work, { break, work }, from keep(). */
    static JSONObject ringFor(JSONObject s, JSONObject w, long now, long offset, JSONObject auto) throws JSONException {
        return ringFor(s, w, now, offset, auto, null);
    }

    /** `tasks`: the task rows by id, their cells and `laps: { row id: outcome }`, as Keep.tasks and learn() hold them. */
    static JSONObject ringFor(JSONObject s, JSONObject w, long now, long offset, JSONObject auto, JSONObject tasks) throws JSONException {
        return ringFor(s, w, now, offset, auto, tasks, null);
    }

    /** `chosen`: the task Focus would start the next lap on (Keep.chosen), for a break's "Start the next lap now". */
    static JSONObject ringFor(JSONObject s, JSONObject w, long now, long offset, JSONObject auto, JSONObject tasks, String chosen) throws JSONException {
        if (s == null || w == null) return null;
        String phase = s.optString("phase", "idle");
        if ("idle".equals(phase)) return null;
        View v = view(s, now + offset);
        boolean work = "work".equals(phase);
        int i = Math.max(0, Math.min(3, s.optInt("set_index")));
        String during = w.getJSONObject("during").optString(phase);
        // A lap on a task the service knows is said as the page says it: its lap on that task, one
        // more than its rows, less this run's own unless it rang (a stop the run has gone on past).
        JSONObject t = work && tasks != null && s.opt("task") instanceof String ? tasks.optJSONObject(s.optString("task")) : null;
        // A task done or deleted is not named: the page would say "Lap N today".
        Remind.Task row = t == null ? null : Remind.task(s.optString("task"), t);
        if (row == null || row.done || row.deleted != null) t = null;
        JSONObject named = w.optJSONObject("task");
        String title = t == null || named == null ? "" : row.title;
        String n = "";
        if (!title.isEmpty()) {
            JSONObject laps = t.optJSONObject("laps");
            String run = s.optString("run");
            int done = laps == null ? 0 : laps.length() - (laps.has(run) && !"rang".equals(laps.optString(run)) ? 1 : 0);
            n = String.valueOf(done + 1);
            during = row.estimate == null
                ? fill(named.optString("lap"), "n", n, "title", title)
                : fill(named.optString("estimated"), "n", n, "e", String.valueOf(row.estimate), "title", title);
        }
        JSONObject a = w.getJSONObject("actions");
        JSONObject actions = new JSONObject()
            .put("resume", a.optString("resume"))
            .put("stop", work ? a.optString("stop") : a.optString("done", a.optString("stop")))
            .put("run", s.opt("run") == null ? JSONObject.NULL : s.opt("run"));
        // A break has no Pause, as Focus has none: "Start the next lap now" stands in its place.
        if (work) actions.put("pause", a.optString("pause"));
        else if (!a.optString("next").isEmpty()) actions.put("next", a.optString("next")).put("task", orNull(chosen));
        if (v.paused) {
            return new JSONObject().put("paused", true).put("during", during).put("left", fill(w.optString("left"), "t", clock(v.left))).put("actions", actions);
        }
        if (v.ends < 0) return null;
        JSONObject b = w.getJSONObject("bell");
        return new JSONObject()
            .put("at", v.ends - offset)
            .put("title", !work ? b.optString("break") : title.isEmpty() ? b.getJSONArray("lap").optString(i) : fill(named.optString("done"), "n", n, "title", title))
            .put("body", (work ? b.getJSONArray("take") : b.getJSONArray("next")).optString(i))
            .put("during", during)
            .put("actions", actions)
            .put("answers", answers(w.optJSONObject("answer"), work, i, auto != null && (work ? auto.optBoolean("break") : "short".equals(phase) && auto.optBoolean("work"))));
    }

    /**
     * The bell's answers (DESIGN.md, "A bell you can answer"), from the templates: after a lap, the
     * break by its own length and "Done for now"; after a break, the next lap and "Done for now".
     */
    static JSONArray answers(JSONObject a, boolean work, int set, boolean auto) throws JSONException {
        JSONArray out = new JSONArray();
        if (a == null) return out;
        // The next phase starts by itself at this bell: only "Done for now", which stops it.
        if (auto) return out.put(new JSONObject().put("act", "rest").put("label", a.optString("rest")));
        if (work) out.put(new JSONObject().put("act", "break").put("label", a.getJSONArray("break").optString(set)));
        else out.put(new JSONObject().put("act", "next").put("label", a.optString("next")));
        return out.put(new JSONObject().put("act", "rest").put("label", a.optString("rest")));
    }

    /**
     * What becomes of the bell Android holds (`given`: id, at, title, body; or null) for a plan that
     * rings `ring` (null for none). Answers {id to cancel, id to set}, 0 for neither; with both 0 the
     * bell held stays as it is.
     *
     * The same bell with the same words is left exactly as it is. A bell still to come is taken back
     * and its id reused. A bell whose time has come is Android's from then on: at the bell the timer
     * stops running and plans nothing a moment before Android may deliver the alarm (in deep Doze it
     * was late, and a cancel here used to kill it). It is left alone, and the next bell goes on the
     * other id, which also takes it out of the shade two bells later. Only Ring here switched off
     * (`off`) takes back even that one: in deep Doze it may not have been delivered yet.
     */
    static int[] bell(JSONObject given, JSONObject ring, long now, boolean off) {
        int set = ring == null ? 0 : BELL;
        if (given == null) return new int[] { 0, set };
        int id = given.optInt("id", BELL);
        if (off) return new int[] { id, 0 };
        boolean coming = given.optLong("at") - now >= MOMENT_MS;
        if (ring != null && coming && sameBell(given, ring)) {
            return new int[] { 0, 0 };
        }
        if (coming) return new int[] { id, ring == null ? 0 : id };
        return new int[] { 0, ring == null ? 0 : other(id) };
    }

    // The same bell: its time, its words, its answers and the run they answer. An alarm armed by an
    // earlier build, with no answers, is armed again with them.
    private static boolean sameBell(JSONObject given, JSONObject ring) {
        JSONObject actions = ring.optJSONObject("actions");
        Object run = actions == null ? null : actions.opt("run");
        return given.optLong("at") == ring.optLong("at")
            && given.optString("title").equals(ring.optString("title"))
            && given.optString("body").equals(ring.optString("body"))
            && String.valueOf(ring.optJSONArray("answers")).equals(String.valueOf(given.optJSONArray("answers")))
            && String.valueOf(run == JSONObject.NULL ? null : run).equals(String.valueOf(given.isNull("run") ? null : given.opt("run")))
            && String.valueOf(actions == null || actions.isNull("task") ? null : actions.opt("task")).equals(String.valueOf(given.isNull("task") ? null : given.opt("task")));
    }

    /**
     * Whether a bell that has rung (`given`: id, at, run) was answered elsewhere: the timer is on
     * another run, or idle. Its buttons would act on a run that is gone, so it leaves the shade
     * instead of waiting two bells for its id. Not the phase an automatic start made at it (its run
     * and FOLLOWS, "_"): the bell's "Done for now" still stops that one. A bell still to come is
     * bell()'s, and one from a build that kept no run is left as it was.
     */
    static boolean answered(JSONObject given, JSONObject state, long now) {
        if (given == null || given.isNull("run") || given.optLong("at") - now >= MOMENT_MS) return false;
        String run = given.optString("run");
        Object on = state == null ? null : state.opt("run");
        return !run.equals(on) && !(run + "_").equals(on);
    }

    static int other(int id) {
        return id == BELL ? BELL + 1 : BELL;
    }

    static final int LEAVE = 0;
    static final int FORGET = 1;
    static final int SET = 2;
    static final int OFF = 3;

    /**
     * The called lap's alarm, for `next` (id, at, title, body; or null) against what Android holds.
     * LEAVE it; FORGET it and leave it in the shade (its minute has gone); SET the new one; or take
     * it OFF, alarm and shade. A call whose time has passed sets nothing, and the same call given
     * again after its minute leaves its notification where it is. The page's null does not take back
     * a call the service set (`from: keep`): opening, the page says null before it has heard its
     * rooms; the service's own null comes when the server drops you from the call.
     */
    static int call(JSONObject held, JSONObject next, long now, boolean page) {
        if (next == null && page && held != null && "keep".equals(held.optString("from"))) return LEAVE;
        if (next != null && next.optLong("at") <= now) {
            if (held != null && same(held, next)) return LEAVE;
            next = null;
        }
        if (next == null) return held == null ? LEAVE : held.optLong("at") <= now ? FORGET : OFF;
        return held != null && same(held, next) ? LEAVE : SET;
    }

    // The page and the service work out a call's time from their own copies of the server's clock: a
    // few ms apart is the same call.
    private static boolean same(JSONObject a, JSONObject b) {
        return a.optString("id").equals(b.optString("id"))
            && Math.abs(a.optLong("at") - b.optLong("at")) < 1000
            && a.optString("title").equals(b.optString("title"))
            && a.optString("body").equals(b.optString("body"));
    }

    /** The newest note to show from a room's notes (newest first): newer than `seen`, written by someone in the room who is not `me`. */
    static JSONObject newest(JSONArray notes, String seen, String me) {
        for (int i = 0; i < notes.length(); i++) {
            JSONObject n = notes.optJSONObject(i);
            if (n == null) continue;
            if (n.optString("id").equals(seen)) return null;
            if (!n.isNull("from") && !n.optString("from").equals(me)) return n;
        }
        return null;
    }

    /**
     * Whether a room's call is one to announce: not the one seen last, called by someone else, and
     * still to come. One whose minute has passed, heard again after a reconnect, is no news.
     */
    static boolean news(JSONObject call, String seen, String me, long offset, long now) {
        return call != null && !call.optString("id").equals(seen) && !call.optString("by").equals(me) && call.optLong("at") - offset > now;
    }

    /** On a work lap that is running: a note waits until it ends, as Notes fold away on a lap. */
    static boolean onLap(JSONObject state, JSONObject ring, long now) {
        return state != null && "work".equals(state.optString("phase")) && ring != null && !ring.optBoolean("paused") && ring.optLong("at") > now;
    }

    /** The cursor after a cells frame: its `to`, never backwards; -1 when `from` is past it, so something was missed. */
    static long cursor(long cursor, long from, long to) {
        return from > cursor ? -1 : Math.max(cursor, to);
    }

    /** One more sample of the server's clock offset: a quarter of the way, or whole for a real jump, as transport.ts. */
    static long smooth(Long held, long sample) {
        return held == null || Math.abs(sample - held) > 2000 ? sample : held + (sample - held) / 4;
    }

    // The phone's part: the file, the alarms, the shade.

    /** The page's timer, or the service's. Answers whether Android will ring it; the page rings in-page otherwise. */
    static synchronized boolean offer(Context c, String stamp, JSONObject state, JSONObject ring, boolean page) {
        return offer(c, stamp, state, ring, page, false);
    }

    /**
     * `off`: the page's Ring here is off. Nothing rings or shows, not even a bell already due, and the
     * stamp is forgotten so the plan after it is taken whatever its stamp.
     */
    static synchronized boolean offer(Context c, String stamp, JSONObject state, JSONObject ring, boolean page, boolean off) {
        JSONObject h = held(c);
        boolean can = can(c);
        // A plan for a timer already replaced: Android holds the newer one. The page rings in-page only
        // when Android could not ring anything.
        if (!off && !takes(h.optString("stamp"), stamp, page)) return can;
        boolean rings = can;
        try {
            h.put("stamp", off ? "" : nz(stamp)).put("state", orNull(state)).put("ring", off ? JSONObject.NULL : orNull(ring));
            rings = draw(c, h, state, off ? null : ring, can, off) && can;
            if (!onLap(state, ring, System.currentTimeMillis())) flush(c, h);
        } catch (JSONException ignored) {
            // put never throws for these values.
        }
        save(c);
        return rings;
    }

    /** A timer cell the service heard, or a tap's reply (Receiver): worded from the templates, at the service's own server offset. */
    static synchronized void heard(Context c, String stamp, JSONObject state) {
        JSONObject h = held(c);
        try {
            offer(c, stamp, state, ringFor(state, h.optJSONObject("words"), System.currentTimeMillis(), h.optLong("offset"), h.optJSONObject("auto"), h.optJSONObject("rows"), h.isNull("chosen") ? null : h.optString("chosen")), false);
        } catch (JSONException ignored) {
            // Templates missing a part: nothing is drawn from them.
        }
    }

    // False when a bell was wanted and Android would not take the alarm.
    private static boolean draw(Context c, JSONObject h, JSONObject state, JSONObject ring, boolean can, boolean off) throws JSONException {
        long now = System.currentTimeMillis();
        // A bell answered in the app or on another device leaves the shade, and stops ringing: the
        // one held, and the one before it (`rung`), left on the other id when an automatic start
        // planned the next bell.
        for (String key : new String[] { "bell", "rung" }) {
            JSONObject held = h.optJSONObject(key);
            if (!answered(held, state, now)) continue;
            if ("bell".equals(key)) alarms(c).cancel(alarm(c, Receiver.BELL, held.optInt("id", BELL), null));
            NotificationManagerCompat.from(c).cancel(held.optInt("id", BELL));
            // Only the bell held can be the one sounding: the older `rung` one rang long ago, and
            // with automatic starts the bell sounding now may be the next phase's.
            if ("bell".equals(key)) Bell.hush(c);
            h.put(key, JSONObject.NULL);
        }
        // A tap that could not be done is stale once a plan comes: the timer has moved, or the app is up.
        NotificationManagerCompat.from(c).cancel(UNSENT);
        JSONObject given = h.optJSONObject("bell");
        boolean paused = ring != null && ring.optBoolean("paused");
        JSONObject rings = ring == null || paused || !can || ring.optLong("at") - now < MOMENT_MS ? null : ring;
        int[] d = bell(given, rings, now, off);
        boolean set = true;
        if (d[0] != 0) {
            alarms(c).cancel(alarm(c, Receiver.BELL, d[0], null));
            if (off) NotificationManagerCompat.from(c).cancel(d[0]);
            h.put("bell", JSONObject.NULL);
        }
        if (d[1] != 0) {
            // The next bell on the other id leaves the rung one in the shade: kept to be taken out
            // once answered. One on the id `rung` had is replaced by the new bell when it rings.
            JSONObject rung = h.optJSONObject("rung");
            if (rung != null && rung.optInt("id", BELL) == d[1]) h.put("rung", JSONObject.NULL);
            if (given != null && given.optLong("at") - now < MOMENT_MS && d[1] == other(given.optInt("id", BELL))) h.put("rung", given);
            JSONObject actions = rings.optJSONObject("actions");
            JSONObject b = new JSONObject().put("id", d[1]).put("at", rings.optLong("at")).put("title", rings.optString("title")).put("body", rings.optString("body"))
                .put("answers", orNull(rings.optJSONArray("answers"))).put("run", actions == null ? JSONObject.NULL : actions.opt("run"))
                .put("task", actions == null ? JSONObject.NULL : orNull(actions.opt("task")));
            set = exact(c, alarm(c, Receiver.BELL, d[1], b), b.optLong("at"));
            if (set) h.put("bell", b);
        }
        if (paused) countdown(c, ring, false);
        else if (rings != null && ring.has("during")) countdown(c, ring, true);
        else clearCountdown(c);
        return set;
    }

    /** Whether Android will deliver a bell: notifications allowed, and exact alarms (only Android 12 can refuse them). */
    static boolean can(Context c) {
        if (!NotificationManagerCompat.from(c).areNotificationsEnabled()) return false;
        return Build.VERSION.SDK_INT < 31 || alarms(c).canScheduleExactAlarms();
    }

    /** The called lap you are in, from either feeder; null: none. The last one said stands: both read the same server. */
    static synchronized void call(Context c, JSONObject next, boolean page) {
        JSONObject h = held(c);
        if (next != null && !NotificationManagerCompat.from(c).areNotificationsEnabled()) next = null;
        try {
            if (next != null) next = new JSONObject().put("id", next.optString("id")).put("room", next.optString("room")).put("at", next.optLong("at")).put("title", next.optString("title")).put("body", next.optString("body")).put("from", page ? "page" : "keep");
            switch (call(h.optJSONObject("call"), next, System.currentTimeMillis(), page)) {
                case FORGET:
                    h.put("call", JSONObject.NULL);
                    break;
                case OFF:
                    alarms(c).cancel(alarm(c, Receiver.CALL, CALL, null));
                    NotificationManagerCompat.from(c).cancel(CALL);
                    h.put("call", JSONObject.NULL);
                    break;
                case SET:
                    if (exact(c, alarm(c, Receiver.CALL, CALL, next), next.optLong("at"))) h.put("call", next);
                    break;
                default:
                    return;
            }
        } catch (JSONException ignored) {
            return;
        }
        save(c);
    }

    /** What the service needs, from the page; null is a sign-out. A new server, account or token wipes first. */
    static synchronized void keep(Context c, JSONObject k) {
        JSONObject h = held(c);
        if (k == null || wipes(h, k)) {
            wipe(c, h);
            h = held(c);
        }
        if (k != null) {
            try {
                for (String key : new String[] { "server", "account", "token", "device", "on", "words", "ringing", "auto", "chosen", "morning" }) h.put(key, k.opt(key));
                // Left out while the page is not in step: what the service has heard since stands.
                // Under a name of its own: an older build kept Today's tasks alone as `tasks`, and
                // planned from, they would read as the whole list.
                h.remove("tasks");
                if (k.has("tasks")) h.put("rows", k.opt("tasks"));
                // The page's cursor only starts a fresh one: after that the service reads on from its own.
                if (h.optLong("cursor") == 0) h.put("cursor", k.optLong("cursor"));
                // With the service off, nothing but the page will ever take a call back.
                JSONObject held = h.optJSONObject("call");
                if (!k.optBoolean("on") && held != null) held.put("from", "page");
            } catch (JSONException ignored) {
                // put never throws for these values.
            }
            channels(c, k.optJSONObject("words"));
        }
        save(c);
        KeepService.sync(c);
    }

    private static void wipe(Context c, JSONObject h) {
        AlarmManager am = alarms(c);
        am.cancel(alarm(c, Receiver.BELL, BELL, null));
        am.cancel(alarm(c, Receiver.BELL, other(BELL), null));
        am.cancel(alarm(c, Receiver.CALL, CALL, null));
        NotificationManagerCompat nm = NotificationManagerCompat.from(c);
        for (int id : new int[] { BELL, other(BELL), COUNTDOWN, PAUSED, CALL }) nm.cancel(id);
        JSONObject rooms = h.optJSONObject("rooms");
        if (rooms != null) for (Iterator<String> it = rooms.keys(); it.hasNext(); ) quiet(c, it.next());
        JSONObject reminders = h.optJSONObject("reminders");
        for (Iterator<String> it = reminders == null ? null : reminders.keys(); it != null && it.hasNext(); ) {
            int id = Integer.parseInt(it.next());
            am.cancel(alarm(c, Receiver.REMIND, id, null));
            nm.cancel(id);
        }
        held = wiped(h);
    }

    /** What survives a wipe: how this phone rings is the phone's, not the account's; and the plugin's reminders, once cleared. */
    static JSONObject wiped(JSONObject h) {
        JSONObject out = new JSONObject();
        try {
            if (h.optJSONObject("ringing") != null) out.put("ringing", h.optJSONObject("ringing"));
            if (h.optBoolean("unplugged")) out.put("unplugged", true);
        } catch (JSONException ignored) {
            // put never throws for an object.
        }
        return out;
    }

    /** The server said `bye token`: the service stops for good, the alarms stay. A sign-in sends a new token. */
    static synchronized void refused(Context c) {
        held(c).remove("token");
        save(c);
    }

    /** Whether the service should run: a token, its switch and Ring here on, and notifications allowed. */
    static synchronized boolean wanted(Context c) {
        JSONObject h = held(c);
        return !h.optString("token").isEmpty() && h.optBoolean("on") && NotificationManagerCompat.from(c).areNotificationsEnabled();
    }

    /** What the service says hello with: server, token, device, cursor. A copy. */
    static synchronized JSONObject link(Context c) {
        JSONObject h = held(c);
        JSONObject l = new JSONObject();
        try {
            for (String key : new String[] { "server", "token", "device", "cursor" }) l.put(key, h.opt(key));
        } catch (JSONException ignored) {
            // put never throws for these values.
        }
        return l;
    }

    /**
     * A button's tap for the server to apply (protocol section 6, `/api/timer`), from link(): token,
     * device, act, run, and the task with `next` only. Null with no server or token, or no run (the
     * server would refuse it): the tap goes to the page as before.
     */
    static JSONObject tap(JSONObject link, String act, String run, String task) {
        boolean start = "start".equals(act);
        // A reminder's Start is drawn for a task, not a run: it has none to check (protocol section 6).
        if (link.optString("server").isEmpty() || link.optString("token").isEmpty() || act == null || (run == null && !start)) return null;
        try {
            JSONObject t = new JSONObject().put("token", link.optString("token")).put("device", link.optString("device")).put("act", act).put("run", orNull(run));
            return "next".equals(act) || start ? t.put("task", orNull(task)) : t;
        } catch (JSONException e) {
            return null;
        }
    }

    /**
     * What a tap's reply is drawn from: `{state, stamp}`, on 200 or on a stale button's 409, which
     * carries the timer as it stands. Null for anything else, and the tap goes to the page.
     */
    static JSONObject drawFrom(int status, String body) {
        if ((status != 200 && status != 409) || body == null) return null;
        try {
            JSONObject r = new JSONObject(body);
            // Android's optString says "null" for a null stamp, which sorts after every real one and
            // would hold the drawer on this reply for good.
            Object stamp = r.opt("stamp");
            return r.optJSONObject("state") == null || !(stamp instanceof String) || ((String) stamp).isEmpty() ? null : r;
        } catch (JSONException e) {
            return null;
        }
    }

    /**
     * Whether a tap that was not drawn goes to the page instead. The server writes only on a 200, so
     * any other answer applied nothing: a 409 without the timer, a 4xx (a server from before
     * `/api/timer` says 404), a 5xx. With no answer, only when nothing of the request went out. One
     * that went out unanswered (a timeout, a connection dropped after sending), or a 200 that could
     * not be read, may well have been applied: the page doing it again could start a second lap over
     * the server's, so it is left.
     */
    static boolean toPage(Integer status, boolean wrote, boolean drawn) {
        if (drawn) return false;
        return status == null ? !wrote : status != 200;
    }

    /** Whether a tap goes out once more: it went out and no answer came, so the server may never have had it. */
    static boolean again(Integer status, boolean wrote) {
        return status == null && wrote;
    }

    static final int LEFT = 0;
    static final int DRAWN = 1;
    static final int HANDED = 2;
    static final int UNDONE = 3;
    static final int UNSURE = 4;

    /**
     * What becomes of a button's tap: DRAWN from the server's reply, the bell out of the shade;
     * HANDED to the page, which does it (the bell out too); UNDONE, the server did not apply it
     * (Shade.toPage) and no page took it, so a notice offers to open the app and do it there;
     * UNSURE, sent twice and never answered, so a notice says to look, without the act, which may
     * have been applied; or LEFT, a 200 whose body could not be read: applied, and shown once the
     * service or the page hears it. UNDONE and UNSURE leave the bell for another tap.
     */
    static int settle(Integer status, boolean wrote, boolean drawn, boolean delivered) {
        if (drawn) return DRAWN;
        if (toPage(status, wrote, false)) return delivered ? HANDED : UNDONE;
        return status == null ? UNSURE : LEFT;
    }

    /** An UNDONE notice says "Could not reach your server." only when there was one to ask and nothing answered; a refusal, or no server, is titled with the app's name. */
    static boolean unreached(boolean tried, Integer status) {
        return tried && status == null;
    }

    /**
     * A button's tap, once the server has answered or not (Receiver, on the main thread). No activity
     * starts from here: Android does not let a notification's broadcast open one.
     */
    static void tapped(Context c, JSONObject reply, Integer status, boolean wrote, boolean tried, String act, String run, String task, int bell) {
        // Delivered only where the server did not apply it: never done twice.
        boolean delivered = toPage(status, wrote, reply != null) && CountdownPlugin.deliver(act, run, task);
        int what = settle(status, wrote, reply != null, delivered);
        if (what == DRAWN) heard(c, reply.optString("stamp"), reply.optJSONObject("state"));
        // A reminder's Start refused (a lap began meanwhile): the reminder stays, drawn again from
        // the timer just heard, now without Start. Nothing else to say: the lap going is the answer.
        if (what == DRAWN && "start".equals(act) && status != null && status == 409) remindAgain(c, bell);
        else if ((what == DRAWN || what == HANDED) && bell != 0) NotificationManagerCompat.from(c).cancel(bell);
        if (what == UNDONE) {
            // Its tap opens the app with the act, which MainActivity hands the page as it starts
            // (CountdownPlugin.carry), as a button did before the server took them.
            Intent open = new Intent(c, MainActivity.class).putExtra(CountdownPlugin.ACT, act).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            if (run != null) open.putExtra(CountdownPlugin.RUN, run);
            if (task != null) open.putExtra(CountdownPlugin.TASK, task);
            notice(c, unreached(tried, status) ? "unreached" : null, "unsent", open);
        }
        // Opens the app plainly: the page may be behind, and must not do a tap that may have landed.
        if (what == UNSURE) notice(c, null, "unsure", null);
    }

    // A tap's notice, worded from the page's words (`call.<title>`, or the app's name; `<body>`). On
    // the countdown channel, which the timer needs anyway, and silent: it answers a tap just made.
    private static synchronized void notice(Context c, String title, String body, Intent open) {
        JSONObject w = held(c).optJSONObject("words");
        JSONObject cw = w == null ? null : w.optJSONObject("call");
        String said = title == null || cw == null ? "" : cw.optString(title);
        NotificationCompat.Builder n = builder(c, "countdown", said.isEmpty() ? c.getString(R.string.app_name) : said, w == null ? "" : w.optString(body), open, UNSENT)
            .setSilent(true)
            .setOnlyAlertOnce(true);
        show(c, null, UNSENT, n);
    }

    static synchronized String words(Context c, String key) {
        JSONObject w = held(c).optJSONObject("words");
        return w == null ? "" : w.optString(key);
    }

    static synchronized void offset(Context c, long sample) {
        JSONObject h = held(c);
        try {
            h.put("offset", smooth(h.has("offset") ? h.optLong("offset") : null, sample));
        } catch (JSONException ignored) {
            // put never throws for a long.
        }
    }

    /** A welcome: a head below the cursor is a server restored from an older copy, so read again from 0; rooms it no longer names are gone. */
    static synchronized void welcome(Context c, long head, JSONArray rooms) {
        JSONObject h = held(c);
        try {
            if (head < h.optLong("cursor")) h.put("cursor", 0);
            JSONObject mine = h.optJSONObject("rooms");
            if (mine != null && rooms != null) {
                String names = rooms.toString();
                for (Iterator<String> it = mine.keys(); it.hasNext(); ) {
                    String id = it.next();
                    if (!names.contains(JSONObject.quote(id))) {
                        it.remove();
                        quiet(c, id);
                    }
                }
            }
            calls(c, h);
        } catch (JSONException ignored) {
            // put never throws for these values.
        }
        save(c);
    }

    /** A cells frame. False when something was missed: the service says hello again. */
    static synchronized boolean cells(Context c, long from, long to, JSONArray cells) {
        JSONObject h = held(c);
        long next = cursor(h.optLong("cursor"), from, to);
        if (next < 0) return false;
        JSONObject tasks = h.optJSONObject("rows");
        if (tasks != null) {
            JSONObject pending = h.optJSONObject("pending");
            if (pending == null) {
                pending = new JSONObject();
                try {
                    h.put("pending", pending);
                } catch (JSONException ignored) {
                    // put never throws for an object.
                }
            }
            learn(tasks, pending, cells);
        }
        JSONObject timer = null;
        boolean reminds = false;
        for (int i = 0; cells != null && i < cells.length(); i++) {
            JSONObject cell = cells.optJSONObject(i);
            String dataset = cell == null ? "" : cell.optString("dataset");
            if ("settings".equals(dataset) && "current".equals(cell.optString("row")) && "morning".equals(cell.optString("field"))) {
                try {
                    h.put("morning", cell.has("value") ? cell.opt("value") : JSONObject.NULL);
                } catch (JSONException ignored) {
                    // put never throws for these values.
                }
                reminds = true;
            }
            reminds |= "task".equals(dataset) || "session".equals(dataset);
            if (cell == null || !"timer".equals(cell.optString("dataset")) || !"current".equals(cell.optString("row")) || !"state".equals(cell.optString("field"))) continue;
            if (timer == null || cell.optString("stamp").compareTo(timer.optString("stamp")) > 0) timer = cell;
        }
        if (timer != null) heard(c, timer.optString("stamp"), timer.optJSONObject("value"));
        // A task added or moved on the laptop, a lap done, the note's time changed: with the page
        // away, nothing else would plan what that changes (ARCHITECTURE section 6). In front, the page plans.
        if (reminds && tasks != null && !front) remind(c, h, tasks);
        try {
            h.put("cursor", next);
        } catch (JSONException ignored) {
            // put never throws for a long.
        }
        save(c);
        return true;
    }

    private static void remind(Context c, JSONObject h, JSONObject rows) {
        JSONObject w = h.optJSONObject("words");
        if (!Remind.plan(c, rows, Remind.morning(h), w == null ? null : w.optJSONObject("remind"))) return;
        try {
            h.put("planned", Remind.today(System.currentTimeMillis()));
        } catch (JSONException ignored) {
            // put never throws for a string.
        }
    }

    /**
     * The fourteen days planned ahead move on with the day, though nothing changes: with the page
     * away, a day turned since the last plan plans again. Looked at on every frame the service
     * handles (a ping every 25 s) and when it starts; no alarm of its own.
     */
    static synchronized void newDay(Context c) {
        JSONObject h = held(c);
        JSONObject rows = h.optJSONObject("rows");
        if (rows == null || front || !Remind.dayTurned(h, System.currentTimeMillis())) return;
        remind(c, h, rows);
        save(c);
    }

    /** notifier.ts TASK_FIELDS: the cells of a task row kept for naming laps and planning reminders. */
    static final java.util.List<String> TASK_FIELDS = java.util.Arrays.asList("title", "estimate", "due", "time", "repeat", "done", "deleted", "parent", "order");

    /**
     * The page's task rows, kept up to date from a cells frame: each of TASK_FIELDS as it is now, a
     * task made elsewhere since, and the rows of laps on them, id to outcome (a `work` row, moved
     * when its task changes, gone when set aside). A row's `kind` and `task` may come in two frames:
     * `pending` holds what is known of it until both are. Taking a row out first keeps one heard
     * twice, after a read from 0, from counting twice. A lap counted again after being set aside
     * waits for the page.
     */
    static void learn(JSONObject tasks, JSONObject pending, JSONArray cells) {
        if (cells == null) return;
        try {
            JSONObject outcomes = new JSONObject();
            JSONObject moved = new JSONObject();
            for (int i = 0; i < cells.length(); i++) {
                JSONObject cell = cells.optJSONObject(i);
                if (cell == null) continue;
                String row = cell.optString("row"), field = cell.optString("field");
                Object value = cell.opt("value");
                boolean set = value != null && value != JSONObject.NULL;
                if ("task".equals(cell.optString("dataset"))) {
                    if (!TASK_FIELDS.contains(field)) continue;
                    JSONObject t = tasks.optJSONObject(row);
                    if (t == null) tasks.put(row, t = new JSONObject().put("laps", new JSONObject()));
                    t.put(field, set ? value : JSONObject.NULL);
                } else if ("session".equals(cell.optString("dataset"))) {
                    if ("outcome".equals(field) && value instanceof String) outcomes.put(row, value);
                    if (!"kind".equals(field) && !"task".equals(field)) continue;
                    JSONObject p = pending.optJSONObject(row);
                    if (p == null) pending.put(row, p = new JSONObject());
                    p.put(field, set ? value : JSONObject.NULL);
                    if ("task".equals(field)) moved.put(row, true);
                }
            }
            for (Iterator<String> it = moved.keys(); it.hasNext(); ) {
                String row = it.next();
                String was = drop(tasks, row);
                if (was != null) pending.getJSONObject(row).put("kind", "work").put("outcome", was);
            }
            for (Iterator<String> it = pending.keys(); it.hasNext(); ) {
                String row = it.next();
                JSONObject p = pending.getJSONObject(row);
                if (!p.has("kind") || !p.has("task")) continue;
                it.remove();
                JSONObject t = "work".equals(p.opt("kind")) && p.opt("task") instanceof String ? tasks.optJSONObject(p.getString("task")) : null;
                JSONObject laps = t == null ? null : t.optJSONObject("laps");
                if (laps != null) laps.put(row, outcomes.optString(row, p.optString("outcome")));
            }
            for (Iterator<String> it = outcomes.keys(); it.hasNext(); ) {
                String row = it.next(), outcome = outcomes.getString(row);
                if ("void".equals(outcome)) drop(tasks, row);
                else for (Iterator<String> ts = tasks.keys(); ts.hasNext(); ) {
                    JSONObject t = tasks.optJSONObject(ts.next());
                    JSONObject laps = t == null ? null : t.optJSONObject("laps");
                    if (laps != null && laps.has(row)) laps.put(row, outcome);
                }
            }
        } catch (JSONException ignored) {
            // put never throws for these values, and every pending row was put there above.
        }
    }

    /** Takes a row out of every task's laps; its outcome, or null when it was in none. */
    private static String drop(JSONObject tasks, String row) {
        String was = null;
        for (Iterator<String> it = tasks.keys(); it.hasNext(); ) {
            JSONObject t = tasks.optJSONObject(it.next());
            JSONObject laps = t == null ? null : t.optJSONObject("laps");
            if (laps != null && laps.has(row)) was = String.valueOf(laps.remove(row));
        }
        return was;
    }

    /**
     * A room message (protocol section 15). Notifies a new call from someone else, keeps the call
     * alarm for the soonest call you are in, and answers whether the room has notes to fetch. A room
     * heard for the first time sets what is already there as seen: it is not news.
     */
    static synchronized boolean room(Context c, JSONObject m) {
        JSONObject h = held(c);
        String id = m.optString("room");
        try {
            JSONObject rooms = h.optJSONObject("rooms");
            if (rooms == null) h.put("rooms", rooms = new JSONObject());
            if (m.optBoolean("gone")) {
                rooms.remove(id);
                quiet(c, id);
                calls(c, h);
                save(c);
                return false;
            }
            ended(c, m);
            JSONObject r = rooms.optJSONObject(id);
            boolean first = r == null;
            if (first) r = new JSONObject();
            String me = "";
            JSONObject names = new JSONObject();
            JSONArray members = m.optJSONArray("members");
            for (int i = 0; members != null && i < members.length(); i++) {
                JSONObject member = members.optJSONObject(i);
                if (member == null) continue;
                names.put(member.optString("id"), member.optString("name"));
                if (member.optBoolean("you")) me = member.optString("id");
            }
            String name = m.optString("name");
            r.put("name", name).put("me", me).put("names", names);
            JSONObject call = m.optJSONObject("call");
            String callId = call == null ? null : call.optString("id");
            if (!first && news(call, r.optString("call"), me, h.optLong("offset"), System.currentTimeMillis())) {
                JSONObject w = h.optJSONObject("words");
                JSONObject cw = w == null ? null : w.optJSONObject("call");
                if (cw != null && !front) {
                    String time = wall(call.optLong("at") - h.optLong("offset"));
                    String title = fill(cw.optString("title"), "name", names.optString(call.optString("by")), "time", time);
                    announce(c, cw, id, callId, title, name, time, call.optLong("at") - h.optLong("offset") + MIN_MS, false, false);
                    r.put("noted", callId).put("shownIn", false);
                }
            }
            r.put("call", callId == null ? JSONObject.NULL : callId);
            if (call != null) r.put("at", call.optLong("at")).put("by", call.optString("by"));
            boolean in = call != null && call.optJSONArray("in") != null && call.optJSONArray("in").toString().contains(JSONObject.quote(me));
            r.put("in", in ? new JSONObject().put("id", callId).put("at", call.optLong("at")).put("by", call.optString("by")) : JSONObject.NULL);
            String since = m.isNull("notes_since") ? null : m.optString("notes_since");
            boolean fetch = !first && since != null && !since.equals(r.optString("note"));
            if (first) r.put("note", since == null ? JSONObject.NULL : since);
            rooms.put(id, r);
            calls(c, h);
            save(c);
            return fetch;
        } catch (JSONException e) {
            return false;
        }
    }

    /** A room's notes, fetched: the newest new one from someone else shows, or waits for the lap's end. */
    static synchronized void notes(Context c, String room, JSONArray notes) {
        JSONObject h = held(c);
        JSONObject rooms = h.optJSONObject("rooms");
        JSONObject r = rooms == null ? null : rooms.optJSONObject(room);
        if (r == null || notes.length() == 0) return;
        try {
            JSONObject n = newest(notes, r.optString("note"), r.optString("me"));
            r.put("note", notes.getJSONObject(0).optString("id"));
            JSONObject w = h.optJSONObject("words");
            JSONObject nw = w == null ? null : w.optJSONObject("note");
            if (n != null && nw != null && !front) {
                if (n.optLong("at") > 0) r.put("shownNote", n.optLong("at"));
                String title = fill(nw.optString("title"), "room", r.optString("name"));
                String body = fill(nw.optString("body"), "name", r.optJSONObject("names").optString(n.optString("from")), "text", n.optString("text"));
                if (onLap(h.optJSONObject("state"), h.optJSONObject("ring"), System.currentTimeMillis())) {
                    JSONObject waiting = h.optJSONObject("waiting");
                    if (waiting == null) h.put("waiting", waiting = new JSONObject());
                    waiting.put(room, new JSONObject().put("title", title).put("body", body));
                } else {
                    notify(c, room, NOTE, title, body);
                }
            }
        } catch (JSONException ignored) {
            // A note without an id: nothing shows.
        }
        save(c);
    }

    // The soonest call you are in, across rooms, as the call alarm.
    private static void calls(Context c, JSONObject h) throws JSONException {
        JSONObject rooms = h.optJSONObject("rooms");
        JSONObject w = h.optJSONObject("words");
        JSONObject sw = w == null ? null : w.optJSONObject("starts");
        if (sw == null) return;
        JSONObject next = null;
        for (Iterator<String> it = rooms == null ? null : rooms.keys(); it != null && it.hasNext(); ) {
            String roomId = it.next();
            JSONObject r = rooms.optJSONObject(roomId);
            JSONObject in = r == null ? null : r.optJSONObject("in");
            if (in == null || (next != null && next.optLong("at") <= in.optLong("at") - h.optLong("offset"))) continue;
            String name = r.optString("name");
            String body = in.optString("by").equals(r.optString("me")) ? fill(sw.optString("body"), "room", name) : fill(sw.optString("with"), "room", name, "name", r.getJSONObject("names").optString(in.optString("by")));
            next = new JSONObject().put("id", in.optString("id")).put("room", roomId).put("at", in.optLong("at") - h.optLong("offset")).put("title", sw.optString("title")).put("body", body);
        }
        call(c, next, false);
    }

    /** The bell's alarm: show it, and the notes that waited for the lap's end. */
    static synchronized void rang(Context c, Intent i, BroadcastReceiver.PendingResult hold) {
        JSONObject h = held(c);
        channels(c, h.optJSONObject("words"));
        int id = i.getIntExtra("id", BELL);
        NotificationCompat.Builder n = builder(c, "bell", i.getStringExtra("title"), i.getStringExtra("body"), null, id);
        // Swiped away: the bell stops with it.
        n.setDeleteIntent(PendingIntent.getBroadcast(c, Receiver.HUSH.hashCode(), new Intent(c, Receiver.class).setAction(Receiver.HUSH), PendingIntent.FLAG_IMMUTABLE));
        n.setPriority(NotificationCompat.PRIORITY_HIGH);
        String run = i.getStringExtra("run");
        try {
            JSONArray answers = new JSONArray(i.getStringExtra("answers") == null ? "[]" : i.getStringExtra("answers"));
            for (int k = 0; k < answers.length(); k++) {
                JSONObject a = answers.getJSONObject(k);
                n.addAction(button(c, a.optString("act"), a.optString("label"), run, id, i.getStringExtra("task")));
            }
        } catch (JSONException ignored) {
            // No answers: the bell still rings.
        }
        show(c, null, id, n);
        Bell.ring(c, h.optJSONObject("ringing"), hold);
        flush(c, h);
        save(c);
    }

    // A countdown or bell button: a broadcast to Receiver, which asks the server and draws its answer
    // without bringing anything to the front (Shade.tapped). `next` carries the task the lap starts
    // on: the server cannot ask Focus.
    static NotificationCompat.Action button(Context c, String act, String label, String run, int bell, String task) {
        Intent intent = new Intent(c, Receiver.class).setAction(Receiver.ACT).putExtra(CountdownPlugin.ACT, act);
        if (run != null) intent.putExtra(CountdownPlugin.RUN, run);
        if (task != null && ("next".equals(act) || "start".equals(act))) intent.putExtra(CountdownPlugin.TASK, task);
        if (bell != 0) intent.putExtra(BELL_ID, bell);
        // One request code per act and notification, with FLAG_UPDATE_CURRENT: an older countdown's
        // button carries the newest run, which is right with one countdown; the page drops a run not
        // its own. The bell's two ids each have their own, so an answer clears its own bell.
        // A reminder's Start: `bell` is the reminder's id, so each reminder's button is its own.
        int code = COUNTDOWN + 10 + 10 * bell + java.util.Arrays.asList("pause", "resume", "stop", "break", "next", "rest", "start").indexOf(act);
        PendingIntent pending = PendingIntent.getBroadcast(c, code, intent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new NotificationCompat.Action.Builder(0, label, pending).build();
    }

    private static void flush(Context c, JSONObject h) {
        JSONObject waiting = h.optJSONObject("waiting");
        if (waiting == null) return;
        for (Iterator<String> it = waiting.keys(); it.hasNext(); ) {
            String room = it.next();
            JSONObject n = waiting.optJSONObject(room);
            if (n != null && !front) notify(c, room, NOTE, n.optString("title"), n.optString("body"));
        }
        h.remove("waiting");
    }

    /** After a reboot or an update: the alarms again, and the countdown, from what was kept. */
    static synchronized void rearm(Context c) {
        JSONObject h = held(c);
        long now = System.currentTimeMillis();
        JSONObject b = h.optJSONObject("bell");
        if (b != null && b.optLong("at") > now) exact(c, alarm(c, Receiver.BELL, b.optInt("id"), b), b.optLong("at"));
        JSONObject call = h.optJSONObject("call");
        if (call != null && call.optLong("at") > now) exact(c, alarm(c, Receiver.CALL, CALL, call), call.optLong("at"));
        JSONObject ring = h.optJSONObject("ring");
        if (ring != null && ring.optBoolean("paused")) countdown(c, ring, false);
        else if (ring != null && ring.has("during") && ring.optLong("at") > now) countdown(c, ring, true);
        boolean unplugged = unplug(c, h);
        JSONObject reminders = h.optJSONObject("reminders");
        long today = midnight(now);
        for (Iterator<String> it = reminders == null ? null : reminders.keys(); it != null && it.hasNext(); ) {
            JSONObject e = reminders.optJSONObject(it.next());
            if (e != null && Remind.missed(e, now, today)) postReminder(c, h, e);
        }
        armReminders(c, h, now);
        // The plugin's reminders just taken back (the first run after an update), or a new day since
        // the last plan: planned again now from the rows held, with no page needed. Else the 07:00
        // note after an overnight update would wait for the app to be opened.
        JSONObject rows = h.optJSONObject("rows");
        if (Remind.replans(unplugged, h, now)) remind(c, h, rows);
        save(c);
    }

    // Every held reminder still to come, armed: the same PendingIntent again only moves its time, so
    // alarms a force stop cleared come back at the next plan.
    private static void armReminders(Context c, JSONObject h, long now) {
        // An exact alarm, as the bell's: a reminder at 09:00 is not one at 09:40. Refused (only
        // Android 12 can), it is still held, and a boot later that day shows it then.
        for (JSONObject e : Remind.toArm(h.optJSONObject("reminders"), now)) exact(c, alarm(c, Receiver.REMIND, e.optInt("id"), null), e.optLong("at"));
    }

    private static long midnight(long now) {
        Calendar cal = Calendar.getInstance();
        cal.setTimeInMillis(now);
        cal.set(Calendar.HOUR_OF_DAY, 0);
        cal.set(Calendar.MINUTE, 0);
        cal.set(Calendar.SECOND, 0);
        cal.set(Calendar.MILLISECOND, 0);
        return cal.getTimeInMillis();
    }

    /**
     * Task reminders and morning notes, from either feeder: the page's set (CountdownPlugin) or the
     * service's (Remind.plan), the task range whole. What is held is made equal to it by
     * capacitor.ts's rule (Remind.reconcile): one shown stays though its words have changed.
     */
    static synchronized void reminders(Context c, JSONArray want) {
        JSONObject h = held(c);
        unplug(c, h);
        JSONObject held = h.optJSONObject("reminders");
        try {
            if (held == null) h.put("reminders", held = new JSONObject());
        } catch (JSONException ignored) {
            // put never throws for an object.
        }
        java.util.List<Integer> gone = new java.util.ArrayList<>();
        long now = System.currentTimeMillis();
        Remind.reconcile(held, want == null ? new JSONArray() : want, now, gone);
        for (int id : gone) {
            alarms(c).cancel(alarm(c, Receiver.REMIND, id, null));
            NotificationManagerCompat.from(c).cancel(id);
        }
        armReminders(c, h, now);
        save(c);
    }

    /** A reminder's alarm (Receiver): it shows, with Start as the timer stands now. */
    static synchronized void reminded(Context c, int id) {
        JSONObject h = held(c);
        JSONObject reminders = h.optJSONObject("reminders");
        JSONObject e = reminders == null ? null : reminders.optJSONObject(String.valueOf(id));
        // Taken back since the alarm was set: nothing.
        if (e == null) return;
        postReminder(c, h, e);
        save(c);
    }

    // A Start refused: the reminder again, as it now shows.
    private static synchronized void remindAgain(Context c, int id) {
        JSONObject reminders = held(c).optJSONObject("reminders");
        JSONObject e = reminders == null ? null : reminders.optJSONObject(String.valueOf(id));
        if (e == null) return;
        postReminder(c, held(c), e);
        save(c);
    }

    private static void postReminder(Context c, JSONObject h, JSONObject e) {
        JSONObject w = h.optJSONObject("words");
        channels(c, w);
        JSONObject state = h.optJSONObject("state");
        JSONObject says = Remind.shows(e, state, System.currentTimeMillis() + h.optLong("offset"), w == null ? null : w.optJSONObject("remind"));
        int id = e.optInt("id");
        // Its tap opens the app; a morning note's opens Today (CountdownPlugin.carry).
        Intent open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        if (open != null && says.optBoolean("today")) open.putExtra(OPEN, "today");
        // Once: drawn again without Start after a refused tap, it says nothing a second time.
        NotificationCompat.Builder n = builder(c, "remind", says.optString("title"), says.optString("body"), open, id).setOnlyAlertOnce(true);
        if (says.has("lines")) n.setStyle(new NotificationCompat.BigTextStyle().bigText(says.optString("lines")));
        // A broadcast, never an activity (android-notifications): the lap starts with the app closed.
        if (says.has("start")) n.addAction(button(c, "start", says.optString("label"), null, id, says.optString("start")));
        show(c, null, id, n);
        try {
            e.put("shown", true);
        } catch (JSONException ignored) {
            // put never throws for a boolean.
        }
    }

    // Once per install of this build: the notification plugin's task reminders from before (Remind.unplug).
    // True when it took any back: what they were is planned again at once (rearm).
    private static boolean unplug(Context c, JSONObject h) {
        if (h.optBoolean("unplugged")) return false;
        boolean any = Remind.unplug(c);
        try {
            h.put("unplugged", true);
        } catch (JSONException ignored) {
            // put never throws for a boolean.
        }
        return any;
    }

    private static void notify(Context c, String room, int id, String title, String body) {
        Intent open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        if (open != null) open.putExtra(OPEN, "room");
        post(c, room, id, "rooms", title, body, open);
    }

    /**
     * A called lap's alarm, at its minute. Its tap opens the app, which starts the lap if this phone
     * is idle. The lap together starts only within that minute, so the notification goes with it.
     */
    static void called(Context c, Intent i) {
        // To the end of the call's minute, not a minute from now: an alarm Doze delivered late has less.
        long at = i.getLongExtra("at", 0);
        long left = at > 0 ? at + MIN_MS - System.currentTimeMillis() : MIN_MS;
        if (left <= 0) return;
        show(c, null, CALL, builder(c, "remind", i.getStringExtra("title"), i.getStringExtra("body"), null, CALL).setTimeoutAfter(left));
    }

    /**
     * "I'm in" or "I'm out" tapped on a called lap's notification, before the request goes: the form
     * asked for is the one shown, so the server's echo of it, which may come before the reply, does
     * not read as an answer given elsewhere.
     */
    static synchronized void answering(Context c, String room, String call, boolean wanted) {
        JSONObject rooms = held(c).optJSONObject("rooms");
        JSONObject r = rooms == null || room == null ? null : rooms.optJSONObject(room);
        if (r == null || call == null || !call.equals(r.optString("noted"))) return;
        try {
            r.put("shownIn", wanted);
        } catch (JSONException ignored) {
            // put never throws for a boolean.
        }
        save(c);
    }

    private static void post(Context c, String tag, int id, String channel, String title, String body, Intent open) {
        show(c, tag, id, builder(c, channel, title, body, open, id));
    }

    private static NotificationCompat.Builder builder(Context c, String channel, String title, String body, Intent open, int code) {
        if (open == null) open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        PendingIntent tap = PendingIntent.getActivity(c, code, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new NotificationCompat.Builder(c, channel)
            .setSmallIcon(R.drawable.ic_stat_heirloom)
            .setColor(ContextCompat.getColor(c, R.color.you))
            .setContentTitle(title)
            .setContentText(body)
            .setAutoCancel(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(tap);
    }

    private static void show(Context c, String tag, int id, NotificationCompat.Builder n) {
        try {
            NotificationManagerCompat.from(c).notify(tag, id, n.build());
        } catch (SecurityException e) {
            // Notifications refused since: nothing to show it with.
        }
    }

    /**
     * A new call's text and button (DESIGN.md, "A bell you can answer"): the room's name with
     * "I'm in"; once in, "You're in. It starts at 15:00." with "I'm out"; after a try that did not
     * reach the server, "Could not reach your server." with the button it had. {text, label}.
     */
    static String[] form(JSONObject cw, String room, String time, boolean in, boolean failed) {
        String text = failed ? cw.optString("unreached") : in ? fill(cw.optString("youre"), "time", time) : fill(cw.optString("body"), "room", room);
        return new String[] { text, in ? cw.optString("out") : cw.optString("in") };
    }

    // The new call's notification in one of its forms. Its button is the service's one write.
    // `until`: a minute past the call's start, in this phone's time, when the call is over and the
    // notification leaves by itself, heard of or not.
    private static void announce(Context c, JSONObject cw, String room, String call, String title, String name, String time, long until, boolean in, boolean failed) {
        String[] f = form(cw, name, time, in, failed);
        Intent open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        if (open != null) open.putExtra(OPEN, "room");
        NotificationCompat.Builder n = builder(c, "rooms", title, f[0], open, CALLED);
        Intent answer = new Intent(c, Receiver.class).setAction(Receiver.IN)
            .putExtra("room", room).putExtra("call", call).putExtra("in", !in)
            .putExtra("title", title).putExtra("name", name).putExtra("time", time).putExtra("until", until);
        n.addAction(new NotificationCompat.Action.Builder(0, f[1], PendingIntent.getBroadcast(c, room.hashCode(), answer, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT)).build());
        // Redrawn in place with new words: it buzzed once already.
        n.setOnlyAlertOnce(true);
        n.setTimeoutAfter(Math.max(1, until - System.currentTimeMillis()));
        show(c, room, CALLED, n);
    }

    /** A call ends a minute after its start (protocol section 15). */
    static final long MIN_MS = 60000;

    /** Whether the new-call notification shown for `noted` must go: the room's call is now gone (null), another one, or over (`at`, this phone's time). */
    static boolean dropsNote(String noted, String id, long at, long now) {
        return noted != null && (id == null || !noted.equals(id) || at + MIN_MS <= now);
    }

    /** Whether the call alarm `held` is for this room's call and you are no longer in it: gone, another call, or out. */
    static boolean dropsAlarm(JSONObject held, String room, String id, boolean in) {
        return held != null && room.equals(held.optString("room")) && !(id != null && id.equals(held.optString("id")) && in);
    }

    /**
     * A room's call as a room message now says it, from either feeder: the service's socket, or the
     * page's (it forwards each message it hears live, never one it kept). A new-call notification
     * for a call taken back, replaced or over leaves the shade; the alarm of a call of this room you
     * are no longer in is taken off, or forgotten once its minute has come, as call() does.
     */
    static synchronized void ended(Context c, JSONObject m) {
        JSONObject h = held(c);
        String room = m.optString("room");
        JSONObject call = m.optBoolean("gone") ? null : m.optJSONObject("call");
        String id = call == null ? null : call.optString("id");
        long now = System.currentTimeMillis();
        String me = "";
        JSONArray members = m.optJSONArray("members");
        for (int i = 0; members != null && i < members.length(); i++) {
            JSONObject member = members.optJSONObject(i);
            if (member != null && member.optBoolean("you")) me = member.optString("id");
        }
        boolean in = call != null && call.optJSONArray("in") != null && call.optJSONArray("in").toString().contains(JSONObject.quote(me));
        JSONObject rooms = h.optJSONObject("rooms");
        JSONObject r = rooms == null ? null : rooms.optJSONObject(room);
        boolean changed = false;
        // Gone, replaced or over; or answered in the app or on the laptop, which this form does not say.
        boolean noted = r != null && !r.isNull("noted");
        if (noted && (dropsNote(r.optString("noted"), id, call == null ? 0 : call.optLong("at") - h.optLong("offset"), now) || (r.has("shownIn") && r.optBoolean("shownIn") != in))) {
            NotificationManagerCompat.from(c).cancel(room, CALLED);
            r.remove("noted");
            r.remove("shownIn");
            changed = true;
        }
        // Notes read in the app, here or on the laptop (protocol section 15, notes_read): the one shown leaves.
        if (r != null && r.has("shownNote") && m.optLong("notes_read") >= r.optLong("shownNote")) {
            NotificationManagerCompat.from(c).cancel(room, NOTE);
            JSONObject waiting = h.optJSONObject("waiting");
            if (waiting != null) waiting.remove(room);
            r.remove("shownNote");
            changed = true;
        }
        JSONObject held = h.optJSONObject("call");
        if (dropsAlarm(held, room, id, in)) {
            try {
                if (call(held, null, now, false) == OFF) {
                    alarms(c).cancel(alarm(c, Receiver.CALL, CALL, null));
                    NotificationManagerCompat.from(c).cancel(CALL);
                }
                h.put("call", JSONObject.NULL);
            } catch (JSONException ignored) {
                // put never throws for NULL.
            }
            changed = true;
        }
        if (changed) save(c);
    }

    static final int JOINED = 0;
    static final int UNREACHED = 1;
    static final int OVER = 2;

    /** What came of "I'm in": JOINED on a 2xx; UNREACHED with no answer (null); OVER on any refusal, a 404 `call` most of all: the call has started or was taken back. */
    static int outcome(Integer status) {
        if (status == null) return UNREACHED;
        return status >= 200 && status < 300 ? JOINED : OVER;
    }

    /** "I'm in" or "I'm out" was tapped, and the server answered `status`, or nothing (null). */
    static synchronized void answered(Context c, Intent i, Integer status) {
        int outcome = outcome(status);
        String tag = i.getStringExtra("room");
        // The call is over or will not have you: its notification has nothing left to offer.
        if (outcome == OVER) {
            if (tag != null) NotificationManagerCompat.from(c).cancel(tag, CALLED);
            return;
        }
        boolean ok = outcome == JOINED;
        JSONObject h = held(c);
        JSONObject w = h.optJSONObject("words");
        JSONObject cw = w == null ? null : w.optJSONObject("call");
        String room = i.getStringExtra("room");
        String call = i.getStringExtra("call");
        boolean wanted = i.getBooleanExtra("in", true);
        if (cw == null || room == null || call == null) return;
        announce(c, cw, room, call, i.getStringExtra("title"), i.getStringExtra("name"), i.getStringExtra("time"), i.getLongExtra("until", 0), ok == wanted, !ok);
        JSONObject rooms = h.optJSONObject("rooms");
        JSONObject r = rooms == null ? null : rooms.optJSONObject(room);
        try {
            // The form this button drew: the server's echo of the same answer leaves it alone.
            if (r != null && call.equals(r.optString("noted"))) {
                r.put("shownIn", ok == wanted);
                save(c);
            }
        } catch (JSONException ignored) {
            // put never throws for a boolean.
        }
        if (!ok || r == null || !call.equals(r.optString("call"))) return;
        try {
            // The server will say the same in the room's next message; the alarm need not wait for it.
            r.put("in", wanted ? new JSONObject().put("id", call).put("at", r.optLong("at")).put("by", r.optString("by")) : JSONObject.NULL);
            calls(c, h);
        } catch (JSONException ignored) {
            // put never throws for these values.
        }
        save(c);
    }

    private static void quiet(Context c, String room) {
        NotificationManagerCompat.from(c).cancel(room, NOTE);
        NotificationManagerCompat.from(c).cancel(room, CALLED);
    }

    static synchronized void channels(Context c) {
        channels(c, held(c).optJSONObject("words"));
    }

    /** The service's quiet channel and the rooms' channel, named from the page's words. Creating one again renames it. */
    // Made even without words: the service's notification on a channel that does not exist crashes
    // the app from inside Android, where nothing can catch it.
    static void channels(Context c, JSONObject w) {
        String app = c.getString(R.string.app_name);
        NotificationManagerCompat nm = NotificationManagerCompat.from(c);
        nm.createNotificationChannel(new NotificationChannelCompat.Builder("keep", NotificationManagerCompat.IMPORTANCE_MIN).setName(channelName(w, "keep", app)).setShowBadge(false).build());
        nm.createNotificationChannel(new NotificationChannelCompat.Builder("rooms", NotificationManagerCompat.IMPORTANCE_DEFAULT).setName(channelName(w, "rooms", app)).build());
        // High, to show over the lock screen and as a heads-up, and silent: Bell plays the sound and
        // the buzz itself, so "Ring even on silent" can come through Mute.
        nm.createNotificationChannel(new NotificationChannelCompat.Builder("bell", NotificationManagerCompat.IMPORTANCE_HIGH).setName(channelName(w, "bell", app))
            .setSound(null, null).setVibrationEnabled(false).build());
        // Reminders, as the page makes it (capacitor.ts: default importance, its sound, a buzz): the
        // native side posts on it, and a phone where the page has not started since install has none.
        // Named by the app only while there is none: the page's name is not taken back.
        if (!channelName(w, "remind", "").isEmpty() || nm.getNotificationChannelCompat("remind") == null) {
            nm.createNotificationChannel(new NotificationChannelCompat.Builder("remind", NotificationManagerCompat.IMPORTANCE_DEFAULT).setName(channelName(w, "remind", app))
                .setVibrationEnabled(true).build());
        }
        for (String gone : GONE) nm.deleteNotificationChannel(gone);
    }

    /** A channel's name from the page's words (`channels.<key>`), or the app's name until it has said one. */
    static String channelName(JSONObject w, String key, String app) {
        JSONObject names = w == null ? null : w.optJSONObject("channels");
        String name = names == null ? "" : names.optString(key);
        return name.isEmpty() ? app : name;
    }

    // The countdown: running, a live countdown Android draws itself to `at` and takes away at the
    // end; paused, the time left standing still. Its buttons carry a tap to the server (button()).
    private static void countdown(Context c, JSONObject ring, boolean running) {
        long end = ring.optLong("at");
        Intent open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        PendingIntent tap = PendingIntent.getActivity(c, COUNTDOWN, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(c, "countdown")
            .setSmallIcon(R.drawable.ic_stat_heirloom)
            .setColor(ContextCompat.getColor(c, R.color.you))
            .setContentTitle(ring.optString("during"))
            .setOngoing(true)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(tap);
        if (running) {
            builder.setWhen(countingTo(end)).setShowWhen(true).setUsesChronometer(true).setChronometerCountDown(true).setTimeoutAfter(Math.max(1, end - System.currentTimeMillis()));
        } else {
            builder.setContentText(ring.optString("left")).setShowWhen(false);
        }
        JSONObject actions = ring.optJSONObject("actions");
        if (actions != null) {
            String run = actions.isNull("run") ? null : actions.optString("run");
            String task = actions.isNull("task") ? null : actions.optString("task");
            // A break never pauses (core/timer.ts) and its plan carries no Pause: with no word for
            // "Start the next lap now" yet (words kept from before an update) it has Done for now alone.
            String first = !running ? "resume" : actions.has("next") ? "next" : actions.has("pause") ? "pause" : null;
            for (String act : new String[] { first, "stop" }) if (act != null) builder.addAction(button(c, act, actions.optString(act), run, 0, task));
        }
        NotificationManagerCompat nm = NotificationManagerCompat.from(c);
        try {
            // The still form has its own id. The running form is posted with setTimeoutAfter, which
            // Android keeps as an alarm keyed by the notification; reposting that key without a timeout
            // does not take the alarm back before Android 14, so a paused one on the same id would
            // vanish when the old lap would have ended.
            nm.cancel(running ? PAUSED : COUNTDOWN);
            nm.notify(running ? COUNTDOWN : PAUSED, builder.build());
        } catch (SecurityException e) {
            // Not allowed to notify: the bell's own check says so; the countdown just is not shown.
        }
    }

    private static void clearCountdown(Context c) {
        NotificationManagerCompat.from(c).cancel(COUNTDOWN);
        NotificationManagerCompat.from(c).cancel(PAUSED);
    }

    private static AlarmManager alarms(Context c) {
        return (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
    }

    // The alarm's PendingIntent: one per request code, its words in the extras so the receiver needs no file.
    private static PendingIntent alarm(Context c, String action, int id, JSONObject words) {
        Intent i = new Intent(c, Receiver.class).setAction(action).putExtra("id", id);
        if (words != null) i.putExtra("title", words.optString("title")).putExtra("body", words.optString("body"));
        if (words != null && words.optJSONArray("answers") != null) i.putExtra("answers", words.optJSONArray("answers").toString());
        if (words != null && !words.isNull("run")) i.putExtra("run", words.optString("run"));
        if (words != null && !words.isNull("task")) i.putExtra("task", words.optString("task"));
        if (words != null && words.optLong("at") > 0) i.putExtra("at", words.optLong("at"));
        return PendingIntent.getBroadcast(c, id, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    // setExactAndAllowWhileIdle with RTC_WAKEUP: exact, and it fires in Doze. Without the exact
    // permission (only Android 12 can refuse it) this throws rather than fall back to inexact.
    private static boolean exact(Context c, PendingIntent pi, long at) {
        try {
            alarms(c).setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            return true;
        } catch (SecurityException e) {
            return false;
        }
    }

    // The wall clock as strings.ts `wall` says it: "15:00".
    private static String wall(long ms) {
        Calendar cal = Calendar.getInstance();
        cal.setTimeInMillis(ms);
        return String.format(Locale.ROOT, "%02d:%02d", cal.get(Calendar.HOUR_OF_DAY), cal.get(Calendar.MINUTE));
    }

    private static String nz(String s) {
        return s == null ? "" : s;
    }

    private static Object orNull(Object o) {
        return o == null ? JSONObject.NULL : o;
    }

    private static AtomicFile file(Context c) {
        return new AtomicFile(new File(c.getNoBackupFilesDir(), "shade.json"));
    }

    private static JSONObject held(Context c) {
        if (held != null) return held;
        try {
            held = new JSONObject(new String(file(c).readFully(), StandardCharsets.UTF_8));
        } catch (IOException | JSONException e) {
            held = new JSONObject();
        }
        return held;
    }

    private static void save(Context c) {
        AtomicFile f = file(c);
        FileOutputStream out = null;
        try {
            out = f.startWrite();
            out.write(held(c).toString().getBytes(StandardCharsets.UTF_8));
            f.finishWrite(out);
        } catch (IOException e) {
            if (out != null) f.failWrite(out);
        }
    }
}
