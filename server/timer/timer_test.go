package timer

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"
)

func load(t *testing.T, name string, into any) {
	t.Helper()
	data, err := os.ReadFile("../../contracts/fixtures/" + name)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, into); err != nil {
		t.Fatal(err)
	}
}

// same compares two values as JSON says them, so a Go type and a fixture's any agree.
func same(t *testing.T, got, want any) bool {
	t.Helper()
	var a, b any
	x, _ := json.Marshal(got)
	y, _ := json.Marshal(want)
	json.Unmarshal(x, &a)
	json.Unmarshal(y, &b)
	return reflect.DeepEqual(a, b)
}

// protocol section 9: each case starts from `from`, or idle at index 0. A step with `do`
// acts at `at`; a step with `expect` compares only the keys it lists.
func TestTimerFixtures(t *testing.T) {
	var f struct {
		Cases []struct {
			Name  string          `json:"name"`
			From  json.RawMessage `json:"from"`
			Steps []struct {
				Action
				At     int64          `json:"at"`
				Expect map[string]any `json:"expect"`
			} `json:"steps"`
		} `json:"cases"`
	}
	load(t, "timer.json", &f)
	if len(f.Cases) == 0 {
		t.Fatal("no cases")
	}
	for _, c := range f.Cases {
		t.Run(c.Name, func(t *testing.T) {
			s := Idle
			if c.From != nil {
				var ok bool
				if s, ok = Parse(c.From); !ok {
					t.Fatalf("from does not parse: %s", c.From)
				}
			}
			for i, step := range c.Steps {
				if step.Do != "" {
					s = Act(s, step.Action, step.At)
					continue
				}
				var got map[string]any
				b, _ := json.Marshal(s)
				json.Unmarshal(b, &got)
				b, _ = json.Marshal(s.View(step.At))
				json.Unmarshal(b, &got)
				got["state"] = s
				for key, want := range step.Expect {
					if !same(t, got[key], want) {
						g, _ := json.Marshal(got[key])
						w, _ := json.Marshal(want)
						t.Errorf("step %d: %s at %d is %s, want %s", i, key, step.At, g, w)
					}
				}
			}
		})
	}
}

func TestSessionFixtures(t *testing.T) {
	var f struct {
		Close []struct {
			Name    string          `json:"name"`
			State   json.RawMessage `json:"state"`
			Written int64           `json:"written"`
			End     string          `json:"end"`
			Now     int64           `json:"now"`
			Device  string          `json:"device"`
			Rang    bool            `json:"rang"`
			Expect  any             `json:"expect"`
		} `json:"close"`
		Bell []struct {
			Name       string `json:"name"`
			TimerStamp string `json:"timer_stamp"`
			Device     string `json:"device"`
			InStep     bool   `json:"in_step"`
			HasRow     bool   `json:"has_row"`
			Expect     bool   `json:"expect"`
		} `json:"bell"`
	}
	load(t, "session.json", &f)
	if len(f.Close) == 0 || len(f.Bell) == 0 {
		t.Fatal("no cases")
	}
	for _, c := range f.Close {
		s, ok := Parse(c.State)
		if !ok {
			t.Errorf("%s: state does not parse", c.Name)
			continue
		}
		if got := CloseRun(s, c.End, c.Now, c.Device, c.Written, c.Rang); !same(t, got, c.Expect) {
			g, _ := json.Marshal(got)
			t.Errorf("%s:\n got %s", c.Name, g)
		}
	}
	for _, c := range f.Bell {
		if got := MayWriteBell(c.TimerStamp, c.Device, c.InStep, c.HasRow); got != c.Expect {
			t.Errorf("%s: %v, want %v", c.Name, got, c.Expect)
		}
	}
}

func TestParse(t *testing.T) {
	const ok = `{"phase":"work","run":"r","task":null,"started":1800000000000,"paused_at":null,"paused_ms":0,"planned_ms":1500000,"set_index":1`
	for name, c := range map[string]struct {
		raw     string
		ok      bool
		pauses  int
		running bool
	}{
		"a lap":                      {ok + `}`, true, 0, true},
		"with pauses":                {ok + `,"pauses":[[1800000060000,1800000120000]]}`, true, 1, true},
		"a malformed pauses is none": {ok + `,"pauses":[[1,2,3]]}`, true, 0, true},
		"pauses not a list":          {ok + `,"pauses":"x"}`, true, 0, true},
		"a phase from a newer build": {`{"phase":"nap","run":"r","task":null,"started":1800000000000,"paused_at":null,"paused_ms":0,"planned_ms":1,"set_index":1}`, false, 0, false},
		"a missing field":            {`{"phase":"work","run":"r","started":1800000000000,"paused_at":null,"paused_ms":0,"planned_ms":1,"set_index":1}`, false, 0, false},
		"a set index past four":      {`{"phase":"work","run":"r","task":null,"started":1800000000000,"paused_at":null,"paused_ms":0,"planned_ms":1,"set_index":4}`, false, 0, false},
		"a start no clock could be":  {`{"phase":"work","run":"r","task":null,"started":5,"paused_at":null,"paused_ms":0,"planned_ms":1,"set_index":1}`, false, 0, false},
		"no cell":                    {``, false, 0, false},
		"not an object":              {`"work"`, false, 0, false},
	} {
		s, got := Parse(json.RawMessage(c.raw))
		if got != c.ok || len(s.Pauses) != c.pauses || s.Running() != c.running {
			t.Errorf("%s: ok %v, %d pauses, running %v", name, got, len(s.Pauses), s.Running())
		}
	}
}

func TestPieces(t *testing.T) {
	for name, c := range map[string]struct {
		pauses [][2]int64
		want   [][2]int64
	}{
		"no pauses, one piece":         {nil, [][2]int64{{0, 100}}},
		"one pause cuts it in two":     {[][2]int64{{30, 50}}, [][2]int64{{0, 30}, {50, 100}}},
		"two pauses, three pieces":     {[][2]int64{{10, 20}, {60, 70}}, [][2]int64{{0, 10}, {20, 60}, {70, 100}}},
		"a pause at the start":         {[][2]int64{{0, 20}}, [][2]int64{{20, 100}}},
		"a pause outside is passed by": {[][2]int64{{90, 120}}, [][2]int64{{0, 100}}},
		"backwards is passed by":       {[][2]int64{{50, 30}}, [][2]int64{{0, 100}}},
		"out of order is passed by":    {[][2]int64{{60, 70}, {10, 20}}, [][2]int64{{0, 60}, {70, 100}}},
	} {
		if got := Pieces(0, 100, c.pauses); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: %v, want %v", name, got, c.want)
		}
	}
}
