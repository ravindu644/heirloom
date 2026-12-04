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
    private static final JSONObject WORDS = json("{\"task\":\"Planned for {time}.\",\"tasks\":[\"1 task today\",\"{t} tasks today\"],"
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
            // The morning note opens out to every title, and its tap opens Today; a task's does neither.
            JSONObject note = Remind.notification(due.get(2));
            assertEquals("Read\nEssay \"draft\"/2\n", note.getString("largeBody"));
            assertEquals("today", note.getJSONObject("extra").getString("open"));
            assertEquals("2026-12-06T01:30:00.000Z", note.getJSONObject("schedule").getString("at"));
            assertFalse(Remind.notification(due.get(4)).has("largeBody"));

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
        assertTrue(Remind.keeps(new JSONObject().put("sig", was).put("at", now - 3600000), today, now));
        assertFalse("still to come: said again", Remind.keeps(new JSONObject().put("sig", was).put("at", now + 3600000), later, now));
        assertTrue(Remind.keeps(new JSONObject().put("sig", later.sig).put("at", now + 3600000), later, now));
        assertFalse("an older build's, with no time kept", Remind.keeps(new JSONObject().put("sig", was), today, now));
        // The slot now another key's (a task's, say): replaced, not kept under the wrong key.
        assertFalse(Remind.keeps(new JSONObject().put("sig", "[\"essay\",1796434200000,\"Essay\",\"Planned for 07:00.\"]").put("at", now - 3600000), today, now));
    }

    @Test
    public void aTemplateIsFilledOnceSoATitleKeepsItsBraces() throws Exception {
        assertEquals("Lap 2: Read {n} pages", Shade.fill("Lap {n}: {title}", "n", "2", "title", "Read {n} pages"));
        assertEquals("Read {b} and Gym", Remind.morningBody(WORDS, java.util.Arrays.asList("Read {b}", "Gym")));
        assertEquals("12 tasks today, 1 lap", Remind.morningTitle(WORDS, 12, 1));
    }
}
