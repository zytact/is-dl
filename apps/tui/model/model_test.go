package model

import (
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
