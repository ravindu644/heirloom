package main

import (
	"encoding/json"
	"regexp"
	"strings"
	"testing"
	"time"

	"heirloom/server/sync"
	"heirloom/server/timer"
)

// POST /api/timer: a phone's notification button, applied by the server (protocol
// section 6, "A tap the server applies").

type tapReply struct {
	Error string          `json:"error"`
	State json.RawMessage `json:"state"`
	Stamp *string         `json:"stamp"`
}

func (w *world) tap(s session, device string, fields map[string]any) (int, tapReply) {
	w.t.Helper()
	body := map[string]any{"token": s.Token, "device": device}
	for k, v := range fields {
		body[k] = v
	}
	var r tapReply
	status, _ := w.post("/api/timer", body, &r)
	return status, r
}

// signedIn is an account on the phone, and the same account on the laptop, which writes
// what the timer held before each tap and reads what the tap wrote.
func (w *world) signedIn(name string) (onPhone, onLaptop session) {
	w.t.Helper()
	return w.signUp(name, phone), w.signIn(name, laptop)
}

// write pushes cells from the laptop as they are, stamps and all, and returns the head after them.
func (w *world) write(s session, cells ...json.RawMessage) int64 {
	w.t.Helper()
	r := w.sync(s.Token, laptop, 0, &pushBody{"w", cells})
	if r.Ack == nil {
		w.t.Fatalf("write: nack %+v", r.Nack)
	}
	return r.Head
}

// held is every cell the account holds, by dataset, row and field.
func (w *world) held(s session) (map[[3]string]sync.Cell, int64) {
	w.t.Helper()
	r := w.sync(s.Token, laptop, 0, nil)
	cells := map[[3]string]sync.Cell{}
	for _, c := range r.Cells {
		cells[[3]string{c.Dataset, c.Row, c.Field}] = c
	}
	return cells, r.Head
}

// js is a value as a cell holds it.
func js(v any) string { return strings.TrimSpace(asJSON(v)) }

func timerAt(stamp string, state map[string]any) json.RawMessage {
	return cell(stamp, "timer", "current", "state", asJSON(state))
}

func stampAt(at time.Time, counter int, device string) string {
	return sync.MakeStamp(at.UnixMilli(), counter, device)
}

// state reads a reply's state, failing on anything that is not one.
func state(t *testing.T, raw json.RawMessage) timer.State {
	t.Helper()
	s, ok := timer.Parse(raw)
	if !ok {
		t.Fatalf("not a timer state: %s", raw)
	}
	return s
}

