package model

import (
	"fmt"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"

	"github.com/zytact/is-dl-tui/api"
)

func TestLogsKeepsOnlyTheMostRecentLines(t *testing.T) {
	logs := NewLogs(&scrapeStatus{})
	logs.SetSize(80, 24)

	for i := range maxLogLines + 500 {
		logs.ApplyEvents([]api.SSEEvent{{Type: "log", Message: fmt.Sprintf("line %d", i)}})
	}

	if len(logs.lines) != maxLogLines {
		t.Fatalf("kept %d lines, want %d", len(logs.lines), maxLogLines)
	}
	if got, want := logs.lines[0], fmt.Sprintf("line %d", 500); got != want {
		t.Fatalf("oldest kept line is %q, want %q", got, want)
	}
	if got, want := logs.lines[len(logs.lines)-1], fmt.Sprintf("line %d", maxLogLines+499); got != want {
		t.Fatalf("newest line is %q, want %q", got, want)
	}
}

func TestLogsAppliesAWholeBatch(t *testing.T) {
	logs := NewLogs(&scrapeStatus{})
	logs.SetSize(80, 24)

	logs.ApplyEvents([]api.SSEEvent{
		{Type: "log", Message: "first"},
		{Type: "status", IsScraping: true},
		{Type: "log", Message: "second"},
	})

	if len(logs.lines) != 2 {
		t.Fatalf("kept %d lines, want 2", len(logs.lines))
	}
	if !logs.status.active {
		t.Fatal("status event in the batch was not applied")
	}
}

func TestLogsReplaceTheConsoleWhenTheStreamReconnects(t *testing.T) {
	logs := NewLogs(&scrapeStatus{})
	logs.SetSize(80, 24)

	logs.ApplyEvents([]api.SSEEvent{{Type: api.EventConnected}, {Type: "log", Message: "first"}})
	logs.ApplyEvents([]api.SSEEvent{{Type: api.EventConnected}, {Type: "log", Message: "first"}})

	if len(logs.lines) != 1 || logs.lines[0] != "first" {
		t.Fatalf("lines after a reconnect are %q, want [first]", logs.lines)
	}
}

type consoleState struct {
	lines    []string
	scraping bool
	view     string
}

func replayConsole(batches [][]api.SSEEvent) consoleState {
	logs := NewLogs(&scrapeStatus{})
	logs.SetSize(80, 24)
	for _, batch := range batches {
		logs.ApplyEvents(batch)
	}
	return consoleState{lines: logs.lines, scraping: logs.status.active, view: logs.viewport.View()}
}

func expectedConsole(batches [][]api.SSEEvent) consoleState {
	var want consoleState
	rendered := false
	for _, evt := range slices.Concat(batches...) {
		switch evt.Type {
		case api.EventConnected:
			want.lines, rendered = nil, true
		case api.EventStatus:
			want.scraping = evt.IsScraping
		case api.EventLog:
			want.lines, rendered = append(want.lines, evt.Message), true
		}
	}
	want.lines = keepLast(want.lines)
	shown := NewLogs(&scrapeStatus{})
	shown.SetSize(80, 24)
	if rendered {
		shown.viewport.SetContent(strings.Join(want.lines, "\n"))
		shown.viewport.GotoBottom()
	}
	want.view = shown.viewport.View()
	return want
}

func keepLast(lines []string) []string {
	return lines[max(0, len(lines)-maxLogLines):]
}

func consoleMatches(batches [][]api.SSEEvent) bool {
	got, want := replayConsole(batches), expectedConsole(batches)
	return got.scraping == want.scraping && slices.Equal(got.lines, want.lines) && got.view == want.view
}

func randomStream(r *rand.Rand) [][]api.SSEEvent {
	long := r.IntN(8) == 0
	count, batchOdds := r.IntN(40), 4
	if long {
		count, batchOdds = 2*maxLogLines+r.IntN(600), 64
	}
	var batches [][]api.SSEEvent
	var batch []api.SSEEvent
	for i := range count {
		switch roll := r.IntN(10); {
		case roll == 0 && !long:
			batch = append(batch, api.SSEEvent{Type: api.EventConnected})
		case roll <= 1:
			batch = append(batch, api.SSEEvent{Type: api.EventStatus, IsScraping: r.IntN(2) == 0})
		default:
			batch = append(batch, api.SSEEvent{Type: api.EventLog, Message: fmt.Sprintf("line %d", i)})
		}
		if r.IntN(batchOdds) == 0 {
			batches = append(batches, batch)
			batch = nil
		}
	}
	return append(batches, batch)
}

func withoutChunk[T any](items []T, start, size int) []T {
	return slices.Delete(slices.Clone(items), start, start+size)
}

func shrinkStream(batches [][]api.SSEEvent) [][]api.SSEEvent {
	attempts := 0
	fails := func(candidate [][]api.SSEEvent) bool {
		attempts++
		return !consoleMatches(candidate)
	}
	for shrunk := true; shrunk && attempts < 2000; {
		shrunk = false
		for size := len(batches); size > 0 && !shrunk; size /= 2 {
			for start := 0; start+size <= len(batches) && !shrunk; start += size {
				if candidate := withoutChunk(batches, start, size); fails(candidate) {
					batches, shrunk = candidate, true
				}
			}
		}
		for i := 0; i < len(batches) && !shrunk; i++ {
			for size := len(batches[i]); size > 0 && !shrunk; size /= 2 {
				for start := 0; start+size <= len(batches[i]) && !shrunk; start += size {
					candidate := slices.Clone(batches)
					candidate[i] = withoutChunk(batches[i], start, size)
					if fails(candidate) {
						batches, shrunk = candidate, true
					}
				}
			}
		}
	}
	return batches
}

func describeStream(batches [][]api.SSEEvent) string {
	if events := len(slices.Concat(batches...)); events > 20 {
		return fmt.Sprintf("%d batches holding %d events", len(batches), events)
	}
	var out strings.Builder
	for _, batch := range batches {
		out.WriteString("[")
		for i, evt := range batch {
			if i > 0 {
				out.WriteString(" ")
			}
			switch evt.Type {
			case api.EventStatus:
				fmt.Fprintf(&out, "status=%t", evt.IsScraping)
			case api.EventLog:
				fmt.Fprintf(&out, "%q", evt.Message)
			default:
				out.WriteString(evt.Type)
			}
		}
		out.WriteString("] ")
	}
	return out.String()
}

func TestLogsShowTheStreamSinceTheLastConnectionHoweverItIsBatched(t *testing.T) {
	const seed = 0x15d1
	r := rand.New(rand.NewPCG(seed, seed))
	for run := range 200 {
		batches := randomStream(r)
		if consoleMatches(batches) {
			continue
		}
		t.Fatalf("run %d with seed %d: the console disagrees with the stream. Shrunk to %s",
			run, seed, describeStream(shrinkStream(batches)))
	}
}
