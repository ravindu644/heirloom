package io.github.ravindu644.heirloom;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

/** The service's reminders against the rules the TS core runs: today.json's `roll` and `remind`, and the page's ids and sigs. */
public class RemindTest {

    private static JSONObject today() throws Exception {
        return new JSONObject(new String(Files.readAllBytes(Paths.get("../../contracts/fixtures/today.json")), StandardCharsets.UTF_8));
    }

    private static List<Remind.Task> tasks(JSONArray rows) throws Exception {
        List<Remind.Task> out = new ArrayList<>();
        for (int i = 0; i < rows.length(); i++) out.add(Remind.task(rows.getJSONObject(i).getString("id"), rows.getJSONObject(i)));
        return out;
    }

    private static JSONArray ids(List<Remind.Task> tasks) {
        JSONArray out = new JSONArray();
        for (Remind.Task t : tasks) out.put(t.id);
        return out;
    }

    private static JSONObject json(String s) {
        try {
            return new JSONObject(s);
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    // android.jar's JSON, which the tests compile against, has no similar(): key order aside, the same values.
    private static void same(String where, Object expect, Object got) throws Exception {
        if (expect instanceof JSONObject) {
            JSONObject e = (JSONObject) expect, g = (JSONObject) got;
            assertEquals(where, e.length(), g.length());
            for (java.util.Iterator<String> it = e.keys(); it.hasNext(); ) {
                String k = it.next();
                same(where + "." + k, e.get(k), g.opt(k));
            }
        } else if (expect instanceof JSONArray) {
            JSONArray e = (JSONArray) expect, g = (JSONArray) got;
            assertEquals(where, e.length(), g.length());
            for (int i = 0; i < e.length(); i++) same(where + "[" + i + "]", e.get(i), g.get(i));
        } else assertEquals(where, String.valueOf(expect), String.valueOf(got));
    }

    @Test
    public void everyRollCaseWritesAndListsAsTheCoreDoes() throws Exception {
        JSONArray cases = today().getJSONArray("roll");
        for (int i = 0; i < cases.length(); i++) {
            JSONObject c = cases.getJSONObject(i);
            String name = c.getString("name");
            List<Remind.Task> tasks = tasks(c.getJSONArray("tasks"));
            List<Remind.Copy> writes = Remind.roll(tasks, c.getString("today"), c.getInt("utc_offset_min"));
            JSONArray got = new JSONArray();
            for (Remind.Copy w : writes) {
                JSONObject o = new JSONObject().put("id", w.id).put("due", w.due == null ? JSONObject.NULL : w.due).put("copies", w.copies);
                if (w.parent != null) o.put("parent", w.parent);
                got.put(o);
            }
            JSONObject expect = c.getJSONObject("expect");
            same(name + ": " + got, expect.getJSONArray("writes"), got);
            // The writes applied as a device applies them (a copy, open, of the row it names), then the lists.
            Map<String, Remind.Task> by = new HashMap<>();
            for (Remind.Task t : tasks) by.put(t.id, t);
            List<Remind.Task> after = new ArrayList<>();
            for (Remind.Task t : tasks) if (writes.stream().noneMatch(w -> w.id.equals(t.id))) after.add(t);
            for (Remind.Copy w : writes) after.add(by.get(w.copies).copy(w.id, w.due, w.parent));
            String running = c.isNull("running") ? null : c.getString("running");
            List<List<Remind.Task>> lists = Remind.plan(after, c.getString("today"), c.getInt("utc_offset_min"), running);
            same(name + ": today " + ids(lists.get(0)), expect.getJSONArray("today"), ids(lists.get(0)));
            if (expect.has("upcoming")) same(name + ": upcoming " + ids(lists.get(1)), expect.getJSONArray("upcoming"), ids(lists.get(1)));
        }
        assertEquals(23, cases.length());
    }

    @Test
    public void everyRemindCaseGivesTheCoresTimesAndMornings() throws Exception {
        JSONArray cases = today().getJSONArray("remind");
        for (int i = 0; i < cases.length(); i++) {
            JSONObject c = cases.getJSONObject(i);
            String name = c.getString("name");
            List<Remind.Task> tasks = tasks(c.getJSONArray("tasks"));
            int off = c.getInt("utc_offset_min");
            JSONArray timed = new JSONArray();
            for (Remind.Timed t : Remind.timed(tasks, c.getString("today"), c.getInt("days"), off)) {
                timed.put(new JSONObject().put("id", t.id).put("day", t.day).put("time", t.time).put("title", t.title));
            }
            Map<String, Integer> laps = new HashMap<>();
            JSONObject l = c.getJSONObject("laps");
            for (java.util.Iterator<String> it = l.keys(); it.hasNext(); ) {
                String id = it.next();
                laps.put(id, l.getInt(id));
            }
            JSONArray mornings = new JSONArray();
            for (Remind.Morning m : Remind.mornings(tasks, c.getString("today"), c.getInt("days"), off, laps)) {
                mornings.put(new JSONObject().put("day", m.day).put("titles", new JSONArray(m.titles)).put("laps", m.laps));
            }
            JSONObject expect = c.getJSONObject("expect");
            same(name + ": timed " + timed, expect.getJSONArray("timed"), timed);
            same(name + ": mornings " + mornings, expect.getJSONArray("mornings"), mornings);
        }
        assertEquals(6, cases.length());
    }

    // main.tsx's Words.remind, as plan.ts morningWords makes them from strings.ts.
    private static final JSONObject WORDS = json("{\"task\":\"Planned for {time}.\",\"start\":\"Start\",\"tasks\":[\"1 task today\",\"{t} tasks today\"],"
        + "\"laps\":[\", 1 lap\",\", {l} laps\"],\"titles\":[\"{a}\",\"{a} and {b}\",\"{a}, {b} and {n} more\"]}");

    private static JSONObject cell(String row, String field, Object value) throws Exception {
        return new JSONObject().put("dataset", "task").put("row", row).put("field", field).put("value", value);
    }

    @Test
    public void aTaskHeardWhileThePageIsAwayIsPlannedAsThePageWouldPlanIt() throws Exception {
        TimeZone was = TimeZone.getDefault();
        TimeZone.setDefault(TimeZone.getTimeZone("Asia/Colombo"));
        try {
            // The page handed over a daily task with a lap on it; then, with the app closed, the
            // laptop added an essay for tomorrow at 15:30. Saturday 5 December 2026, 10:00.
            long now = 1796445000000L;
            JSONObject table = new JSONObject("{\"task-read\":{\"title\":\"Read\",\"due\":\"2026-12-05\",\"time\":\"09:00\",\"estimate\":4,\"repeat\":{\"every\":\"day\"},"
                + "\"done\":null,\"deleted\":null,\"parent\":null,\"order\":\"V\",\"laps\":{\"s1\":\"rang\"}}}");
            JSONArray heard = new JSONArray();
            String[][] cells = { { "title", "Essay \"draft\"/2\n" }, { "due", "2026-12-06" }, { "time", "15:30" }, { "order", "W" } };
            for (String[] f : cells) heard.put(cell("essay", f[0], f[1]));
            heard.put(cell("essay", "estimate", 2));
            Shade.learn(table, new JSONObject(), heard);

            List<Remind.Due> due = Remind.due(table, "07:00", WORDS, now, Remind.MAX_DUE);
            // What the page plans from the same rows (reminders.ts upcoming over main.tsx's set,
            // worked out in node with TZ=Asia/Colombo): the same ids, at the same moments, with the same sigs.
            String[][] page = {
                { "257572", "1796434200000", "[\"morning-2026-12-05\",1796434200000,\"1 task today, 3 laps\",\"Read\",\"Read\"]" },
                { "237799", "1796441400000", "[\"task-read\",1796441400000,\"Read\",\"Planned for 09:00.\"]" },
                { "258781", "1796520600000", "[\"morning-2026-12-06\",1796520600000,\"2 tasks today, 6 laps\",\"Read and Essay \\\"draft\\\"/2\\n\",\"Read\",\"Essay \\\"draft\\\"/2\\n\"]" },
                { "224937", "1796527800000", "[\"task-read-20261206\",1796527800000,\"Read\",\"Planned for 09:00.\"]" },
                { "210092", "1796551200000", "[\"essay\",1796551200000,\"Essay \\\"draft\\\"/2\\n\",\"Planned for 15:30.\"]" },
            };
            assertEquals(29, due.size());
            for (int i = 0; i < page.length; i++) {
                assertEquals(Integer.parseInt(page[i][0]), due.get(i).id);
                assertEquals(Long.parseLong(page[i][1]), due.get(i).at);
                assertEquals(page[i][2], due.get(i).sig);
            }
            // The morning note opens out to every title, and its tap opens Today; it has no Start.
            // A task's has Start, on its own row's id, with the timer idle.
            JSONArray set = Remind.set(due);
            JSONObject note = Remind.shows(set.getJSONObject(2), null, now, WORDS);
            assertEquals("Read\nEssay \"draft\"/2\n", note.getString("lines"));
            assertTrue(note.optBoolean("today"));
            assertFalse(note.has("start"));
            JSONObject essay = Remind.shows(set.getJSONObject(4), null, now, WORDS);
            assertEquals("essay", essay.getString("start"));
            assertEquals("Start", essay.getString("label"));
            assertFalse(essay.has("lines") || essay.has("today"));
            assertEquals("task-read-20261206", Remind.shows(set.getJSONObject(3), null, now, WORDS).getString("start"));

            // Off: no morning notes, the tasks' own times stay.
            for (Remind.Due d : Remind.due(table, null, WORDS, now, Remind.MAX_DUE)) assertFalse(d.sig.contains("morning-"));
            // Done elsewhere: its reminder leaves the set.
            Shade.learn(table, new JSONObject(), new JSONArray().put(cell("essay", "done", now)));
            for (Remind.Due d : Remind.due(table, "07:00", WORDS, now, Remind.MAX_DUE)) assertFalse(d.sig.startsWith("[\"essay\""));
        } finally {
            TimeZone.setDefault(was);
        }
    }

    @Test
    public void aDoneTaskHandedAsAStubStaysDoneWhenItsTitleIsHeardLater() throws Exception {
        TimeZone was = TimeZone.getDefault();
        TimeZone.setDefault(TimeZone.getTimeZone("Asia/Colombo"));
        try {
            long now = 1796445000000L;
            // keptRows left it out: it came as its `done` alone. Then the laptop renamed it, gave it a time.
            JSONObject table = json("{\"old\":{\"done\":1796400000000}}");
            JSONArray heard = new JSONArray().put(cell("old", "title", "Read the old notes")).put(cell("old", "due", "2026-12-06")).put(cell("old", "time", "09:00"));
            Shade.learn(table, new JSONObject(), heard);
            assertTrue(Remind.due(table, "07:00", WORDS, now, Remind.MAX_DUE).isEmpty());
            // One never handed nor heard before is a task as its cells make it, as before.
            Shade.learn(table, new JSONObject(), new JSONArray().put(cell("new", "title", "Essay")).put(cell("new", "due", "2026-12-06")));
            List<Remind.Due> due = Remind.due(table, "07:00", WORDS, now, Remind.MAX_DUE);
            assertEquals("a morning note on each day from the 6th to the 18th", 13, due.size());
            for (Remind.Due d : due) assertEquals("Essay", d.body);
        } finally {
            TimeZone.setDefault(was);
        }
    }

    @Test
    public void theWindowMovesOnWhenTheDayTurnsThoughNothingChanged() throws Exception {
        TimeZone was = TimeZone.getDefault();
        TimeZone.setDefault(TimeZone.getTimeZone("Asia/Colombo"));
        try {
            long now = 1796445000000L; // Saturday 5 December 2026, 10:00 in Colombo
            JSONObject h = new JSONObject();
            assertTrue("never planned: plans", Remind.dayTurned(h, now));
            h.put("planned", Remind.today(now));
            assertEquals("2026-12-05", h.getString("planned"));
            assertFalse("a ping later the same day: nothing", Remind.dayTurned(h, now + 13 * 3600000L + 59 * 60000L));
            assertTrue("past local midnight: plans again", Remind.dayTurned(h, now + 14 * 3600000L));
            // A daily task planned 14 days ahead from Saturday reaches the 18th; planned again on
            // Sunday, the 19th comes into the window.
            JSONObject table = json("{\"task-read\":{\"title\":\"Read\",\"due\":\"2026-12-05\",\"time\":\"09:00\",\"repeat\":{\"every\":\"day\"},\"laps\":{}}}");
            List<Remind.Due> sat = Remind.due(table, null, WORDS, now, Remind.MAX_DUE);
            List<Remind.Due> sun = Remind.due(table, null, WORDS, now + 86400000L, Remind.MAX_DUE);
            assertTrue(sat.get(sat.size() - 1).sig.startsWith("[\"task-read-20261218\""));
            assertTrue(sun.get(sun.size() - 1).sig.startsWith("[\"task-read-20261219\""));
        } finally {
            TimeZone.setDefault(was);
        }
    }

    @Test
    public void oneAlreadyShownIsKeptWhateverItSaysNowUnderItsOwnKey() throws Exception {
        long now = 1796445000000L;
        String was = "[\"morning-2026-12-05\",1796434200000,\"1 task today, 3 laps\",\"Read\",\"Read\"]";
        Remind.Due today = new Remind.Due(257572, now - 3600000, "1 task today, 2 laps", "Read", "[\"morning-2026-12-05\",1796434200000,\"1 task today, 2 laps\",\"Read\",\"Read\"]", null);
        Remind.Due later = new Remind.Due(258781, now + 3600000, "1 task today, 2 laps", "Read", "[\"morning-2026-12-06\",1796520600000,\"1 task today, 2 laps\",\"Read\",\"Read\"]", null);
        assertTrue(Remind.keeps(new JSONObject().put("sig", was).put("at", now - 3600000), today.sig, today.at, now));
        assertFalse("still to come: said again", Remind.keeps(new JSONObject().put("sig", was).put("at", now + 3600000), later.sig, later.at, now));
        assertTrue(Remind.keeps(new JSONObject().put("sig", later.sig).put("at", now + 3600000), later.sig, later.at, now));
        assertFalse("an older build's, with no time kept", Remind.keeps(new JSONObject().put("sig", was), today.sig, today.at, now));
        // The slot now another key's (a task's, say): replaced, not kept under the wrong key.
        assertFalse(Remind.keeps(new JSONObject().put("sig", "[\"essay\",1796434200000,\"Essay\",\"Planned for 07:00.\"]").put("at", now - 3600000), today.sig, today.at, now));
    }

    private static JSONObject state(String phase, long started, Long pausedAt) throws Exception {
        return new JSONObject().put("phase", phase).put("run", "r").put("task", JSONObject.NULL).put("started", started)
            .put("paused_at", pausedAt == null ? JSONObject.NULL : pausedAt).put("paused_ms", 0).put("planned_ms", 25 * 60000L).put("set_index", 0);
    }

    @Test
    public void startShowsOnlyWithNoLapCountingOrPaused() throws Exception {
        long t0 = 1796445000000L, min = 60000L;
        assertTrue("no timer known", Remind.starts(null, t0));
        assertTrue("idle", Remind.starts(new JSONObject().put("phase", "idle"), t0));
        assertFalse("a lap counting", Remind.starts(state("work", t0, null), t0 + min));
        assertFalse("a lap paused", Remind.starts(state("work", t0, t0 + min), t0 + 40 * min));
        assertTrue("a lap whose bell has gone", Remind.starts(state("work", t0, null), t0 + 25 * min));
        assertTrue("a break", Remind.starts(state("short", t0, null), t0 + min));
        JSONObject e = new JSONObject().put("id", 210092).put("at", t0).put("title", "Essay").put("body", "Planned for 15:30.").put("sig", "[\"essay\",1,\"Essay\",\"\"]");
        assertFalse("shown without it while a lap counts", Remind.shows(e, state("work", t0, null), t0 + min, WORDS).has("start"));
        assertEquals("essay", Remind.shows(e, state("work", t0, null), t0 + 30 * min, WORDS).getString("start"));
    }

    @Test
    public void theAlarmRoundTripArmsWhatIsNewKeepsWhatWasShownAndLetsGoTheRest() throws Exception {
        long now = 1796445000000L, min = 60000L;
        JSONObject held = new JSONObject();
        List<Integer> gone = new ArrayList<>();
        JSONArray want = new JSONArray()
            .put(new JSONObject().put("id", 200001).put("at", now + min).put("title", "Read").put("body", "b").put("sig", "[\"read\",1]"))
            .put(new JSONObject().put("id", 200002).put("at", now + 2 * min).put("title", "Gym").put("body", "b").put("sig", "[\"gym\",2]"))
            .put(new JSONObject().put("id", 200003).put("at", now - min).put("title", "Past").put("body", "b").put("sig", "[\"past\",3]"));
        // Arm: the two still to come, never one already past.
        List<JSONObject> fresh = Remind.reconcile(held, want, now, gone);
        assertEquals(2, fresh.size());
        assertEquals(2, held.length());
        assertTrue(gone.isEmpty());
        // Receive: the alarm finds its entry and it shows, Start and all; then it is marked shown.
        JSONObject e = held.getJSONObject("200001");
        assertEquals("read", Remind.shows(e, null, now + min, WORDS).getString("start"));
        e.put("shown", true);
        // The same set again: nothing armed, nothing let go.
        assertTrue(Remind.reconcile(held, want, now, gone).isEmpty());
        assertTrue(gone.isEmpty());
        // Later: Read was shown and its words changed (kept as it is); Gym, still to come, changed
        // (let go and armed again); a third went (let go).
        JSONArray next = new JSONArray()
            .put(new JSONObject().put("id", 200001).put("at", now + min).put("title", "Read more").put("body", "b").put("sig", "[\"read\",9]"))
            .put(new JSONObject().put("id", 200002).put("at", now + 20 * min).put("title", "Gym").put("body", "b").put("sig", "[\"gym\",8]"));
        fresh = Remind.reconcile(held, next, now + 5 * min, gone);
        assertEquals(1, fresh.size());
        assertEquals("[\"gym\",8]", fresh.get(0).getString("sig"));
        assertEquals(java.util.Arrays.asList(200002), gone);
        assertEquals("Read", held.getJSONObject("200001").getString("title"));
        // Nothing wanted: all of it goes.
        gone.clear();
        Remind.reconcile(held, new JSONArray(), now + 5 * min, gone);
        assertEquals(0, held.length());
        assertEquals(2, gone.size());
    }

    @Test
    public void afterABootOneToComeIsArmedAndOneMissedTodayShowsOnce() throws Exception {
        long now = 1796445000000L, today = now - 10 * 3600000L;
        JSONObject missed = new JSONObject().put("at", now - 3600000L);
        assertTrue(Remind.missed(missed, now, today));
        assertFalse("already shown", Remind.missed(new JSONObject().put("at", now - 3600000L).put("shown", true), now, today));
        assertFalse("yesterday's", Remind.missed(new JSONObject().put("at", today - 3600000L), now, today));
        assertFalse("still to come: armed instead", Remind.missed(new JSONObject().put("at", now + 3600000L), now, today));
    }

    @Test
    public void theRemindChannelIsNamedAsThePageNamesItOrForTheAppUntilThen() throws Exception {
        assertEquals("Reminders", Shade.channelName(new JSONObject().put("channels", new JSONObject().put("remind", "Reminders")), "remind", "heirloom"));
        assertEquals("heirloom", Shade.channelName(null, "remind", "heirloom"));
        assertEquals("heirloom", Shade.channelName(new JSONObject().put("channels", new JSONObject().put("bell", "Bell")), "remind", "heirloom"));
    }

    @Test
    public void everyHeldReminderStillToComeIsArmedAtEachPlanSoAForceStopHeals() throws Exception {
        long now = 1796445000000L;
        JSONObject held = new JSONObject()
            .put("200001", new JSONObject().put("id", 200001).put("at", now + 60000))
            .put("200002", new JSONObject().put("id", 200002).put("at", now - 60000).put("shown", true))
            .put("200003", new JSONObject().put("id", 200003).put("at", now + 120000));
        // The same set again arms nothing new (reconcile), and still every one to come is armed.
        List<Integer> gone = new ArrayList<>();
        JSONArray same = new JSONArray().put(held.getJSONObject("200001").put("sig", "[\"a\"]")).put(held.getJSONObject("200003").put("sig", "[\"b\"]"));
        held.getJSONObject("200002").put("sig", "[\"c\"]");
        assertTrue(Remind.reconcile(held, same, now, gone).isEmpty());
        List<Integer> armed = new ArrayList<>();
        for (JSONObject e : Remind.toArm(held, now)) armed.add(e.getInt("id"));
        java.util.Collections.sort(armed);
        assertEquals(java.util.Arrays.asList(200001, 200003), armed);
        assertTrue(Remind.toArm(null, now).isEmpty());
    }

    @Test
    public void anUpdateThatTookThePluginsRemindersBackPlansAgainAtOnceFromTheRowsHeld() throws Exception {
        TimeZone was = TimeZone.getDefault();
        TimeZone.setDefault(TimeZone.getTimeZone("Asia/Colombo"));
        try {
            long now = 1796445000000L;
            JSONObject h = new JSONObject().put("rows", new JSONObject()).put("planned", Remind.today(now));
            assertTrue("the plugin's were taken back: planned again, though today was planned", Remind.replans(true, h, now));
            assertFalse("nothing taken back, today planned: nothing", Remind.replans(false, h, now));
            assertTrue("a boot the next day", Remind.replans(false, h, now + 86400000L));
            assertFalse("no rows held yet: the page plans when it runs", Remind.replans(true, new JSONObject(), now));
        } finally {
            TimeZone.setDefault(was);
        }
    }

    @Test
    public void aReminderStartLeavesARingingBellAloneOtherTapsHushIt() {
        assertFalse(Receiver.hushes("start"));
        for (String act : new String[] { "pause", "resume", "stop", "break", "next", "rest" }) assertTrue(act, Receiver.hushes(act));
    }

    @Test
    public void theFirstRunTakesBackOnlyTheTaskRangeThePluginHeld() {
        assertEquals(java.util.Arrays.asList(200000, 265535), Remind.unplugged(java.util.Arrays.asList("100016", "200000", "265535", "265536", "1", "x")));
    }

    @Test
    public void startGoesToTheServerWithItsTaskAndNoRun() throws Exception {
        JSONObject link = new JSONObject().put("server", "https://h").put("token", "t").put("device", "d");
        JSONObject tap = Shade.tap(link, "start", null, "essay");
        assertEquals("start", tap.getString("act"));
        assertTrue(tap.isNull("run"));
        assertEquals("essay", tap.getString("task"));
        assertEquals(null, Shade.tap(link, "pause", null, null));
    }

    @Test
    public void aTemplateIsFilledOnceSoATitleKeepsItsBraces() throws Exception {
        assertEquals("Lap 2: Read {n} pages", Shade.fill("Lap {n}: {title}", "n", "2", "title", "Read {n} pages"));
        assertEquals("Read {b} and Gym", Remind.morningBody(WORDS, java.util.Arrays.asList("Read {b}", "Gym")));
        assertEquals("12 tasks today, 1 lap", Remind.morningTitle(WORDS, 12, 1));
    }
}