func TestTapPauseResumeAndStop(t *testing.T) {
	w := start(t)
	ravi, lap := w.signedIn("ravi")
	began := serverTime.Add(-10 * time.Minute)
	head := w.write(lap, timerAt(stampAt(began, 0, laptop), running("work", "r1", nil, began.UnixMilli(), lapMs, 1)))
	// Both of the account's devices are live: the one that asked hears it too.
	own, _ := w.connect(ravi.Token, phone, head)
	other, _ := w.connect(lap.Token, laptop, head)
	own.quiet()
	other.quiet()

	status, r := w.tap(ravi, phone, map[string]any{"act": "pause", "run": "r1"})
	paused := state(t, r.State)
	if want := stampAt(serverTime, 0, phone); status != 200 || r.Stamp == nil || *r.Stamp != want || paused.PausedAt == nil || *paused.PausedAt != serverTime.UnixMilli() {
		t.Fatalf("pause = %d %+v, want the lap paused now, stamped %s", status, r, want)
	}
	for _, d := range []*device{own, other} {
		if m := d.want("cells"); len(m.Cells) != 1 || m.Cells[0].Stamp != *r.Stamp || m.Cells[0].Dataset != "timer" {
			t.Errorf("a device heard %s, want the paused timer", m.raw)
		}
	}

	// A tap that finds nothing to do writes nothing: a lap already paused.
	_, before := w.held(lap)
	if status, again := w.tap(ravi, phone, map[string]any{"act": "pause", "run": "r1"}); status != 200 || *again.Stamp != *r.Stamp {
		t.Errorf("a second pause = %d %+v, want the timer as it stands", status, again)
	}
	if _, after := w.held(lap); after != before {
		t.Errorf("a pause of a paused lap wrote %d cells", after-before)
	}

	w.pass(3 * time.Minute)
	_, r = w.tap(ravi, phone, map[string]any{"act": "resume", "run": "r1"})
	resumed := state(t, r.State)
	pause := [2]int64{serverTime.UnixMilli(), serverTime.Add(3 * time.Minute).UnixMilli()}
	if resumed.PausedAt != nil || resumed.PausedMs != 180000 || len(resumed.Pauses) != 1 || resumed.Pauses[0] != pause {
		t.Errorf("resumed = %+v, want 3 minutes paused, kept where it was", resumed)
	}

	w.pass(5 * time.Minute)
	status, r = w.tap(ravi, phone, map[string]any{"act": "stop", "run": "r1"})
	if s := state(t, r.State); status != 200 || s.Phase != "idle" || s.SetIndex != 2 {
		t.Fatalf("stop = %d %s, want idle at lap 3", status, r.State)
	}
	cells, _ := w.held(lap)
	row := func(field string) sync.Cell { return cells[[3]string{"session", "r1", field}] }
	if row("outcome").Stamp != *r.Stamp {
		t.Errorf("the stop's row is stamped %s, want the timer's %s", row("outcome").Stamp, *r.Stamp)
	}
	for field, want := range map[string]string{"outcome": `"stopped"`, "ended": js(w.now().UnixMilli()), "paused_ms": "180000",
		"pauses": js([][2]int64{pause}), "device": `"` + phone + `"`, "kind": `"work"`, "task": "null"} {
		if got := string(row(field).Value); got != want {
			t.Errorf("row %s = %s, want %s", field, got, want)
		}
	}

	// The button was drawn for r1, and the timer has moved on: nothing more is written.
	_, before = w.held(lap)
	status, r = w.tap(ravi, phone, map[string]any{"act": "pause", "run": "r1"})
	if status != 409 || r.Error != "run" || state(t, r.State).Phase != "idle" || r.Stamp == nil {
		t.Errorf("a stale tap = %d %+v, want 409 run with the timer as it stands", status, r)
	}
	if _, after := w.held(lap); after != before {
		t.Errorf("a stale tap wrote %d cells", after-before)
	}
}

func TestTapIsRefused(t *testing.T) {
	w := start(t)
	ravi, lap := w.signedIn("ravi")
	began := serverTime.Add(-10 * time.Minute)
	held := stampAt(began, 0, laptop)
	head := w.write(lap, timerAt(held, running("work", "r1", nil, began.UnixMilli(), lapMs, 1)))
	for name, c := range map[string]struct {
		token  string
		fields map[string]any
		status int
		code   string
	}{
		"another run":           {ravi.Token, map[string]any{"act": "stop", "run": "r2"}, 409, "run"},
		"an act it does not do": {ravi.Token, map[string]any{"act": "extend", "run": "r1"}, 400, "bad_request"},
		"no run":                {ravi.Token, map[string]any{"act": "stop"}, 400, "bad_request"},
		"a task no row can be":  {ravi.Token, map[string]any{"act": "next", "run": "r1", "task": "a b"}, 400, "bad_request"},
		"a start with no task":  {ravi.Token, map[string]any{"act": "start", "run": nil}, 400, "bad_request"},
		"a bad token":           {"nope", map[string]any{"act": "stop", "run": "r1"}, 401, "token"},
	} {
		status, r := w.tap(session{Token: c.token}, phone, c.fields)
		if status != c.status || r.Error != c.code {
			t.Errorf("%s: %d %+v, want %d %s", name, status, r, c.status, c.code)
		}
		if status == 409 && (r.Stamp == nil || *r.Stamp != held || state(t, r.State).Run == nil) {
			t.Errorf("%s: the 409 says %+v, want the timer as it stands", name, r)
		}
	}
	if _, after := w.held(lap); after != head {
		t.Errorf("refused taps wrote %d cells", after-head)
	}
}

