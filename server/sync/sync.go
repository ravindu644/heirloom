// Package sync is the only place the server compares or stores a cell. The rule is
// contracts/protocol.md section 3: for each field keep the cell with the highest stamp.
package sync

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"time"
	"unicode/utf8"
)

// The limits of protocol.md section 4, and the drift rule of section 2.
const (
	MaxCells  = 500             // cells in one push, and in one page
	maxCell   = 16 << 10        // bytes of one cell as JSON
	maxPage   = 1 << 20         // bytes of values in one page, so a page of large cells stays small in memory
	maxAhead  = 5 * time.Minute // how far past server time a stamp may be
	stampTime = "2006-01-02T15:04:05.000Z"
	stampLen  = len(stampTime) + len("-0000-a1b2c3d4e5f60718")
)

// Cell is one field of one row. Value is kept as the bytes the device sent: the server
// never reads it here, and a newer build's data must come out as it went in.
type Cell struct {
	Stamp   string          `json:"stamp"`
	Dataset string          `json:"dataset"`
	Row     string          `json:"row"`
	Field   string          `json:"field"`
	Value   json.RawMessage `json:"value"`
}

// Refused is why a whole push was turned away: "invalid" or "clock". Nothing was stored.
type Refused struct{ Reason string }

func (r *Refused) Error() string { return "push refused: " + r.Reason }

// Pushed is what a stored batch did to the account's sequence. The numbers after From up
// to Cursor belong to this batch and nothing else. Won holds the cells that got them.
type Pushed struct {
	From, Cursor int64
	Won          []Cell
}

// Page is the cells after a cursor, oldest first. To is the last one's number, or the
// cursor itself when there was nothing newer.
type Page struct {
	To    int64
	Cells []Cell
}

// Store's calls take no context on purpose. Each is a few milliseconds of SQLite, and
// cancelling one makes the driver drop the connection as interrupted: the checkpoint at
// close is then skipped and a -wal file is left behind. Callers stop between calls instead.
type Store struct {
	db  *sql.DB
	now func() time.Time
}

func New(db *sql.DB, now func() time.Time) *Store { return &Store{db, now} }

// Acceptable is the drift rule: a stamp may be at most five minutes past server time.
// A stamp that is not shaped like one is not acceptable either.
func Acceptable(stamp string, serverTime time.Time) bool {
	t, ok := stampAt(stamp)
	return ok && t.UnixMilli() <= serverTime.UnixMilli()+maxAhead.Milliseconds()
}

// stampAt checks the exact shape, because stamps are compared as plain strings and one
// loose stamp (a one digit hour, an upper case hex digit) would sort wrongly against the rest forever.
func stampAt(stamp string) (time.Time, bool) {
	if len(stamp) != stampLen {
		return time.Time{}, false
	}
	at, counter, device := stamp[:24], stamp[25:29], stamp[30:]
	t, err := time.Parse(stampTime, at)
	if err != nil || t.Format(stampTime) != at || stamp[24] != '-' || stamp[29] != '-' || !lowerHex(counter) || !lowerHex(device) {
		return time.Time{}, false
	}
	return t, true
}

// MakeStamp writes a stamp: the time, the counter and the device, as section 2 has them.
// The server stamps in one place only, a tap it applies as the device that asked (section 6).
func MakeStamp(ms int64, counter int, device string) string {
	return fmt.Sprintf("%s-%04x-%s", time.UnixMilli(ms).UTC().Format(stampTime), counter, device)
}

// ReadStamp is a stamp's time in ms and its counter. ok is false for anything not shaped like one.
func ReadStamp(stamp string) (ms int64, counter int, ok bool) {
	t, ok := stampAt(stamp)
	if !ok {
		return 0, 0, false
	}
	c, _ := strconv.ParseUint(stamp[25:29], 16, 16) // four lower hex digits: stampAt checked
	return t.UnixMilli(), int(c), true
}

// ValidName is section 1's rule for a dataset, a row or a field.
func ValidName(s string) bool { return name(s) }

