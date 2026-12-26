package model

import (
	"errors"
	"slices"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/zytact/is-dl-tui/api"
)

func newTestModel() Model {
	return New(&mockClient{})
}

func TestTabNavigation_NumberKeys(t *testing.T) {
	m := newTestModel()
	m.scrape.focusIndex = scrapeSources
	m.scrape.updateFocus()

	for _, tc := range []struct {
		key     string
		wantTab Tab
	}{
		{"2", TabLogs},
		{"3", TabResults},
		{"1", TabScrape},
	} {
		updated, _ := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(tc.key)})
		m = updated.(Model)
		if m.tab != tc.wantTab {
			t.Errorf("key %q: got tab %d, want %d", tc.key, m.tab, tc.wantTab)
		}
	}
}

func TestTextFieldsReceiveTheGlobalKeys(t *testing.T) {
	for _, field := range []int{scrapeKeywords, scrapeLocation, scrapeLimit} {
		m := newTestModel()
		m.scrape.focusIndex = field
		m.scrape.updateFocus()
		m.scrape.inputs[field].SetValue("")

		for _, key := range "q123" {
			updated, _ := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{key}})
			m = updated.(Model)
		}

		if got := m.scrape.inputs[field].Value(); got != "q123" || m.tab != TabScrape {
			t.Errorf("field %d: got value %q on tab %d, want \"q123\" on the scrape tab", field, got, m.tab)
		}
	}
}

func TestQuitKeys(t *testing.T) {
	ctrlC := tea.KeyMsg{Type: tea.KeyCtrlC}
	q := tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("q")}
	for _, tc := range []struct {
		name  string
		tab   Tab
		focus int
		key   tea.KeyMsg
	}{
		{"ctrl+c in a text field", TabScrape, scrapeKeywords, ctrlC},
		{"esc then ctrl+c in a text field", TabScrape, scrapeKeywords, tea.KeyMsg{Type: tea.KeyCtrlC, Alt: true}},
		{"ctrl+c outside a text field", TabScrape, scrapeSources, ctrlC},
		{"ctrl+c on logs", TabLogs, scrapeKeywords, ctrlC},
		{"ctrl+c on results", TabResults, scrapeKeywords, ctrlC},
		{"q outside a text field", TabScrape, scrapeSources, q},
		{"q on logs", TabLogs, scrapeKeywords, q},
		{"q on results", TabResults, scrapeKeywords, q},
	} {
		m := newTestModel()
		m.tab = tc.tab
		m.scrape.focusIndex = tc.focus
		m.scrape.updateFocus()

		_, cmd := m.Update(tc.key)
		if cmd == nil {
			t.Errorf("%s: did not quit", tc.name)
			continue
		}
		if _, ok := cmd().(tea.QuitMsg); !ok {
			t.Errorf("%s: did not quit", tc.name)
		}
	}
}

func TestTabNavigation_TabKey(t *testing.T) {
	m := newTestModel()
	m.tab = TabScrape

	updated, _ := m.Update(tea.KeyMsg{Type: tea.KeyTab})
	if updated.(Model).tab != TabLogs {
		t.Errorf("tab key from Scrape: expected TabLogs")
	}
}

func TestTabNavigation_ShiftTab(t *testing.T) {
	m := newTestModel()
	m.tab = TabLogs

	updated, _ := m.Update(tea.KeyMsg{Type: tea.KeyShiftTab})
	if updated.(Model).tab != TabScrape {
		t.Errorf("shift+tab from Logs: expected TabScrape")
	}
}

func TestLogEventsMsg_ScrapingTrue(t *testing.T) {
	m := newTestModel()
	updated, _ := m.Update(LogEventsMsg{Events: []api.SSEEvent{{Type: "status", IsScraping: true}}})
	if !updated.(Model).scrape.status.active {
		t.Errorf("expected isScraping=true after status event with IsScraping=true")
	}
}

func press(m Model, key tea.KeyMsg) (Model, tea.Cmd) {
	updated, cmd := m.Update(key)
	return updated.(Model), cmd
}

func pressRune(m Model, key rune) (Model, tea.Cmd) {
	return press(m, tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{key}})
}

func deliverLatestFirst(m Model, cmd tea.Cmd) Model {
	if cmd == nil {
		return m
	}
	msg := cmd()
	if batch, ok := msg.(tea.BatchMsg); ok {
		for _, queued := range slices.Backward(batch) {
			m = deliverLatestFirst(m, queued)
		}
		return m
	}
	updated, next := m.Update(msg)
	return deliverLatestFirst(updated.(Model), next)
}

func openResults(client api.APIClient) Model {
	m := New(client)
	updated, _ := m.Update(tea.WindowSizeMsg{Width: 120, Height: 40})
	m, cmd := press(updated.(Model), tea.KeyMsg{Type: tea.KeyShiftTab})
	return deliverLatestFirst(m, cmd)
}

