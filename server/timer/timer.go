// Package timer is the timer's actions (contracts/protocol.md section 6) and the closing of
// a run (section 11) in Go, for the one place the server writes a timer: a tap on a phone's
// notification that it applies (tap.go). client/src/core/timer.ts and session.ts are the
// originals; contracts/fixtures/timer.json and session.json hold both to one answer.
package timer

import (
	"encoding/json"
	"math"
	"slices"
)

const (
	// Under this much running time, a run that ends before its bell leaves no row, and a lap
	// that does was a start taken back: it keeps its place in the set for the next start.
	FloorMs = 60000
	// The most pauses a run keeps. One past them still counts in paused_ms; it is only not drawn.
	PausesMax = 48
	// The moments a row could really hold (client/src/core/real.ts): 2020 to 2200.
	earliest = 1577836800000
	latest   = 7258118400000
)

// State is the value of the timer's state cell: contracts/schemas/timer.schema.json.
type State struct {
	Phase     string     `json:"phase"`
	Run       *string    `json:"run"`
	Task      *string    `json:"task"`
	Started   *int64     `json:"started"`
	PausedAt  *int64     `json:"paused_at"`
	PausedMs  int64      `json:"paused_ms"`
	PlannedMs int64      `json:"planned_ms"`
	SetIndex  int        `json:"set_index"`
	Pauses    [][2]int64 `json:"pauses,omitempty"` // for drawing only; never written empty
}

// Idle is what a fresh account has before any timer cell exists.
var Idle = State{Phase: "idle"}

// Parse reads a timer cell as asTimer does, for acting on it. ok is false, and the state
// Idle, for no cell and for anything that is not a timer state: a newer build's phase, a
// missing field. A malformed pauses costs only the drawing: the timer stands without it.
func Parse(raw json.RawMessage) (s State, ok bool) {
	var keys map[string]json.RawMessage
	if json.Unmarshal(raw, &keys) != nil {
		return Idle, false
	}
	for _, k := range []string{"phase", "run", "task", "started", "paused_at", "paused_ms", "planned_ms", "set_index"} {
		if keys[k] == nil {
			return Idle, false
		}
	}
	s, err := decode(raw)
	moment := func(at *int64) bool { return at == nil || *at >= earliest && *at < latest }
	if err != nil || !slices.Contains([]string{"idle", "work", "short", "long"}, s.Phase) ||
		!moment(s.Started) || !moment(s.PausedAt) || s.PausedMs < 0 || s.PlannedMs < 0 || s.SetIndex < 0 || s.SetIndex > 3 {
		return Idle, false
	}
	return s, true
}

// Read reads a timer cell only to watch it: a room's presence, a browser's bell. It needs a
// phase and a start and nothing more, and takes a set index past four as lap one: a state
// Parse would not act on may still be a lap that is running, and is shown as one.
func Read(raw json.RawMessage) State {
	s, err := decode(raw)
	if s.SetIndex < 0 || s.SetIndex > 3 {
		s.SetIndex = 0
	}
	if err != nil || s.Started == nil || !slices.Contains([]string{"work", "short", "long"}, s.Phase) {
		return State{Phase: "idle", SetIndex: s.SetIndex}
	}
	return s
}

func decode(raw json.RawMessage) (State, error) {
	var parsed struct {
		State
		Pauses json.RawMessage `json:"pauses"` // shadows State's, so a bad one fails nothing
	}
	err := json.Unmarshal(raw, &parsed)
	parsed.State.Pauses = ReadPauses(parsed.Pauses)
	return parsed.State, err
}

// ReadPauses reads a pauses field: at most 48 pairs of whole ms. Anything else is none,
// and the run is drawn solid.
func ReadPauses(raw json.RawMessage) [][2]int64 {
	var list [][]int64
	if raw == nil || json.Unmarshal(raw, &list) != nil || len(list) > PausesMax {
		return nil
	}
	pauses := make([][2]int64, 0, len(list))
	for _, p := range list {
		if len(p) != 2 {
			return nil
		}
		pauses = append(pauses, [2]int64{p[0], p[1]})
	}
	if len(pauses) == 0 {
		return nil
	}
	return pauses
}

