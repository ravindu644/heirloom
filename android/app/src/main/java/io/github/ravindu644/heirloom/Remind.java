package io.github.ravindu644.heirloom;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import androidx.core.app.NotificationManagerCompat;
import com.capacitorjs.plugins.localnotifications.NotificationStorage;
import com.capacitorjs.plugins.localnotifications.TimedNotificationPublisher;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Task reminders and the morning note while the page is away (ARCHITECTURE section 6, "Android,
 * reminders while the app is closed"): the rules of client/src/core/today.ts and the ids of
 * client/src/platform/reminders.ts, ported as they are, so the service plans the very notifications
 * the page would. today.json's `roll` and `remind` cases run against both. Only the task range:
 * habits are the page's.
 */
final class Remind {

    static final long DAY_MS = 86400000L;
    /** real.ts: deleted for good, and the floor and ceiling of a moment a row may hold. */
    static final double GONE = 1577836800000.0;
    private static final double LATEST = 7258118400000.0;
    /** reminders.ts: the window, the cap, and the ranges. */
    static final int AHEAD_DAYS = 14;
    static final int MAX_DUE = 400;
    static final int FIRST_ID = 100000;
    static final int LAST_ID = FIRST_ID + 4096 * 16 - 1;
    static final int FIRST_TASK_ID = 200000;
    static final int TASK_SLOTS = 65536;
    static final int LAST_TASK_ID = FIRST_TASK_ID + TASK_SLOTS - 1;

    private static final Pattern DAY = Pattern.compile("(\\d{4})-(\\d{2})-(\\d{2})");
    private static final Pattern TIME = Pattern.compile("([01]\\d|2[0-3]):[0-5]\\d");
    private static final Pattern MADE = Pattern.compile("-(\\d{4})(\\d{2})(\\d{2})$");

    private Remind() {}

    // Days. java.time needs API 26 and minSdk is 24: civil dates by Howard Hinnant's algorithms,
    // in days since 1970-01-01, as Date.parse and toISOString read a day in UTC.

    static long epochDay(long y, long m, long d) {
        y -= m <= 2 ? 1 : 0;
        long era = Math.floorDiv(y, 400);
        long yoe = y - era * 400;
        long doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
        return era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468;
    }

    static String civil(long z) {
        z += 719468;
        long era = Math.floorDiv(z, 146097);
        long doe = z - era * 146097;
        long yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
        long doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        long mp = (5 * doy + 2) / 153;
        long d = doy - (153 * mp + 2) / 5 + 1;
        long m = mp < 10 ? mp + 3 : mp - 9;
        return String.format(Locale.ROOT, "%04d-%02d-%02d", yoe + era * 400 + (m <= 2 ? 1 : 0), m, d);
    }

    /** Date.parse of a day as V8 reads one, in days: a 29th to 31st past the month's end runs on into the next. Null for no day. */
    static Long parse(String day) {
        Matcher m = day == null ? null : DAY.matcher(day);
        if (m == null || !m.matches()) return null;
        int mo = Integer.parseInt(m.group(2)), d = Integer.parseInt(m.group(3));
        if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
        return epochDay(Long.parseLong(m.group(1)), mo, 1) + d - 1;
    }

    /** real.ts isDay: a real calendar day, from 2020 on. */
    static boolean isDay(Object v) {
        Long e = v instanceof String ? parse((String) v) : null;
        return e != null && civil(e).equals(v) && moment(e * DAY_MS);
    }

    private static boolean moment(double ms) {
        return ms >= GONE && ms < LATEST;
    }

    /** streak.ts weekday: 0 Monday to 6 Sunday. */
    static int weekday(long day) {
        return (int) Math.floorMod(day + 3, 7L);
    }

    /** today.ts dayAfter, the rule as a weekday mask (127 every day). */
    static String dayAfter(int mask, String day) {
        long e = parse(day) + 1;
        while (((mask >> weekday(e)) & 1) == 0) e++;
        return civil(e);
    }

    // Tasks: today.ts asTask, the fields reminders read.

    static final class Task {
        String id, title, parent, due, time, order;
        Integer estimate;
        /** The weekdays it repeats on, 127 for every day; 0 for no repeat. */
        int repeat;
        boolean done;
        Double deleted;

        Task copy(String id, String due, String parent) {
            Task t = new Task();
            t.id = id;
            t.title = title;
            t.parent = parent;
            t.due = due;
            t.time = time;
            t.order = order;
            t.estimate = estimate;
            t.repeat = repeat;
            return t;
        }
    }

    /** A row as asTask reads it; null without a title. */
    static Task task(String id, JSONObject row) {
        Object title = row.opt("title");
        if (!(title instanceof String)) return null;
        Task t = new Task();
        t.id = id;
        t.title = (String) title;
        Object e = row.opt("estimate");
        double est = e instanceof Number ? ((Number) e).doubleValue() : 0;
        t.estimate = est >= 1 && est == Math.rint(est) && !Double.isInfinite(est) ? (int) est : null;
        t.parent = row.opt("parent") instanceof String ? row.optString("parent") : null;
        t.due = isDay(row.opt("due")) ? row.optString("due") : null;
        Object time = row.opt("time");
        t.time = time instanceof String && TIME.matcher((String) time).matches() ? (String) time : null;
        JSONObject r = row.optJSONObject("repeat");
        Object days = r == null ? null : r.opt("days");
        if (r != null && "day".equals(r.opt("every"))) t.repeat = 127;
        else if (r != null && "week".equals(r.opt("every")) && days instanceof Number && ((Number) days).doubleValue() == ((Number) days).intValue()) {
            int mask = ((Number) days).intValue();
            t.repeat = mask >= 1 && mask <= 127 ? mask : 0;
        }
        Object done = row.opt("done");
        t.done = done instanceof Number && moment(((Number) done).doubleValue());
        Object deleted = row.opt("deleted");
        t.deleted = deleted instanceof Number && !Double.isNaN(((Number) deleted).doubleValue()) && !Double.isInfinite(((Number) deleted).doubleValue()) ? ((Number) deleted).doubleValue() : null;
        t.order = row.opt("order") instanceof String ? row.optString("order") : "";
        return t;
    }

    static String series(String id) {
        return id.replaceAll("-\\d{8}$", "");
    }

    static String rowFor(String id, String day) {
        return series(id) + "-" + day.replace("-", "");
    }

    static String dayOf(Task t) {
        Matcher m = MADE.matcher(t.id);
        if (m.find()) return m.group(1) + "-" + m.group(2) + "-" + m.group(3);
        return t.due == null ? "" : t.due;
    }

    static boolean deletedAhead(Task t, int off) {
        Long day = parse(dayOf(t));
        return t.deleted != null && t.deleted != GONE && day != null && t.deleted < day * DAY_MS - off * 60000.0;
    }

    static final Comparator<Task> BY_ORDER = (a, b) -> a.order.equals(b.order) ? a.id.compareTo(b.id) : a.order.compareTo(b.order);

    /** A row the new day writes: today.ts RowCopy. */
    static final class Copy {
        final String id, due, copies, parent;

        Copy(String id, String due, String copies, String parent) {
            this.id = id;
            this.due = due;
            this.copies = copies;
            this.parent = parent;
        }
    }

    private static Map<String, Task> byId(List<Task> tasks) {
        Map<String, Task> by = new LinkedHashMap<>();
        for (Task t : tasks) by.put(t.id, t);
        return by;
    }

    private static String or(String s) {
        return s == null ? "" : s;
    }

    /** today.ts roll: what the new day of `today` writes. */
    static List<Copy> roll(List<Task> tasks, String today, int off) {
        Map<String, Task> newest = new LinkedHashMap<>();
        for (Task t : tasks) {
            if (t.parent != null || deletedAhead(t, off)) continue;
            Task held = newest.get(series(t.id));
            int c = held == null ? 1 : or(t.due).compareTo(or(held.due));
            if (c > 0 || (c == 0 && t.id.compareTo(held.id) > 0)) newest.put(series(t.id), t);
        }
        Map<String, Task> ids = byId(tasks);
        List<Copy> out = new ArrayList<>();
        for (Task t : newest.values()) {
            if (t.repeat == 0 || t.deleted != null) continue;
            String day = dayAfter(t.repeat, civil(parse(today) - 7));
            for (String next = dayAfter(t.repeat, day); next.compareTo(today) <= 0; next = dayAfter(t.repeat, day)) day = next;
            Task held = ids.get(rowFor(t.id, day));
            if ((t.due == null || day.compareTo(t.due) > 0) && (held == null || deletedAhead(held, off))) {
                String id = rowFor(t.id, day);
                out.add(new Copy(id, day, t.id, null));
                List<Task> subs = new ArrayList<>();
                for (Task s : tasks) if (t.id.equals(s.parent) && s.deleted == null) subs.add(s);
                Collections.sort(subs, BY_ORDER);
                for (Task s : subs) out.add(new Copy(rowFor(s.id, day), null, s.id, id));
            }
        }
        return out;
    }

    /** today.ts rolled: the tasks as they stand on `day` once its new day is written. */
    static List<Task> rolled(List<Task> tasks, String day, int off) {
        Map<String, Task> by = byId(tasks);
        for (Copy c : roll(tasks, day, off)) by.put(c.id, by.get(c.copies).copy(c.id, c.due, c.parent));
        return new ArrayList<>(by.values());
    }

    /** today.ts plan, its Today and Upcoming lists. `running`: the task a lap is on. */
    static List<List<Task>> plan(List<Task> tasks, String day, int off, String running) {
        Map<String, String> reached = new HashMap<>();
        for (Task t : tasks) {
            if (t.parent != null || deletedAhead(t, off)) continue;
            String at = dayOf(t);
            if (!at.isEmpty() && at.compareTo(day) <= 0 && at.compareTo(or(reached.get(series(t.id)))) > 0) reached.put(series(t.id), at);
        }
        List<Task> today = new ArrayList<>(), later = new ArrayList<>();
        for (Task t : tasks) {
            boolean passed = !t.id.equals(running) && or(reached.get(series(t.id))).compareTo(dayOf(t)) > 0;
            if (t.parent != null || t.done || t.deleted != null || passed) continue;
            (t.due == null || t.due.compareTo(day) <= 0 ? today : later).add(t);
        }
        Collections.sort(today, BY_ORDER);
        // Of a series, one row at a time: none on Upcoming while one is on Today, else its earliest.
        Map<String, Task> first = new HashMap<>();
        for (Task t : today) first.put(series(t.id), t);
        List<Task> soonest = new ArrayList<>(later);
        Collections.sort(soonest, (a, b) -> a.due.equals(b.due) ? a.id.compareTo(b.id) : a.due.compareTo(b.due));
        for (Task t : soonest) if (!first.containsKey(series(t.id))) first.put(series(t.id), t);
        List<Task> upcoming = new ArrayList<>();
        for (Task t : later) if (first.get(series(t.id)) == t) upcoming.add(t);
        Collections.sort(upcoming, BY_ORDER);
        List<List<Task>> lists = new ArrayList<>();
        lists.add(today);
        lists.add(upcoming);
        return lists;
    }

    /** One task to remind of: sync/today.ts timed. */
    static final class Timed {
        final String id, title, day, time;

        Timed(String id, String title, String day, String time) {
            this.id = id;
            this.title = title;
            this.day = day;
            this.time = time;
        }
    }

    /**
     * sync/today.ts timed: each open row with a day and a time (a subtask while its parent is there
     * and not deleted), then each repeating series' row not written yet on the days of the window
     * (core/today.ts timedAhead), by day, time and id.
     */
    static List<Timed> timed(List<Task> tasks, String from, int n, int off) {
        Map<String, Task> by = byId(tasks);
        List<Timed> out = new ArrayList<>();
        for (Task t : tasks) {
            Task parent = t.parent == null ? null : by.get(t.parent);
            boolean shown = t.parent == null || (parent != null && parent.deleted == null);
            if (t.due != null && t.time != null && !t.done && t.deleted == null && shown) out.add(new Timed(t.id, t.title, t.due, t.time));
        }
        for (int i = 0; i < n; i++) {
            String day = civil(parse(from) + i);
            for (Copy c : roll(tasks, day, off)) {
                Task t = by.get(c.copies);
                if (day.equals(c.due) && t.time != null) out.add(new Timed(c.id, t.title, day, t.time));
            }
        }
        Collections.sort(out, (a, b) -> (a.day + " " + a.time + " " + a.id).compareTo(b.day + " " + b.time + " " + b.id));
        return out;
    }

    /** One day's morning note: core/today.ts mornings. */
    static final class Morning {
        final String day;
        final List<String> titles;
        final int laps;

        Morning(String day, List<String> titles, int laps) {
            this.day = day;
            this.titles = titles;
            this.laps = laps;
        }
    }

    /** core/today.ts mornings: Today's list on each day of the window as if its new day were written, and the laps still planned on it. */
    static List<Morning> mornings(List<Task> tasks, String from, int n, int off, Map<String, Integer> laps) {
        List<Morning> out = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            String day = civil(parse(from) + i);
            List<String> titles = new ArrayList<>();
            int left = 0;
            for (Task t : plan(rolled(tasks, day, off), day, off, null).get(0)) {
                titles.add(t.title);
                Integer had = laps.get(t.id);
                // plannedLeft: the estimate less the laps it has, never under 0.
                left += Math.max(0, (t.estimate == null ? 0 : t.estimate) - (had == null ? 0 : had));
            }
            if (!titles.isEmpty()) out.add(new Morning(day, titles, left));
        }
        return out;
    }

    // reminders.ts upcoming, for the task range.

    /** A Reminder with a day: the task's id or `morning-` and the day as its key. */
    static final class Want {
        final String key, title, body, time, day;
        final List<String> lines;

        Want(String key, String title, String body, String time, String day, List<String> lines) {
            this.key = key;
            this.title = title;
            this.body = body;
            this.time = time;
            this.day = day;
            this.lines = lines;
        }
    }

    static final class Due {
        final int id;
        final long at;
        final String title, body, sig;
        final List<String> lines;

        Due(int id, long at, String title, String body, String sig, List<String> lines) {
            this.id = id;
            this.at = at;
            this.title = title;
            this.body = body;
            this.sig = sig;
            this.lines = lines;
        }
    }

    /** reminders.ts slots: FNV-1a over the key's UTF-16 units, two on one slot moved apart in key order. */
    static Map<String, Integer> slots(List<String> keys, int count) {
        Map<String, Integer> out = new HashMap<>();
        boolean[] taken = new boolean[count];
        for (String key : new TreeSet<>(keys)) {
            int h = 0x811c9dc5;
            for (int i = 0; i < key.length(); i++) h = (h ^ key.charAt(i)) * 0x01000193;
            int slot = (int) (Integer.toUnsignedLong(h) % count);
            while (taken[slot]) slot = (slot + 1) % count;
            taken[slot] = true;
            out.put(key, slot);
        }
        return out;
    }

    /** reminders.ts upcoming for reminders with a day: after `since`, on the days of the window from `now`'s, nearest first, at most `max`. */
    static List<Due> upcoming(List<Want> wants, long now, long since, int max) {
        List<String> keys = new ArrayList<>();
        for (Want w : wants) keys.add(w.key);
        Map<String, Integer> slot = slots(keys, TASK_SLOTS);
        Calendar cal = Calendar.getInstance();
        cal.setTimeInMillis(now);
        long start = epochDay(cal.get(Calendar.YEAR), cal.get(Calendar.MONTH) + 1, cal.get(Calendar.DAY_OF_MONTH));
        List<Due> out = new ArrayList<>();
        for (Want w : wants) {
            Matcher t = TIME.matcher(w.time == null ? "" : w.time);
            Matcher d = DAY.matcher(w.day == null ? "" : w.day);
            if (!t.matches() || !d.matches()) continue;
            int day = Integer.parseInt(d.group(3));
            // new Date(y, m, d, h, min): the zone's own rules for that date; Feb 30 runs into March and is no day.
            cal.clear();
            cal.set(Integer.parseInt(d.group(1)), Integer.parseInt(d.group(2)) - 1, day, Integer.parseInt(w.time.substring(0, 2)), Integer.parseInt(w.time.substring(3)));
            long at = cal.getTimeInMillis();
            long offset = epochDay(cal.get(Calendar.YEAR), cal.get(Calendar.MONTH) + 1, cal.get(Calendar.DAY_OF_MONTH)) - start;
            if (cal.get(Calendar.DAY_OF_MONTH) != day || offset < 0 || offset >= AHEAD_DAYS || at <= since) continue;
            StringBuilder sig = new StringBuilder("[").append(quote(w.key)).append(',').append(at).append(',').append(quote(w.title)).append(',').append(quote(w.body));
            if (w.lines != null) for (String line : w.lines) sig.append(',').append(quote(line));
            out.add(new Due(FIRST_TASK_ID + slot.get(w.key), at, w.title, w.body, sig.append(']').toString(), w.lines));
        }
        Collections.sort(out, (a, b) -> Long.compare(a.at, b.at));
        return out.size() > max ? out.subList(0, Math.max(0, max)) : out;
    }

    /** A string as JSON.stringify writes it, for a sig the page's own equals. ponytail: a lone surrogate is written as it is, JS escapes it. */
    static String quote(String s) {
        StringBuilder out = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': out.append("\\\""); break;
                case '\\': out.append("\\\\"); break;
                case '\b': out.append("\\b"); break;
                case '\f': out.append("\\f"); break;
                case '\n': out.append("\\n"); break;
                case '\r': out.append("\\r"); break;
                case '\t': out.append("\\t"); break;
                default:
                    if (c < 0x20) out.append(String.format(Locale.ROOT, "\\u%04x", (int) c));
                    else out.append(c);
            }
        }
        return out.append('"').toString();
    }

    /** settings.morning as the page reads it: null for none, a time of day, and anything else `07:00`. */
    static String morning(JSONObject h) {
        if (!h.has("morning")) return "07:00";
        Object v = h.opt("morning");
        if (v == JSONObject.NULL) return null;
        return v instanceof String && TIME.matcher((String) v).matches() ? (String) v : "07:00";
    }

    /** ring.morningTitle and morningBody, from Words.remind. */
    static String morningTitle(JSONObject w, int tasks, int laps) {
        JSONArray t = w.optJSONArray("tasks"), l = w.optJSONArray("laps");
        String title = tasks == 1 ? t.optString(0) : Shade.fill(t.optString(1), "t", String.valueOf(tasks));
        return title + (laps == 0 ? "" : laps == 1 ? l.optString(0) : Shade.fill(l.optString(1), "l", String.valueOf(laps)));
    }

    static String morningBody(JSONObject w, List<String> titles) {
        String template = w.optJSONArray("titles").optString(Math.min(titles.size(), 3) - 1);
        return Shade.fill(template, "a", titles.get(0), "b", titles.size() > 1 ? titles.get(1) : "", "n", String.valueOf(titles.size() - 2));
    }

    /**
     * What main.tsx's reminders effect and capacitor.ts remind() make of the task range, from the
     * service's table (`tasks`, as Keep.tasks and learn() hold it): each task's time, and with
     * `morning` set, each day's note; from the start of today on, at most `max`.
     */
    static List<Due> due(JSONObject table, String morning, JSONObject words, long now, int max) {
        List<Task> tasks = new ArrayList<>();
        Map<String, Integer> laps = new HashMap<>();
        for (Iterator<String> it = table.keys(); it.hasNext(); ) {
            String id = it.next();
            JSONObject row = table.optJSONObject(id);
            Task t = row == null ? null : task(id, row);
            if (t == null) continue;
            tasks.add(t);
            JSONObject l = row.optJSONObject("laps");
            laps.put(id, l == null ? 0 : l.length());
        }
        String today = today(now);
        Calendar cal = Calendar.getInstance();
        cal.setTimeInMillis(now);
        int off = TimeZone.getDefault().getOffset(now) / 60000;
        List<Want> wants = new ArrayList<>();
        for (Timed t : timed(tasks, today, AHEAD_DAYS, off)) wants.add(new Want(t.id, t.title, Shade.fill(words.optString("task"), "time", t.time), t.time, t.day, null));
        if (morning != null) {
            for (Morning m : mornings(tasks, today, AHEAD_DAYS, off, laps)) wants.add(new Want("morning-" + m.day, morningTitle(words, m.titles.size(), m.laps), morningBody(words, m.titles), morning, m.day, m.titles));
        }
        cal.set(Calendar.HOUR_OF_DAY, 0);
        cal.set(Calendar.MINUTE, 0);
        cal.set(Calendar.SECOND, 0);
        cal.set(Calendar.MILLISECOND, 0);
        return upcoming(wants, now, cal.getTimeInMillis() - 1, max);
    }

    /** This device's local day at `now`, `2026-12-05`. */
    static String today(long now) {
        Calendar cal = Calendar.getInstance();
        cal.setTimeInMillis(now);
        return civil(epochDay(cal.get(Calendar.YEAR), cal.get(Calendar.MONTH) + 1, cal.get(Calendar.DAY_OF_MONTH)));
    }

    /** Whether the day has turned since the service last planned (`planned` in what Shade holds): the window has a new day in it. */
    static boolean dayTurned(JSONObject h, long now) {
        return !today(now).equals(h.optString("planned"));
    }

    /**
     * capacitor.ts keeps a held one when its sig is the same, or when it has been shown and is still
     * wanted on its day under the same key (a slot moved to another key is that key's no more).
     */
    static boolean keeps(JSONObject held, String sig, long at, long now) {
        String was = held.optString("sig");
        return sig.equals(was) || (held.optLong("at", Long.MAX_VALUE) <= now && at <= now && key(was).equals(key(sig)));
    }

    // A sig's first element: the reminder's key.
    static String key(String sig) {
        try {
            return new JSONArray(sig).getString(0);
        } catch (org.json.JSONException e) {
            return "";
        }
    }

    /** The set as the page sends it to the Countdown plugin (capacitor.ts remind()): id, at, title, body, sig, and lines for a morning note. */
    static JSONArray set(List<Due> due) {
        JSONArray out = new JSONArray();
        try {
            for (Due d : due) {
                JSONObject e = new JSONObject().put("id", d.id).put("at", d.at).put("title", d.title).put("body", d.body).put("sig", d.sig);
                if (d.lines != null) e.put("lines", new JSONArray(d.lines));
                out.put(e);
            }
        } catch (org.json.JSONException ignored) {
            // put never throws for these values.
        }
        return out;
    }

    /**
     * capacitor.ts remind()'s rule, over what the native side holds (`held`, id to entry): a held
     * one stays when keeps() says so, and is left as it is; the rest leave, their ids into `gone`
     * for their alarm and the shade; each wanted one not held and still to come is held and returned,
     * to arm. Never one in the past: it would show at once for a moment already gone.
     */
    static List<JSONObject> reconcile(JSONObject held, JSONArray want, long now, List<Integer> gone) {
        Map<String, JSONObject> wanted = new HashMap<>();
        for (int i = 0; i < want.length(); i++) {
            JSONObject w = want.optJSONObject(i);
            if (w != null) wanted.put(String.valueOf(w.optInt("id")), w);
        }
        List<String> ids = new ArrayList<>();
        for (Iterator<String> it = held.keys(); it.hasNext(); ) ids.add(it.next());
        for (String id : ids) {
            JSONObject w = wanted.get(id);
            if (w != null && keeps(held.optJSONObject(id), w.optString("sig"), w.optLong("at"), now)) {
                wanted.remove(id);
                continue;
            }
            held.remove(id);
            gone.add(Integer.parseInt(id));
        }
        List<JSONObject> fresh = new ArrayList<>();
        for (int i = 0; i < want.length(); i++) {
            JSONObject w = want.optJSONObject(i);
            if (w == null || !wanted.containsKey(String.valueOf(w.optInt("id"))) || w.optLong("at") <= now) continue;
            try {
                held.put(String.valueOf(w.optInt("id")), w);
            } catch (org.json.JSONException ignored) {
                // put never throws for an object.
            }
            fresh.add(w);
        }
        return fresh;
    }

    /**
     * Whether a task's reminder offers Start (protocol section 12, "Start"): no lap counting or
     * paused. The timer idle or unknown, a lap whose bell has gone, or a break. `now` in server time.
     */
    static boolean starts(JSONObject state, long now) {
        if (state == null || !"work".equals(state.optString("phase", "idle"))) return true;
        return Shade.view(state, now).over;
    }

    /**
     * What a reminder's notification says when it shows: its title and body, the lines it opens out
     * to (a morning note's titles), `today` for a morning note (its tap opens Today), and `start`,
     * the task its Start button starts, when it has one: a task's, with no lap going. The morning
     * note has no button.
     */
    static JSONObject shows(JSONObject e, JSONObject state, long now, JSONObject words) {
        JSONObject out = new JSONObject();
        try {
            out.put("title", e.optString("title")).put("body", e.optString("body"));
            String key = key(e.optString("sig"));
            if (key.startsWith("morning-")) out.put("today", true);
            if (e.optJSONArray("lines") != null) {
                List<String> lines = new ArrayList<>();
                for (int i = 0; i < e.optJSONArray("lines").length(); i++) lines.add(e.optJSONArray("lines").optString(i));
                out.put("lines", String.join("\n", lines));
            }
            String label = words == null ? "" : words.optString("start");
            if (!key.isEmpty() && !key.startsWith("morning-") && !label.isEmpty() && starts(state, now)) out.put("start", key).put("label", label);
        } catch (org.json.JSONException ignored) {
            // put never throws for these values.
        }
        return out;
    }

    /** Each held reminder still to come: armed at every plan and every boot, whatever was armed before. */
    static List<JSONObject> toArm(JSONObject held, long now) {
        List<JSONObject> out = new ArrayList<>();
        for (Iterator<String> it = held == null ? null : held.keys(); it != null && it.hasNext(); ) {
            JSONObject e = held.optJSONObject(it.next());
            if (e != null && e.optLong("at") > now) out.add(e);
        }
        return out;
    }

    /**
     * Whether a boot or an update plans again from the rows held, with no page: when the plugin's
     * reminders were just taken back, or the day has turned since the last plan.
     */
    static boolean replans(boolean unplugged, JSONObject h, long now) {
        return h.optJSONObject("rows") != null && (unplugged || dayTurned(h, now));
    }

    /** After a reboot: one still to come is armed again; one whose moment passed today while the phone was off, never shown, shows now. */
    static boolean missed(JSONObject e, long now, long todayStart) {
        long at = e.optLong("at");
        return !e.optBoolean("shown") && at <= now && at >= todayStart;
    }

    /** The task-range ids the notification plugin holds from an earlier build: they are heirloom's own now. */
    static List<Integer> unplugged(List<String> stored) {
        List<Integer> out = new ArrayList<>();
        for (String key : stored) {
            try {
                int id = Integer.parseInt(key);
                if (id >= FIRST_TASK_ID && id <= LAST_TASK_ID) out.add(id);
            } catch (NumberFormatException ignored) {
                // Not one of ours.
            }
        }
        return out;
    }

    // The phone's part.

    /**
     * Plans the task range from the service's table as the page would, through the same door
     * (Shade.reminders). `words` is Words.remind. The habits the notification plugin holds share
     * the cap. False when nothing could be planned: no words yet, or notifications off.
     */
    static boolean plan(Context c, JSONObject table, String morning, JSONObject words) {
        if (words == null || words.optJSONArray("tasks") == null || !NotificationManagerCompat.from(c).areNotificationsEnabled()) return false;
        int habits = 0;
        // ponytail: every habit record the plugin holds counts against the cap, a shown one too; the page cuts exactly.
        for (String key : new NotificationStorage(c).getSavedNotificationIds()) {
            try {
                int id = Integer.parseInt(key);
                if (id >= FIRST_ID && id <= LAST_ID) habits++;
            } catch (NumberFormatException ignored) {
                // Not one of ours.
            }
        }
        Shade.reminders(c, set(due(table, morning, words, System.currentTimeMillis(), MAX_DUE - habits)));
        return true;
    }

    /**
     * Once, on the first run of the build that posts task reminders itself: those the notification
     * plugin still holds from before lose their alarm and their record, or they would show beside
     * heirloom's own, without Start. One already shown is left in the shade: heirloom's own, on the
     * same id, replaces it.
     */
    static boolean unplug(Context c) {
        NotificationStorage storage = new NotificationStorage(c);
        int mutable = Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0;
        List<Integer> ids = unplugged(storage.getSavedNotificationIds());
        for (int id : ids) {
            // LocalNotificationManager.cancelTimerForNotification, which is private: the same
            // PendingIntent, found by its request code and the publisher's class.
            PendingIntent pi = PendingIntent.getBroadcast(c, id, new Intent(c, TimedNotificationPublisher.class), PendingIntent.FLAG_NO_CREATE | mutable);
            if (pi != null) {
                ((AlarmManager) c.getSystemService(Context.ALARM_SERVICE)).cancel(pi);
                pi.cancel();
            }
            storage.deleteNotification(String.valueOf(id));
        }
        return !ids.isEmpty();
    }
}
