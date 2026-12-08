package model

import (
	"fmt"
	"strings"

	"github.com/charmbracelet/bubbles/viewport"
	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"

	"github.com/zytact/is-dl-tui/api"
	"github.com/zytact/is-dl-tui/ui"
)

// The console holds this many lines. A long scrape streams far more than a
// reader will ever scroll back through, and every one of them is re-rendered
// on each new message.
const maxLogLines = 2000

type scrapeStatus struct {
	active bool
}

type LogsModel struct {
	width        int
	height       int
	viewport     viewport.Model
	status       *scrapeStatus
	lastKeywords string
	lines        []string
}

func NewLogs(status *scrapeStatus) *LogsModel {
	vp := viewport.New(0, 0)
	vp.YPosition = 0
	return &LogsModel{
		viewport: vp,
		status:   status,
	}
}

func (l *LogsModel) SetSize(width, height int) {
	l.width = width
	l.height = height
	l.viewport.Width = max(0, width-4)
	l.viewport.Height = max(0, height-8)
}

func (l *LogsModel) SetContext(keywords, location string) {
	if location != "" {
		l.lastKeywords = fmt.Sprintf("%s @ %s", keywords, location)
	} else {
		l.lastKeywords = keywords
	}
}

// ApplyEvents rebuilds the console once for the whole batch. A burst of log
// lines is one join and one viewport reset, not one of each per line.
func (l *LogsModel) ApplyEvents(events []api.SSEEvent) {
	logged := false

	for _, evt := range events {
		switch evt.Type {
		case api.EventConnected:
			l.lines = l.lines[:0]
			logged = true
		case api.EventStatus:
			l.status.active = evt.IsScraping
		case api.EventLog:
			l.lines = append(l.lines, evt.Message)
			logged = true
		}
	}

	if !logged {
		return
	}
	if len(l.lines) > maxLogLines {
		l.lines = append(l.lines[:0], l.lines[len(l.lines)-maxLogLines:]...)
	}
	l.viewport.SetContent(strings.Join(l.lines, "\n"))
	l.viewport.GotoBottom()
}

func (l *LogsModel) Update(msg tea.Msg) (*LogsModel, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.KeyMsg:
		switch msg.String() {
		case "c":
			l.lines = nil
			l.viewport.SetContent("")
			return l, nil
		case "G":
			l.viewport.GotoBottom()
			return l, nil
		}
	}
	var cmd tea.Cmd
	l.viewport, cmd = l.viewport.Update(msg)
	return l, cmd
}

func (l *LogsModel) View() string {
	statusText := "IDLE"
	statusStyle := ui.StatusIdle
	if l.status.active {
		statusText = "ACTIVE SCAN"
		statusStyle = ui.StatusActive
	}
	statusLine := statusStyle.Render("* " + statusText)
	if strings.TrimSpace(l.lastKeywords) != "" {
		statusLine = statusLine + "  " + ui.HelpText.Render(l.lastKeywords)
	}

	statusPanel := ui.Panel.Render(ui.PanelTitle.Render("STATUS") + "\n" + statusLine)
	consolePanel := ui.Panel.Render(ui.PanelTitle.Render("CONSOLE") + "\n" + l.viewport.View())

	return lipgloss.JoinVertical(lipgloss.Left, statusPanel, consolePanel)
}