// Running is a lap or a break on the clock, paused or not, its bell gone or not.
func (s State) Running() bool { return s.Phase != "idle" && s.Started != nil }

// Ends is the moment the run's bell goes. A paused run has none: a paused lap never rings.
func (s State) Ends() (at int64, set bool) {
	if !s.Running() || s.PausedAt != nil {
		return 0, false
	}
	return *s.Started + s.PausedMs + s.PlannedMs, true
}

// Next is what a tap on start begins.
type Next struct {
	Phase    string `json:"phase"`
	SetIndex int    `json:"set_index"`
}

// View is what a screen shows, worked out and never stored. Names are the protocol's.
type View struct {
	LeftMs int64  `json:"left_ms"`
	EndsAt *int64 `json:"ends_at"`
	Over   bool   `json:"over"`
	Paused bool   `json:"paused"`
	Next   Next   `json:"next"`
}

func (s State) View(now int64) View {
	if !s.Running() {
		return View{Next: Next{"work", s.SetIndex}}
	}
	v := View{Paused: s.PausedAt != nil}
	if end, set := s.Ends(); set {
		v.EndsAt, v.Over = &end, now >= end
	}
	at := now
	if s.PausedAt != nil {
		at = *s.PausedAt
	}
	v.LeftMs = max(0, s.PlannedMs-(at-*s.Started-s.PausedMs))
	// After a break the next lap is the one after the lap before it, whatever the clock says.
	switch {
	case s.Phase == "work" && s.SetIndex == 3:
		v.Next = Next{"long", 3}
	case s.Phase == "work":
		v.Next = Next{"short", s.SetIndex}
	case s.Phase == "long":
		v.Next = Next{"work", 0}
	default:
		v.Next = Next{"work", (s.SetIndex + 1) % 4}
	}
	return v
}

// NextLap is the index of the lap a tap on start begins: the one rule start, stop and next
// share. A lap has had its place in the set whether it rang or was stopped, but for one
// ended within its first minute of running: three slips of the thumb are not three laps.
func (s State) NextLap(now int64) int {
	switch s.Phase {
	case "idle":
		return s.SetIndex
	case "long":
		return 0
	}
	v := s.View(now)
	if s.Phase == "work" && !v.Over && s.PlannedMs-v.LeftMs < FloorMs {
		return s.SetIndex
	}
	return (s.SetIndex + 1) % 4
}

// Action is one of section 6's actions; Do says which, and which other fields matter.
type Action struct {
	Do        string  `json:"do"`
	Phase     string  `json:"phase"`
	Run       string  `json:"run"`
	Task      *string `json:"task"`
	PlannedMs int64   `json:"planned_ms"`
	NewSet    bool    `json:"new_set"`
	Ms        int64   `json:"ms"`
}

// Act is the state after an action at now (server time). An action with nothing to act on
// returns the state it got.
func Act(s State, a Action, now int64) State {
	v := s.View(now)
	switch a.Do {
	case "start":
		index := s.SetIndex
		if a.Phase == "work" {
			index = 0
			if !a.NewSet {
				index = s.NextLap(now)
			}
		}
		run := a.Run
		return State{Phase: a.Phase, Run: &run, Task: a.Task, Started: &now, PlannedMs: a.PlannedMs, SetIndex: index}
	case "pause":
		// Only a lap pauses. A break is skipped or ended, never held.
		if s.Phase != "work" || v.Paused || v.Over {
			return s
		}
		s.PausedAt = &now
	case "resume":
		if s.PausedAt == nil {
			return s
		}
		if len(s.Pauses) < PausesMax {
			s.Pauses = append(slices.Clone(s.Pauses), [2]int64{*s.PausedAt, now})
		}
		s.PausedMs += now - *s.PausedAt
		s.PausedAt = nil
	case "extend":
		if s.Phase == "idle" {
			return s
		}
		longer := s
		longer.PlannedMs += a.Ms
		// After the bell it must reopen the lap. An end still behind now would only add minutes nobody worked.
		if v.Over && longer.View(now).Over {
			return s
		}
		return longer
	case "stop":
		if s.Phase == "idle" {
			return s
		}
		return State{Phase: "idle", SetIndex: s.NextLap(now)}
	}
	return s
}