// "Done for now" on a break that started by itself at the bell: its run is the lap's and "_".
func TestTapRestEndsABreakThatStartedByItself(t *testing.T) {
	w := start(t)
	ravi, lap := w.signedIn("ravi")
	bell := serverTime.Add(-2 * time.Minute)
	w.write(lap, timerAt(stampAt(bell, 1, laptop), running("short", "r1_", nil, bell.UnixMilli(), 5*60000, 1)))
	if status, _ := w.tap(ravi, phone, map[string]any{"act": "stop", "run": "r1"}); status != 409 {
		t.Errorf("stop on the lap's run = %d, want 409: only rest reaches the break that followed it", status)
	}
	status, r := w.tap(ravi, phone, map[string]any{"act": "rest", "run": "r1"})
	if s := state(t, r.State); status != 200 || s.Phase != "idle" || s.SetIndex != 2 {
		t.Fatalf("rest = %d %s, want idle with lap 3 next", status, r.State)
	}
	cells, _ := w.held(lap)
	if got := cells[[3]string{"session", "r1_", "kind"}]; string(got.Value) != `"short"` || got.Stamp != *r.Stamp {
		t.Errorf("the break's row = %+v, want a short break stopped at the tap", got)
	}
}

// "Start the next lap now" over a lap still running: that lap is stopped first, and its row
// written once. The new lap is as long as its task says.
func TestTapNextOverAnOpenLap(t *testing.T) {
	w := start(t)
	ravi, lap := w.signedIn("ravi")
	began := serverTime.Add(-10 * time.Minute)
	w.write(lap,
		cell(stamp(1, laptop), "task", "thesis", "work_ms", "3000000"),
		cell(stamp(1, laptop), "settings", "current", "work_ms", "1200000"),
		timerAt(stampAt(began, 0, laptop), running("work", "r1", "thesis", began.UnixMilli(), lapMs, 1)))
	status, r := w.tap(ravi, phone, map[string]any{"act": "next", "run": "r1", "task": "thesis"})
	s := state(t, r.State)
	if status != 200 || s.Phase != "work" || s.Run == nil || !regexp.MustCompile(`^[0-9a-f]{32}$`).MatchString(*s.Run) ||
		s.Task == nil || *s.Task != "thesis" || s.PlannedMs != 3000000 || s.SetIndex != 2 || *s.Started != serverTime.UnixMilli() {
		t.Fatalf("next = %d %s, want lap 3 of 50 minutes on thesis, a new run", status, r.State)
	}
	cells, head := w.held(lap)
	if got := cells[[3]string{"session", "r1", "outcome"}]; string(got.Value) != `"stopped"` || got.Stamp != *r.Stamp {
		t.Errorf("r1's row = %+v, want stopped at the tap", got)
	}
	if status, _ := w.tap(ravi, phone, map[string]any{"act": "next", "run": "r1"}); status != 409 {
		t.Errorf("the same tap again = %d, want 409", status)
	}
	if _, after := w.held(lap); after != head {
		t.Errorf("the same tap again wrote %d cells: the row is written once", after-head)
	}

	// The settings' length when the task has none, and the default when neither does.
	_, r = w.tap(ravi, phone, map[string]any{"act": "next", "run": *s.Run, "task": "other"})
	if s := state(t, r.State); s.PlannedMs != 1200000 {
		t.Errorf("a lap on a task with no length is %d ms, want the settings' 20 minutes", s.PlannedMs)
	}
}

// "Take five" after the bell: the rang row is the bell's, stamped when the timer cell was
// written, and the break as long as the lap's task says.
func TestTapBreakAfterTheBell(t *testing.T) {
	w := start(t)
	ravi, lap := w.signedIn("ravi")
	began := serverTime.Add(-30 * time.Minute)
	written := began.Add(-time.Second)
	w.write(lap,
		cell(stamp(1, laptop), "task", "thesis", "short_ms", "360000"),
		cell(stamp(1, laptop), "settings", "current", "short_ms", "420000"),
		timerAt(stampAt(written, 2, laptop), running("work", "r1", "thesis", began.UnixMilli(), lapMs, 1)))
	status, r := w.tap(ravi, phone, map[string]any{"act": "break", "run": "r1", "task": "ignored"})
	s := state(t, r.State)
	if status != 200 || s.Phase != "short" || s.Task != nil || s.PlannedMs != 360000 || s.SetIndex != 1 {
		t.Fatalf("break = %d %s, want a 6 minute short break after lap 2", status, r.State)
	}
	if want := stampAt(serverTime, 0, phone); *r.Stamp != want {
		t.Errorf("stamp %s, want %s", *r.Stamp, want)
	}
	cells, _ := w.held(lap)
	bellStamp := stampAt(written, 0, phone)
	for field, want := range map[string]string{"outcome": `"rang"`, "ended": js(began.Add(lapMs * time.Millisecond).UnixMilli())} {
		got := cells[[3]string{"session", "r1", field}]
		if got.Stamp != bellStamp || string(got.Value) != want {
			t.Errorf("row %s = %s at %s, want %s at the timer cell's time, %s", field, got.Value, got.Stamp, want, bellStamp)
		}
	}
}

