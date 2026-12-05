package timer

import (
	"encoding/json"
	"errors"
	"fmt"

	"heirloom/server/sync"
)

// ErrRun is a tap for a run the timer no longer holds: the button was drawn for another.
var ErrRun = errors.New("the timer is on another run")

// Acts is every act a tap may ask for.
var Acts = map[string]bool{"pause": true, "resume": true, "stop": true, "break": true, "next": true, "rest": true, "start": true}

// Reader reads one field of the account, with its stamp; nil and "" when nobody wrote it.
type Reader func(dataset, row, field string) (json.RawMessage, string, error)

// Tapped is what a tap did: the timer as it now stands and its stamp ("" for no cell), and
// the cells to push. No cells when there was nothing to act on. State is nil, and Stamp "",
// for a timer cell this build cannot read: the phone must draw nothing from it.
type Tapped struct {
	State *State
	Stamp string
	Cells []sync.Cell
}

// Tap applies a phone notification's button as protocol section 6, "A tap the server
// applies", says: the act on the timer the account holds, closed as section 11 closes a
// run, stamped as the asking device. It is client/src/sync/focus.ts begin() and keep(),
// for one device that is asleep. task is for "next" and "start" alone; newRun is the id a
// start takes.
func Tap(read Reader, act, run string, task *string, now int64, device string, offsetMin int, newRun string) (Tapped, error) {
	raw, stamp, err := read("timer", "current", "state")
	if err != nil {
		return Tapped{}, err
	}
	s, ok := Parse(raw)
	held := Tapped{State: &s, Stamp: stamp}
	if raw != nil && !ok {
		held = Tapped{} // Idle, as it reads, is not what it holds: nothing below may act on it
	}
	if act == "start" {
		// A reminder is drawn for a task, not a run, so there is no run to check. It never cuts
		// short a lap that is counting or paused (a paused lap is never over).
		if raw != nil && !ok || s.Phase == "work" && !s.View(now).Over {
			return held, ErrRun
		}
	} else if s.Run == nil || *s.Run != run && (act != "rest" || *s.Run != run+"_") {
		return held, ErrRun
	}
	written, counter, ok := sync.ReadStamp(stamp)
	// Later than the cell it follows, whatever the server's clock says: that cell may be a
	// device's, up to five minutes ahead.
	at := max(now, written)
	switch {
	case !ok || at > written:
		counter = 0
	case counter == 0xffff:
		at, counter = at+1, 0
	default:
		counter++
	}
	me := sync.MakeStamp(at, counter, device)

	var cells []sync.Cell
	put := func(dataset, row, field string, value any, stamp string) error {
		v, err := json.Marshal(value)
		cells = append(cells, sync.Cell{Stamp: stamp, Dataset: dataset, Row: row, Field: field, Value: v})
		return err
	}
	// keep closes the run that ends, as a stop, and writes its row unless one held tells it.
	keep := func() error {
		rang := false
		if s.Run != nil {
			outcome, _, err := read("session", *s.Run, "outcome")
			if err != nil {
				return err
			}
			rang = is(outcome, "rang")
		}
		closed := CloseRun(s, "stop", now, device, written, rang)
		if closed == nil {
			return nil
		}
		rowStamp := me
		if closed.StampAt != nil {
			if covered, err := covers(read, closed.ID, closed.Row.Ended, written); err != nil || covered {
				return err // the same rang row twice is harmless, but it is a push for nothing
			}
			rowStamp = sync.MakeStamp(*closed.StampAt, 0, device)
		}
		var fields map[string]json.RawMessage
		b, _ := json.Marshal(closed.Row)
		json.Unmarshal(b, &fields)
		for field, value := range fields {
			if err := put("session", closed.ID, field, value, rowStamp); err != nil {
				return err
			}
		}
		return nil
	}

	next := s
	switch act {
	case "pause", "resume":
		next = Act(s, Action{Do: act}, now)
	case "stop", "rest":
		if err := keep(); err != nil {
			return Tapped{}, err
		}
		next = Act(s, Action{Do: "stop"}, now)
	case "break", "next", "start":
		v := s.View(now)
		fresh := newDay(s, v, stamp, now, offsetMin)
		phase := v.Next.Phase
		if act != "break" || fresh {
			phase = "work" // look(): after a day away the next thing is lap one
		}
		// The button's task is what Focus would have started when the app last ran. Done or
		// deleted since, on any device, Focus would not start a lap on it: the lap is for none.
		if task != nil {
			for _, field := range []string{"done", "deleted"} {
				raw, _, err := read("task", *task, field)
				if err != nil {
					return Tapped{}, err
				}
				if raw != nil && string(raw) != "null" {
					task = nil
					break
				}
			}
		}
		// A lap is as long as its task says, a break as long as the task of the lap it follows.
		of := s.Task
		if phase == "work" {
			of = task
		} else {
			task = nil
		}
		lengths, err := lengthsFor(read, of)
		if err != nil {
			return Tapped{}, err
		}
		if err := keep(); err != nil {
			return Tapped{}, err
		}
		next = Act(s, Action{Do: "start", Phase: phase, Run: newRun, Task: task,
			PlannedMs: lengths[phase+"_ms"], NewSet: phase == "work" && fresh}, now)
	default:
		return Tapped{}, fmt.Errorf("tap: unknown act %q", act)
	}
	if len(cells) == 0 && equal(next, s) {
		return held, nil // a pause in a break, a resume while running: nothing to write
	}
	if err := put("timer", "current", "state", next, me); err != nil {
		return Tapped{}, err
	}
	return Tapped{State: &next, Stamp: me, Cells: cells}, nil
}

func equal(a, b State) bool {
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	return string(x) == string(y)
}

// covers says a row held already tells this run up to endsAt, and was written no earlier
// than the timer cell that shows the run: counts.ts covered().
func covers(read Reader, run string, endsAt, written int64) (bool, error) {
	raw, stamp, err := read("session", run, "ended")
	if err != nil {
		return false, err
	}
	var ended float64
	at, _, ok := sync.ReadStamp(stamp)
	return ok && json.Unmarshal(raw, &ended) == nil && ended >= float64(endsAt) && at >= written, nil
}

// newDay is focus.ts newDay(): the timer last did something on an earlier local day (its
// bell if it rang, else the last time someone touched it), so the next lap is lap one. Not
// while a lap or a break is counting.
func newDay(s State, v View, stamp string, now int64, offsetMin int) bool {
	written, _, ok := sync.ReadStamp(stamp)
	if !ok || s.Phase != "idle" && !v.Over && !v.Paused {
		return false
	}
	last := written
	if v.Over {
		last = *v.EndsAt
	}
	return day(last, offsetMin) < day(now, offsetMin)
}

func day(ms int64, offsetMin int) int64 {
	return (ms + int64(offsetMin)*60000) / 86400000 // ms are after 1970 here, so this floors
}

// lengthsFor is counts.ts lapLengths: each length the task's own where it holds one, else
// the account's settings, else 25, 5 and 15 minutes.
func lengthsFor(read Reader, task *string) (map[string]int64, error) {
	lengths := map[string]int64{"work_ms": 1500000, "short_ms": 300000, "long_ms": 900000}
	rows := []string{"settings"}
	if task != nil {
		rows = append(rows, "task")
	}
	for _, dataset := range rows {
		row := "current"
		if dataset == "task" {
			row = *task
		}
		for name := range lengths {
			raw, _, err := read(dataset, row, name)
			if err != nil {
				return nil, err
			}
			if ms, ok := isLength(raw); ok {
				lengths[name] = ms
			}
		}
	}
	return lengths, nil
}