func lowerHex(s string) bool {
	for _, c := range []byte(s) {
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
}

// name is a dataset, row or field: 1 to 64 of A-Z a-z 0-9 _ -
func name(s string) bool {
	if len(s) < 1 || len(s) > 64 {
		return false
	}
	for _, c := range []byte(s) {
		if (c < '0' || c > '9') && (c < 'a' || c > 'z') && (c < 'A' || c > 'Z') && c != '_' && c != '-' {
			return false
		}
	}
	return true
}

// check reads a push. One bad cell refuses the batch: a device must never be left
// guessing which half of its outbox arrived.
func (s *Store) check(raw []json.RawMessage) ([]Cell, error) {
	if len(raw) > MaxCells {
		return nil, &Refused{"invalid"}
	}
	cells := make([]Cell, len(raw))
	for i, r := range raw {
		// Not UTF-8: a browser closes a socket that sends it such a frame, so one stored cell
		// like that would lock the account's other devices out of their own catch-up.
		if len(r) > maxCell || !utf8.Valid(r) {
			return nil, &Refused{"invalid"}
		}
		// A key we do not know would be dropped without a word. Refusing is louder, and the
		// cell stays in the device's outbox.
		dec := json.NewDecoder(bytes.NewReader(r))
		dec.DisallowUnknownFields()
		c := &cells[i]
		if err := dec.Decode(c); err != nil || c.Value == nil || !name(c.Dataset) || !name(c.Row) || !name(c.Field) {
			return nil, &Refused{"invalid"}
		}
		if _, ok := stampAt(c.Stamp); !ok {
			return nil, &Refused{"invalid"}
		}
	}
	// Only once every cell is well formed: a clock nack makes the device restamp, which
	// would not help a batch that is broken anyway.
	now := s.now()
	for _, c := range cells {
		if !Acceptable(c.Stamp, now) {
			return nil, &Refused{"clock"}
		}
	}
	return cells, nil
}

// The comparison lives in this statement. Equal stamps are the same cell, so only a
// strictly higher stamp replaces the stored one; then exactly one row changes.
const keepNewest = `
insert into cell (account, dataset, row_id, field, stamp, value, seq) values (?, ?, ?, ?, ?, ?, ?)
on conflict (account, dataset, row_id, field) do update
	set stamp = excluded.stamp, value = excluded.value, seq = excluded.seq
	where excluded.stamp > cell.stamp`

// Push stores a batch in one transaction: all of it or none. It returns a *Refused when a
// cell breaks a limit or the drift rule. The caller acks only after this returns nil.
func (s *Store) Push(account int64, raw []json.RawMessage) (Pushed, error) {
	cells, err := s.check(raw)
	if err != nil {
		return Pushed{}, err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return Pushed{}, fmt.Errorf("begin push: %w", err)
	}
	defer tx.Rollback()
	head, err := headOf(tx, account)
	if err != nil {
		return Pushed{}, err
	}
	p := Pushed{From: head, Cursor: head}
	keep, err := tx.Prepare(keepNewest)
	if err != nil {
		return Pushed{}, fmt.Errorf("prepare push: %w", err)
	}
	defer keep.Close()
	for _, c := range cells {
		res, err := keep.Exec(account, c.Dataset, c.Row, c.Field, c.Stamp, []byte(c.Value), p.Cursor+1)
		if err != nil {
			return Pushed{}, fmt.Errorf("store cell: %w", err)
		}
		// A cell that lost changes no row, takes no number and is not sent on.
		if n, _ := res.RowsAffected(); n == 1 {
			p.Cursor++
			p.Won = append(p.Won, c)
		}
	}
	if err := tx.Commit(); err != nil {
		return Pushed{}, fmt.Errorf("commit push: %w", err)
	}
	return p, nil
}

// Pull reads one page after the cursor. Callers send it and ask again, so an account's
// cells are never all in memory at once.
func (s *Store) Pull(account, after int64) (Page, error) {
	rows, err := s.db.Query(
		`select seq, dataset, row_id, field, stamp, value from cell
		where account = ? and seq > ? order by seq limit ?`, account, after, MaxCells)
	if err != nil {
		return Page{}, fmt.Errorf("pull: %w", err)
	}
	defer rows.Close()
	page := Page{To: after, Cells: []Cell{}} // not nil: the reply says "cells":[]
	for size := 0; size < maxPage && rows.Next(); {
		var c Cell
		var value []byte
		if err := rows.Scan(&page.To, &c.Dataset, &c.Row, &c.Field, &c.Stamp, &value); err != nil {
			return Page{}, fmt.Errorf("pull: %w", err)
		}
		c.Value = value
		page.Cells = append(page.Cells, c)
		size += len(value)
	}
	if err := rows.Err(); err != nil {
		return Page{}, fmt.Errorf("pull: %w", err)
	}
	return page, nil
}

// Head is the account's newest sequence number, 0 before its first cell.
func (s *Store) Head(account int64) (int64, error) {
	return headOf(s.db, account)
}

// readable is everything the server itself ever reads out of a cell: for rooms (protocol.md
// section 15), beside the session fields Sessions counts and draws with, and for a tap on a
// phone's notification that the server applies (section 6), which closes a run and starts
// the next as a device would. Anything else is stored and passed on unopened.
var readable = map[[2]string]bool{
	{"timer", "state"}:           true,
	{"session", "kind"}:          true, // these two say whether a run is a lap that rang,
	{"session", "outcome"}:       true, // which is what a cheer is for
	{"session", "ended"}:         true, // whether a row already tells a run up to its bell
	{"session", "pauses"}:        true,
	{"settings", "share_task"}:   true,
	{"settings", "rooms_hidden"}: true,
	{"task", "title"}:            true,
	{"task", "done"}:             true, // a tap starts no lap on a task that is done or deleted
	{"task", "deleted"}:          true,
	// How long a run that a tap starts is: the task's own, else the account's.
	{"task", "work_ms"}:      true,
	{"task", "short_ms"}:     true,
	{"task", "long_ms"}:      true,
	{"settings", "work_ms"}:  true,
	{"settings", "short_ms"}: true,
	{"settings", "long_ms"}:  true,
}

// Value reads one field of an account, nil when nobody has written it. It refuses any
// field not in readable, so a new reader of people's data has to be added there, in sight.
func (s *Store) Value(account int64, dataset, row, field string) (json.RawMessage, error) {
	value, _, err := s.Stamped(account, dataset, row, field)
	return value, err
}

// Stamped is Value with the cell's stamp, "" when nobody has written it.
func (s *Store) Stamped(account int64, dataset, row, field string) (json.RawMessage, string, error) {
	if !readable[[2]string{dataset, field}] {
		return nil, "", fmt.Errorf("%s.%s is not a field the server reads", dataset, field)
	}
	var value []byte
	var stamp string
	err := s.db.QueryRow("select value, stamp from cell where account = ? and dataset = ? and row_id = ? and field = ?",
		account, dataset, row, field).Scan(&value, &stamp)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, "", fmt.Errorf("read %s.%s: %w", dataset, field, err)
	}
	return value, stamp, nil
}