// A rang row another device already wrote for this bell is not written again.
func TestTapBreakAfterABellAlreadyWritten(t *testing.T) {
	w := start(t)
	ravi, lap := w.signedIn("ravi")
	began := serverTime.Add(-30 * time.Minute)
	written := stampAt(began, 0, laptop)
	cells := []json.RawMessage{timerAt(written, running("work", "r1", nil, began.UnixMilli(), lapMs, 1))}
	for key, value := range sessionCells("r1", "work", "rang", began.UnixMilli(), laptop) {
		v, _ := json.Marshal(value)
		cells = append(cells, cell(written, key[0], key[1], key[2], string(v)))
	}
	head := w.write(lap, cells...)
	if status, _ := w.tap(ravi, phone, map[string]any{"act": "break", "run": "r1"}); status != 200 {
		t.Fatalf("break = %d", status)
	}
	if _, after := w.held(lap); after != head+1 {
		t.Errorf("the tap wrote %d cells, want the timer alone", after-head)
	}
}

// A timer cell from a device whose clock runs ahead is still beaten: the tap is stamped
// one above it, not at the server's earlier time.
func TestTapStampBeatsATimerCellAhead(t *testing.T) {
	w := start(t)
	ravi, lap := w.signedIn("ravi")
	began := serverTime.Add(-10 * time.Minute)
	ahead := stampAt(serverTime.Add(2*time.Minute), 3, laptop)
	w.write(lap, timerAt(ahead, running("work", "r1", nil, began.UnixMilli(), lapMs, 0)))
	_, r := w.tap(ravi, phone, map[string]any{"act": "pause", "run": "r1"})
	if want := stampAt(serverTime.Add(2*time.Minute), 4, phone); r.Stamp == nil || *r.Stamp != want || *r.Stamp <= ahead {
		t.Errorf("stamp %v, want %s", r.Stamp, want)
	}
	if s := state(t, r.State); *s.PausedAt != serverTime.UnixMilli() {
		t.Errorf("paused at %d, want the server's now", *s.PausedAt)
	}
	cells, _ := w.held(lap)
	if got := cells[[3]string{"timer", "current", "state"}]; got.Stamp != *r.Stamp {
		t.Errorf("the timer holds %s, want the tap's", got.Stamp)
	}
}

// The first lap of a new day is lap one, by the account's own day: a lap that rang
// yesterday leaves no half set behind.
func TestTapNextOnANewDayIsLapOne(t *testing.T) {
	w := start(t)
	ravi, lap := w.signedIn("ravi")
	began := serverTime.Add(-20 * time.Hour)
	w.write(lap, timerAt(stampAt(began, 0, laptop), running("work", "r1", nil, began.UnixMilli(), lapMs, 2)))
	_, r := w.tap(ravi, phone, map[string]any{"act": "next", "run": "r1"})
	if s := state(t, r.State); s.SetIndex != 0 || s.PlannedMs != lapMs {
		t.Errorf("next = %s, want lap one of 25 minutes", r.State)
	}
	// And the same bell earlier the same day is lap four.
	w2 := start(t)
	sachi, sachiLap := w2.signedIn("sachi")
	began = serverTime.Add(-3 * time.Hour)
	w2.write(sachiLap, timerAt(stampAt(began, 0, laptop), running("work", "r1", nil, began.UnixMilli(), lapMs, 2)))
	if _, r := w2.tap(sachi, phone, map[string]any{"act": "next", "run": "r1"}); state(t, r.State).SetIndex != 3 {
		t.Errorf("next the same day = %s, want lap four", r.State)
	}
}