// Row is a session row as a run leaves it: contracts/schemas/session.schema.json.
type Row struct {
	Kind      string     `json:"kind"`
	Task      *string    `json:"task"`
	Started   int64      `json:"started"`
	Ended     int64      `json:"ended"`
	PlannedMs int64      `json:"planned_ms"`
	PausedMs  int64      `json:"paused_ms"`
	Pauses    [][2]int64 `json:"pauses,omitempty"`
	Outcome   string     `json:"outcome"`
	Device    string     `json:"device"`
}

// Closed is the row a run leaves, and its id (the run's). StampAt is set for a bell's row:
// every cell is stamped when the timer cell was last written, so the row is the same
// whoever writes it and whenever. Nil for ordinary stamps.
type Closed struct {
	ID      string `json:"id"`
	Row     Row    `json:"row"`
	StampAt *int64 `json:"stamp_at"`
}

// CloseRun is section 11: the row a run leaves when it ends this way ("bell", "stop" or
// "replaced"), or nil when it leaves none. written is the time in the timer cell's stamp;
// rang says a rang row for this run is already held.
func CloseRun(s State, end string, now int64, device string, written int64, rang bool) *Closed {
	if !s.Running() || s.Run == nil {
		return nil
	}
	v := s.View(now)
	if end == "bell" && !v.Over {
		return nil
	}
	ended := now
	switch {
	case v.Over:
		ended = *v.EndsAt
	case s.PausedAt != nil:
		ended = *s.PausedAt
	}
	// A run ended before its bell within its first minute of running leaves nothing: a start
	// taken back is not a lap of the day. A run that reached a bell is kept, however short.
	if !v.Over && !rang && ended-*s.Started-s.PausedMs < FloorMs {
		return nil
	}
	c := &Closed{ID: *s.Run, Row: Row{Kind: s.Phase, Task: s.Task, Started: *s.Started, Ended: ended,
		PlannedMs: s.PlannedMs, PausedMs: s.PausedMs, Pauses: s.Pauses, Outcome: "stopped", Device: device}}
	// A stop after a bell is not a stop: the lap rang, and stays one that did.
	if v.Over || rang {
		c.Row.Outcome = "rang"
	}
	// Only the row of a bell that has just gone is the bell's own. A stop during an extension is a person's edit.
	if v.Over {
		c.StampAt = &written
	}
	return c
}

// MayWriteBell says whether a device writes the rang row of a run it sees over. Never twice.
func MayWriteBell(timerStamp, device string, inStep, hasRow bool) bool {
	return !hasRow && (inStep || len(timerStamp) > 30 && timerStamp[30:] == device)
}

// Pieces is [started, ended] cut around each pause inside it, in order: where a lap ran.
// No pauses, one piece. A pause out of order, backwards or outside the lap is passed over:
// the lap draws through it. client/src/core/pieces.ts has the same rule.
func Pieces(started, ended int64, pauses [][2]int64) [][2]int64 {
	var out [][2]int64
	from := started
	for _, p := range pauses {
		if p[0] < from || p[1] < p[0] || p[1] > ended {
			continue
		}
		if p[0] > from {
			out = append(out, [2]int64{from, p[0]})
		}
		from = p[1]
	}
	if ended > from || len(out) == 0 {
		out = append(out, [2]int64{from, ended})
	}
	return out
}

// isLength is a length a timer could run, in ms: a second to a day, a whole number.
func isLength(raw json.RawMessage) (int64, bool) {
	var ms float64
	if json.Unmarshal(raw, &ms) != nil || ms != math.Trunc(ms) || ms < 1000 || ms > 86400000 {
		return 0, false
	}
	return int64(ms), true
}

// is says a JSON value is this string.
func is(raw json.RawMessage, want string) bool {
	var got string
	return json.Unmarshal(raw, &got) == nil && got == want
}