// Sessions returns the session rows that started in [from, to), each as its fields. Only
// the five fields the counting needs are read, and where a lap stood still for drawing it:
// not the task, not the note.
//
// "indexed by" is a promise, not a hint: if this could not use the index on started it
// would fail, instead of quietly walking every session the account ever had.
func (s *Store) Sessions(account, from, to int64) (map[string]map[string]json.RawMessage, error) {
	rows, err := s.db.Query(`select f.row_id, f.field, f.value
		from cell s indexed by cell_session_started
		join cell f on f.account = s.account and f.dataset = 'session' and f.row_id = s.row_id
			and f.field in ('kind', 'started', 'ended', 'paused_ms', 'outcome', 'pauses')
		where s.account = ? and s.dataset = 'session' and s.field = 'started'
			and cast(s.value as integer) >= ? and cast(s.value as integer) < ?`, account, from, to)
	if err != nil {
		return nil, fmt.Errorf("read sessions: %w", err)
	}
	defer rows.Close()
	sessions := map[string]map[string]json.RawMessage{}
	for rows.Next() {
		var row, field string
		var value []byte
		if err := rows.Scan(&row, &field, &value); err != nil {
			return nil, fmt.Errorf("read sessions: %w", err)
		}
		if sessions[row] == nil {
			sessions[row] = map[string]json.RawMessage{}
		}
		sessions[row][field] = value
	}
	return sessions, rows.Err()
}

// The newest number is always still in the table: a cell is only ever replaced by one
// with a higher number. So the head needs no counter of its own.
func headOf(q interface {
	QueryRow(string, ...any) *sql.Row
}, account int64) (int64, error) {
	var head int64
	if err := q.QueryRow("select coalesce(max(seq), 0) from cell where account = ?", account).Scan(&head); err != nil {
		return 0, fmt.Errorf("read head: %w", err)
	}
	return head, nil
}