func TestResultsShowTheListWhateverOrderARefreshReports(t *testing.T) {
	m := openResults(&mockClient{listResultsOut: listedRuns("a.json").rows})

	if m.results.loading || !strings.Contains(m.View(), "a.json") {
		t.Errorf("expected the loaded list, got:\n%s", m.View())
	}
}

func TestResultsKeepAnOutcomeThatArrivesOnAnotherTab(t *testing.T) {
	enter := tea.KeyMsg{Type: tea.KeyEnter}
	export := tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("x")}
	askDelete := tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("d")}
	confirm := tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("y")}
	for _, tc := range []struct {
		name   string
		client mockClient
		keys   []tea.KeyMsg
		want   string
	}{
		{"export done", mockClient{exportPath: "results-export.zip"}, []tea.KeyMsg{export}, "Exported to: results-export.zip"},
		{"failed delete", mockClient{deleteErr: errors.New("disk is read-only")}, []tea.KeyMsg{askDelete, confirm}, "disk is read-only"},
		{"loaded run", mockClient{getResultOut: sourcedResult()}, []tea.KeyMsg{enter}, "RESULT FILE"},
	} {
		for _, away := range []Tab{TabScrape, TabLogs} {
			tc.client.listResultsOut = listedRuns("a.json").rows
			m := openResults(&tc.client)
			var action tea.Cmd
			for _, key := range tc.keys {
				m, action = press(m, key)
			}

			m.tab = away
			m = deliverLatestFirst(m, action)
			m.tab = TabLogs
			m, refresh := press(m, tea.KeyMsg{Type: tea.KeyTab})
			m = deliverLatestFirst(m, refresh)

			if !strings.Contains(m.View(), tc.want) || !strings.Contains(m.View(), "a.json") {
				t.Errorf("%s on tab %d: expected %q and a.json, got:\n%s", tc.name, away, tc.want, m.View())
			}
		}
	}
}

func TestResultsDropADeletedRunWhileOnAnotherTab(t *testing.T) {
	client := &mockClient{listResultsOut: listedRuns("a.json", "b.json").rows}
	m := openResults(client)
	m, _ = pressRune(m, 'd')
	m, action := pressRune(m, 'y')

	m.tab = TabLogs
	client.listResultsOut = listedRuns("b.json").rows
	m = deliverLatestFirst(m, action)

	if len(m.results.rows) != 1 || m.results.deletingFilename != "" {
		t.Errorf("expected only b.json and no pending delete, got %v deleting %q", m.results.rows, m.results.deletingFilename)
	}
}

func TestAnActionFailingMidRefreshLeavesTheRefreshRunning(t *testing.T) {
	m := openResults(&mockClient{listResultsOut: listedRuns("a.json").rows, deleteErr: errors.New("disk is read-only")})
	m, _ = pressRune(m, 'd')
	m, action := pressRune(m, 'y')
	m.results.Refresh()

	m = deliverLatestFirst(m, action)

	if !m.results.loading {
		t.Error("expected the refresh to still be loading")
	}
}

func TestARefreshLeavesAPendingDeleteOnScreen(t *testing.T) {
	m := openResults(&mockClient{listResultsOut: listedRuns("a.json").rows})
	m, _ = pressRune(m, 'd')
	m, _ = pressRune(m, 'y')

	m = deliverLatestFirst(m, m.results.Refresh())

	if !strings.Contains(m.View(), "Deleting a.json...") {
		t.Errorf("expected the pending delete, got:\n%s", m.View())
	}
}

func TestAKeyClearsTheLastOutcomeWhileARefreshRuns(t *testing.T) {
	m := openResults(&mockClient{listResultsOut: listedRuns("a.json").rows, exportPath: "results-export.zip"})
	m, action := pressRune(m, 'x')
	m = deliverLatestFirst(m, action)
	refresh := m.results.Refresh()

	m, _ = press(m, tea.KeyMsg{Type: tea.KeyDown})
	m = deliverLatestFirst(m, refresh)

	if strings.Contains(m.View(), "Exported to") {
		t.Errorf("expected the export message gone, got:\n%s", m.View())
	}
}

func TestResultsClearAListErrorOnceTheListLoads(t *testing.T) {
	client := &mockClient{listResultsErr: errors.New("connection refused")}
	m := openResults(client)
	if !strings.Contains(m.View(), "connection refused") {
		t.Fatalf("expected the list error, got:\n%s", m.View())
	}

	client.listResultsErr = nil
	client.listResultsOut = listedRuns("a.json").rows
	m = deliverLatestFirst(m, m.results.Refresh())

	if strings.Contains(m.View(), "connection refused") || !strings.Contains(m.View(), "a.json") {
		t.Errorf("expected the list without the old error, got:\n%s", m.View())
	}
}
