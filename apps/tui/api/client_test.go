package api

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestStreamLogsAnnouncesEachConnectionBeforeTheReplay(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"type\":\"log\",\"message\":\"first\"}\n\n")
	}))
	defer server.Close()

	events := make(chan SSEEvent, 4)
	if err := NewClient(server.URL).StreamLogs(context.Background(), events); err != nil {
		t.Fatal(err)
	}
	close(events)

	var got []SSEEvent
	for evt := range events {
		got = append(got, evt)
	}
	want := []SSEEvent{{Type: EventConnected}, {Type: "log", Message: "first"}}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("events are %v, want %v", got, want)
	}
}