// keys is the top-level keys of a tap's reply, as the phone's JSON reader sees them.
func (w *world) keys(s session, fields map[string]any) (int, map[string]json.RawMessage) {
	w.t.Helper()
	body := map[string]any{"token": s.Token, "device": phone}
	for k, v := range fields {
		body[k] = v
	}
	var got map[string]json.RawMessage
	status, _ := w.post("/api/timer", body, &got)
	return status, got
}

// A reply never says "stamp": null: Android's org.json reads that as the string "null",
// which sorts after every real stamp. And a timer cell this build cannot read is not
// answered as idle beside its real stamp: the phone is given nothing to draw from it.
func TestTapReplyLeavesOutWhatItDoesNotHave(t *testing.T) {
	w := start(t)
	ravi, lap := w.signedIn("ravi")
	status, got := w.keys(ravi, map[string]any{"act": "pause", "run": "r1"})
	if _, has := got["stamp"]; status != 409 || has || string(got["state"]) != js(timer.Idle) {
		t.Errorf("no timer cell: %d %s, want 409 with an idle state and no stamp", status, got)
	}
	newer := `{"phase":"nap","run":"r1","task":null,"started":1795581000000,"paused_at":null,"paused_ms":0,"planned_ms":1500000,"set_index":0}`
	w.write(lap, cell(stamp(1, laptop), "timer", "current", "state", newer))
	status, got = w.keys(ravi, map[string]any{"act": "pause", "run": "r1"})
	_, hasState := got["state"]
	_, hasStamp := got["stamp"]
	if status != 409 || hasState || hasStamp || string(got["error"]) != `"run"` {
		t.Errorf("a timer this build cannot read: %d %s, want 409 run and nothing else", status, got)
	}
}

// A task on any act but next is not looked at, so an odd one refuses nothing.
func TestTapTaskOnlyCountsForNext(t *testing.T) {
	w := start(t)
	ravi, lap := w.signedIn("ravi")
	began := serverTime.Add(-10 * time.Minute)
	w.write(lap, timerAt(stampAt(began, 0, laptop), running("work", "r1", nil, began.UnixMilli(), lapMs, 0)))
	if status, r := w.tap(ravi, phone, map[string]any{"act": "pause", "run": "r1", "task": "a b"}); status != 200 || state(t, r.State).Task != nil {
		t.Errorf("a pause with an odd task = %d %+v, want it paused", status, r)
	}
}

// The button's task was Focus's choice when the app last ran. Done or deleted since, the
// lap is for no task, and as long as the settings say; a task still open is used.
func TestTapNextSkipsATaskThatIsDoneOrDeleted(t *testing.T) {
	for name, c := range map[string]struct {
		field, value string
		task         any
		plannedMs    int64
	}{
		"done":           {"done", "1795580000000", nil, 1200000},
		"deleted":        {"deleted", "1795580000000", nil, 1200000},
		"open again":     {"done", "null", "thesis", 3000000},
		"never finished": {"title", `"Thesis"`, "thesis", 3000000},
	} {
		w := start(t)
		ravi, lap := w.signedIn("ravi")
		began := serverTime.Add(-30 * time.Minute)
		w.write(lap,
			cell(stamp(1, laptop), "task", "thesis", "work_ms", "3000000"),
			cell(stamp(1, laptop), "task", "thesis", c.field, c.value),
			cell(stamp(1, laptop), "settings", "current", "work_ms", "1200000"),
			timerAt(stampAt(began, 0, laptop), running("work", "r1", "thesis", began.UnixMilli(), lapMs, 0)))
		status, r := w.tap(ravi, phone, map[string]any{"act": "next", "run": "r1", "task": "thesis"})
		s := state(t, r.State)
		task := any(nil)
		if s.Task != nil {
			task = *s.Task
		}
		if status != 200 || task != c.task || s.PlannedMs != c.plannedMs {
			t.Errorf("%s: %d, a lap on %v of %d ms; want on %v of %d ms", name, status, task, s.PlannedMs, c.task, c.plannedMs)
		}
	}
}

// A task reminder's Start: drawn for a task, not a run, so it takes no run. It starts a lap
// on the task when no lap is counting or paused, and closes what it ends as next does.
func TestTapStartFromAReminder(t *testing.T) {
	began := serverTime.Add(-30 * time.Minute)
	paused := running("work", "r1", nil, began.UnixMilli(), lapMs, 1)
	paused["paused_at"] = serverTime.Add(-20 * time.Minute).UnixMilli()
	for name, c := range map[string]struct {
		timer   map[string]any // nil: no timer cell at all
		status  int
		outcome string // r1's row after the tap, "" for none
	}{
		"no timer yet":      {nil, 200, ""},
		"idle":              {idle, 200, ""},
		"a lap that rang":   {running("work", "r1", nil, began.UnixMilli(), lapMs, 1), 200, `"rang"`},
		"a break counting":  {running("short", "r1", nil, serverTime.Add(-time.Minute).UnixMilli(), 5*60000, 1), 200, `"stopped"`},
		"a break that rang": {running("short", "r1", nil, began.UnixMilli(), 5*60000, 1), 200, `"rang"`},
		"a lap counting":    {running("work", "r1", nil, serverTime.Add(-time.Minute).UnixMilli(), lapMs, 1), 409, ""},
		"a lap paused":      {paused, 409, ""},
	} {
		w := start(t)
		ravi, lap := w.signedIn("ravi")
		cells := []json.RawMessage{cell(stamp(1, laptop), "task", "thesis", "work_ms", "3000000")}
		if c.timer != nil {
			cells = append(cells, timerAt(stampAt(began, 0, laptop), c.timer))
		}
		head := w.write(lap, cells...)
		status, r := w.tap(ravi, phone, map[string]any{"act": "start", "run": nil, "task": "thesis"})
		if status != c.status {
			t.Errorf("%s: start = %d %+v, want %d", name, status, r, c.status)
			continue
		}
		held, after := w.held(lap)
		if status == 409 {
			if r.Error != "run" || state(t, r.State).Run == nil || after != head {
				t.Errorf("%s: the 409 says %+v and %d cells were written; want the timer as it stands, nothing written", name, r, after-head)
			}
			continue
		}
		s := state(t, r.State)
		if s.Phase != "work" || s.Task == nil || *s.Task != "thesis" || s.PlannedMs != 3000000 || s.Run == nil || *s.Run == "r1" {
			t.Errorf("%s: start = %s, want a new 50 minute lap on thesis", name, r.State)
		}
		if got := held[[3]string{"session", "r1", "outcome"}]; string(got.Value) != c.outcome {
			t.Errorf("%s: r1's outcome = %s, want %s", name, got.Value, c.outcome)
		}
	}
}

// The reminder's task may be a repeating series' row for today that no device has written
// yet: the lap is on that id, as long as the settings say. A task done since starts a lap on
// none, as next does.
func TestTapStartOnATaskNotHeldOrDone(t *testing.T) {
	for name, c := range map[string]struct {
		task string
		want any
	}{
		"a row not written yet": {"thesis-20261205", "thesis-20261205"},
		"a task done":           {"thesis", nil},
	} {
		w := start(t)
		ravi, lap := w.signedIn("ravi")
		w.write(lap,
			cell(stamp(1, laptop), "task", "thesis", "work_ms", "3000000"),
			cell(stamp(1, laptop), "task", "thesis", "done", "1795580000000"),
			cell(stamp(1, laptop), "settings", "current", "work_ms", "1200000"))
		status, r := w.tap(ravi, phone, map[string]any{"act": "start", "task": c.task})
		s := state(t, r.State)
		task := any(nil)
		if s.Task != nil {
			task = *s.Task
		}
		if status != 200 || s.Phase != "work" || task != c.want || s.PlannedMs != 1200000 {
			t.Errorf("%s: %d, a %s on %v of %d ms; want a lap on %v of the settings' 20 minutes", name, status, s.Phase, task, s.PlannedMs, c.want)
		}
	}
}
