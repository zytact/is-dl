package model

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/charmbracelet/bubbles/textinput"
	"github.com/charmbracelet/bubbles/viewport"
	tea "github.com/charmbracelet/bubbletea"

	"github.com/zytact/is-dl-tui/api"
	"github.com/zytact/is-dl-tui/ui"
)

type ScrapeModel struct {
	client api.APIClient
	width  int
	height int

	focusIndex int
	inputs     []textinput.Model

	viewport viewport.Model

	groups  map[int]*checkboxes
	choices map[int]*choice
	// On or off per toggle field, keyed by its field id.
	toggles map[int]bool
	status  *scrapeStatus

	inlineError string

	// Line positions from the last render, used to keep the focused field visible.
	fieldLines   map[int]int
	contentLines int
}

const (
	scrapeKeywords = iota
	scrapeLocation
	scrapeLimit
	scrapeSources
	scrapeUnstopOpportunity
	scrapeUnstopRoles
	scrapeYcombinatorRoles
	scrapeYcombinatorExperience
	scrapeWellfoundRoles
	scrapeWellfoundExperience
	scrapeExperience
	scrapeJobType
	scrapePostedWithin
	scrapeRemoteOnly
	scrapeHeadless
	scrapeExcludeSeen
	scrapeExcludeApplied
	scrapeExcludeUnpaid
	scrapeYcombinatorSkipUsOnly
	scrapeStartButton
)

var toggleLabels = []struct {
	field int
	label string
}{
	{scrapeRemoteOnly, "Remote Only"},
	{scrapeHeadless, "Headless"},
	{scrapeExcludeSeen, "Skip Seen"},
	{scrapeExcludeApplied, "Skip Applied"},
	{scrapeExcludeUnpaid, "Skip Unpaid"},
	{scrapeYcombinatorSkipUsOnly, "YC Skip US-only"},
}

type checkboxes struct {
	options  []string
	selected map[int]bool
	cursor   int
}

func newCheckboxes(options []string, selected ...int) *checkboxes {
	group := &checkboxes{options: options, selected: map[int]bool{}}
	for _, i := range selected {
		group.selected[i] = true
	}
	return group
}

func (c *checkboxes) chosen() []string {
	out := []string{}
	for i, label := range c.options {
		if c.selected[i] {
			out = append(out, label)
		}
	}
	return out
}

type choice struct {
	options []string
	index   int
}

func (c *choice) value() string {
	return c.options[c.index]
}

// The first option is "Any", the rest are years. Every board's ceiling shares them.
var maxExperienceOptions = []string{"Any", "0", "1", "3", "5"}

func NewScrape(client api.APIClient, status *scrapeStatus) *ScrapeModel {
	inputs := make([]textinput.Model, 3)

	keywords := textinput.New()
	keywords.Placeholder = "e.g. Software Engineer Intern"
	keywords.Focus()

	location := textinput.New()
	location.Placeholder = "e.g. San Francisco, CA"

	limit := textinput.New()
	limit.Placeholder = "50"
	limit.SetValue("50")

	inputs[scrapeKeywords] = keywords
	inputs[scrapeLocation] = location
	inputs[scrapeLimit] = limit

	model := &ScrapeModel{
		client: client,
		inputs: inputs,
		status: status,
		groups: map[int]*checkboxes{
			scrapeSources: newCheckboxes([]string{"linkedin", "unstop", "ycombinator", "wellfound"}, 0, 1, 2, 3),
			scrapeUnstopRoles: newCheckboxes([]string{
				"software-development",
				"frontend-development",
				"full-stack-development",
				"backend-development",
			}, 0),
			scrapeYcombinatorRoles: newCheckboxes([]string{
				"software-engineer",
				"designer",
				"product-manager",
				"science",
				"sales-manager",
				"marketing",
				"support",
				"operations",
				"recruiting-hr",
			}, 0),
			scrapeWellfoundRoles: newCheckboxes([]string{
				"software-engineer",
				"full-stack-engineer",
				"frontend-engineer",
				"backend-engineer",
				"mobile-engineer",
				"devops-engineer",
				"machine-learning-engineer",
				"data-scientist",
				"product-designer",
				"product-manager",
			}, 0),
			scrapeExperience: newCheckboxes([]string{"Internship", "Entry level", "Associate", "Mid-Senior level", "Director"}),
			scrapeJobType:    newCheckboxes([]string{"Full-time", "Part-time", "Internship"}),
		},
		choices: map[int]*choice{
			scrapeUnstopOpportunity:     {options: []string{"jobs", "internships", "hackathons", "competitions"}},
			scrapeYcombinatorExperience: {options: maxExperienceOptions},
			scrapeWellfoundExperience:   {options: maxExperienceOptions},
			scrapePostedWithin:          {options: []string{"Any Time", "Past 24 hours", "Past week", "Past month"}},
		},
		toggles:    map[int]bool{scrapeHeadless: true},
		fieldLines: map[int]int{},
	}
	model.viewport = viewport.New(0, 0)
	return model
}

func (s *ScrapeModel) SetSize(width, height int) {
	s.width = width
	s.height = height

	s.viewport.Height = max(height-3-2, 1)
}

func (s *ScrapeModel) sourceEnabled(source string) bool {
	sources := s.groups[scrapeSources]
	for i, name := range sources.options {
		if name == source && sources.selected[i] {
			return true
		}
	}
	return false
}

func (s *ScrapeModel) unstopEnabled() bool {
	return s.sourceEnabled("unstop")
}

func (s *ScrapeModel) ycombinatorEnabled() bool {
	return s.sourceEnabled("ycombinator")
}

// Nil for "Any". The options are fixed digits, so the conversion cannot fail.
func (s *ScrapeModel) maxExperience(field int) *int {
	ceiling := s.choices[field]
	if ceiling.index == 0 {
		return nil
	}
	years, _ := strconv.Atoi(ceiling.value())
	return &years
}

func (s *ScrapeModel) wellfoundEnabled() bool {
	return s.sourceEnabled("wellfound")
}

// A source's own fields only exist while it is one of the selected sources.
func (s *ScrapeModel) visibleFields() []int {
	fields := []int{scrapeKeywords, scrapeLocation, scrapeLimit, scrapeSources}
	if s.unstopEnabled() {
		fields = append(fields, scrapeUnstopOpportunity, scrapeUnstopRoles)
	}
	if s.ycombinatorEnabled() {
		fields = append(fields, scrapeYcombinatorRoles, scrapeYcombinatorExperience)
	}
	if s.wellfoundEnabled() {
		fields = append(fields, scrapeWellfoundRoles, scrapeWellfoundExperience)
	}
	fields = append(fields,
		scrapeExperience,
		scrapeJobType,
		scrapePostedWithin,
		scrapeRemoteOnly,
		scrapeHeadless,
		scrapeExcludeSeen,
		scrapeExcludeApplied,
		scrapeExcludeUnpaid,
	)
	if s.ycombinatorEnabled() {
		fields = append(fields, scrapeYcombinatorSkipUsOnly)
	}
	return append(fields, scrapeStartButton)
}

func (s *ScrapeModel) textFieldFocused() bool {
	return s.focusIndex < len(s.inputs)
}

func (s *ScrapeModel) moveFocus(delta int, wrap bool) {
	fields := s.visibleFields()
	current := 0
	for i, field := range fields {
		if field == s.focusIndex {
			current = i
		}
	}
	next := current + delta
	if wrap {
		next = (next + len(fields)) % len(fields)
	} else if next < 0 || next >= len(fields) {
		return
	}
	s.focusIndex = fields[next]
	s.updateFocus()
}

func (s *ScrapeModel) Update(msg tea.Msg) (*ScrapeModel, tea.Cmd) {
	s.inlineError = ""

	switch msg := msg.(type) {
	case tea.KeyMsg:
		switch msg.String() {
		case "tab":
			s.moveFocus(1, true)
			return s, nil
		case "shift+tab":
			s.moveFocus(-1, true)
			return s, nil
		case "up":
			if group := s.groups[s.focusIndex]; group != nil && group.cursor > 0 {
				group.cursor--
				s.ensureFocusVisible()
				return s, nil
			}
			s.moveFocus(-1, false)
			return s, nil
		case "down":
			if group := s.groups[s.focusIndex]; group != nil && group.cursor < len(group.options)-1 {
				group.cursor++
				s.ensureFocusVisible()
				return s, nil
			}
			s.moveFocus(1, false)
			return s, nil
		case "pgup", "pgdown":
			var cmd tea.Cmd
			s.viewport, cmd = s.viewport.Update(msg)
			return s, cmd
		case " ":
			for _, t := range toggleLabels {
				if s.focusIndex == t.field {
					s.toggles[t.field] = !s.toggles[t.field]
					return s, nil
				}
			}
			if group := s.groups[s.focusIndex]; group != nil {
				group.selected[group.cursor] = !group.selected[group.cursor]
				return s, nil
			}
		case "left", "right":
			if c := s.choices[s.focusIndex]; c != nil {
				delta := 1
				if msg.String() == "left" {
					delta = len(c.options) - 1
				}
				c.index = (c.index + delta) % len(c.options)
				return s, nil
			}
		case "enter":
			if s.focusIndex == scrapeStartButton {
				if s.status.active {
					return s, s.abortCmd()
				}
				return s, s.startCmd()
			}
		}
	}

	cmd := s.updateInputs(msg)
	return s, cmd
}

func (s *ScrapeModel) updateInputs(msg tea.Msg) tea.Cmd {
	var cmds []tea.Cmd
	for i := 0; i < len(s.inputs); i++ {
		if i == s.focusIndex {
			var cmd tea.Cmd
			s.inputs[i], cmd = s.inputs[i].Update(msg)
			if cmd != nil {
				cmds = append(cmds, cmd)
			}
		}
	}
	return tea.Batch(cmds...)
}

func (s *ScrapeModel) updateFocus() {
	for i := 0; i < len(s.inputs); i++ {
		if i == s.focusIndex {
			s.inputs[i].Focus()
		} else {
			s.inputs[i].Blur()
		}
	}
	s.ensureFocusVisible()
}

func (s *ScrapeModel) startCmd() tea.Cmd {
	keywords := strings.TrimSpace(s.inputs[scrapeKeywords].Value())
	if keywords == "" {
		s.inlineError = "keywords are required"
		return nil
	}
	sources := s.groups[scrapeSources].chosen()
	if len(sources) == 0 {
		s.inlineError = "select at least one source"
		return nil
	}
	limitVal := strings.TrimSpace(s.inputs[scrapeLimit].Value())
	limit := 50
	if limitVal != "" {
		parsed, err := strconv.Atoi(limitVal)
		if err != nil || parsed < 1 {
			s.inlineError = "limit must be >= 1"
			return nil
		}
		limit = parsed
	}
	options := api.ScrapeOptions{
		Keywords:        keywords,
		Location:        strings.TrimSpace(s.inputs[scrapeLocation].Value()),
		Limit:           limit,
		ExperienceLevel: strings.Join(s.groups[scrapeExperience].chosen(), ", "),
		JobType:         strings.Join(s.groups[scrapeJobType].chosen(), ", "),
		RemoteOnly:      s.toggles[scrapeRemoteOnly],
		Headless:        s.toggles[scrapeHeadless],
		ExcludeSeen:     s.toggles[scrapeExcludeSeen],
		ExcludeApplied:  s.toggles[scrapeExcludeApplied],
		ExcludeUnpaid:   s.toggles[scrapeExcludeUnpaid],
		Sources:         strings.Join(sources, ","),
	}
	if s.ycombinatorEnabled() {
		roles := s.groups[scrapeYcombinatorRoles].chosen()
		if len(roles) == 0 {
			s.inlineError = "select at least one Y Combinator role"
			return nil
		}
		options.YcombinatorRoles = strings.Join(roles, ",")
		options.YcombinatorSkipUsOnly = s.toggles[scrapeYcombinatorSkipUsOnly]
		options.YcombinatorMaxExperience = s.maxExperience(scrapeYcombinatorExperience)
	}
	if s.wellfoundEnabled() {
		roles := s.groups[scrapeWellfoundRoles].chosen()
		if len(roles) == 0 {
			s.inlineError = "select at least one Wellfound role"
			return nil
		}
		options.WellfoundRoles = strings.Join(roles, ",")
		options.WellfoundMaxExperience = s.maxExperience(scrapeWellfoundExperience)
	}
	if s.unstopEnabled() {
		options.UnstopOpportunity = s.choices[scrapeUnstopOpportunity].value()
		options.UnstopRoles = strings.Join(s.groups[scrapeUnstopRoles].chosen(), ",")
	}
	if posted := s.choices[scrapePostedWithin]; posted.index > 0 {
		options.PostedWithin = posted.value()
	}

	return func() tea.Msg {
		if err := s.client.StartScrape(options); err != nil {
			return ErrMsg{Err: err}
		}
		return StartScrapeMsg{Keywords: options.Keywords, Location: options.Location}
	}
}

func (s *ScrapeModel) abortCmd() tea.Cmd {
	return func() tea.Msg {
		if err := s.client.AbortScrape(); err != nil {
			return ErrMsg{Err: err}
		}
		return nil
	}
}

// Accumulates the form and records where each field landed, so the viewport can
// scroll to the focused one without a second copy of the layout arithmetic.
type formBuilder struct {
	b     strings.Builder
	lines int
	at    map[int]int
}

func (f *formBuilder) write(text string) {
	f.b.WriteString(text)
	f.lines += strings.Count(text, "\n")
}

func (f *formBuilder) field(id int, text string) {
	f.at[id] = f.lines
	f.write(text)
}

func (f *formBuilder) group(id int, title string, group *checkboxes, focused bool) {
	f.at[id] = f.lines + 1 + group.cursor // the title takes the first line
	f.write(checkboxGroup(title, group, focused))
}

func (f *formBuilder) choice(id int, label string, c *choice, focused bool) {
	f.field(id, cycleRow(label, c.value(), focused))
}

func (s *ScrapeModel) View() string {
	f := &formBuilder{at: map[int]int{}}
	f.write(ui.PanelTitle.Render("SCRAPE") + "\n\n")

	f.field(scrapeKeywords, fieldRow("Keywords", s.inputs[scrapeKeywords].View(), s.focusIndex == scrapeKeywords))
	f.field(scrapeLocation, fieldRow("Location", s.inputs[scrapeLocation].View(), s.focusIndex == scrapeLocation))
	f.field(scrapeLimit, fieldRow("Limit", s.inputs[scrapeLimit].View(), s.focusIndex == scrapeLimit))
	f.write("\n")

	checkboxesAt := func(id int, title string) {
		f.group(id, title, s.groups[id], s.focusIndex == id)
	}
	choiceAt := func(id int, label string) {
		f.choice(id, label, s.choices[id], s.focusIndex == id)
	}

	checkboxesAt(scrapeSources, "Sources")
	if s.unstopEnabled() {
		choiceAt(scrapeUnstopOpportunity, "Unstop Opportunity")
		checkboxesAt(scrapeUnstopRoles, "Unstop Roles")
	}
	if s.ycombinatorEnabled() {
		checkboxesAt(scrapeYcombinatorRoles, "YC Roles")
		choiceAt(scrapeYcombinatorExperience, "YC Max Experience")
	}
	if s.wellfoundEnabled() {
		checkboxesAt(scrapeWellfoundRoles, "Wellfound Roles")
		choiceAt(scrapeWellfoundExperience, "Wellfound Max Experience")
	}
	f.write("\n")

	checkboxesAt(scrapeExperience, "Experience Level")
	checkboxesAt(scrapeJobType, "Job Type")
	f.write("\n")

	choiceAt(scrapePostedWithin, "Posted Within")
	for _, t := range toggleLabels {
		if t.field == scrapeYcombinatorSkipUsOnly && !s.ycombinatorEnabled() {
			continue
		}
		f.field(t.field, toggleRow(t.label, s.toggles[t.field], s.focusIndex == t.field))
	}
	f.write("\n")

	if s.inlineError != "" {
		f.write(ui.ErrorText.Render(s.inlineError) + "\n")
	}

	label := "[ START SCAN ]"
	btnStyle := ui.ButtonActive
	if s.status.active {
		label = "[ ABORT ]"
		btnStyle = ui.ButtonAbort
	}
	f.at[scrapeStartButton] = f.lines
	if s.focusIndex == scrapeStartButton {
		f.write(btnStyle.Render(label))
	} else {
		f.write(ui.HelpText.Render(label))
	}

	s.fieldLines = f.at
	s.contentLines = f.lines + 1

	s.viewport.SetContent(f.b.String())
	panelHeight := max(s.height-3, 0)
	panelWidth := min(55, s.width)
	s.viewport.Width = panelWidth - 4
	return ui.Panel.Width(panelWidth).Height(panelHeight).Render(s.viewport.View())
}

func (s *ScrapeModel) ensureFocusVisible() {
	if s.viewport.Height <= 0 {
		return
	}
	target, ok := s.fieldLines[s.focusIndex]
	if !ok {
		return
	}
	offset := s.viewport.YOffset
	if target < offset {
		offset = target
	} else if target >= offset+s.viewport.Height {
		offset = target - s.viewport.Height + 1
	}
	if offset < 0 {
		offset = 0
	}
	maxOffset := 0
	if s.contentLines > s.viewport.Height {
		maxOffset = s.contentLines - s.viewport.Height
	}
	if offset > maxOffset {
		offset = maxOffset
	}
	s.viewport.SetYOffset(offset)
}

func fieldRow(label, input string, focused bool) string {
	prefix := "  "
	if focused {
		prefix = "> "
	}
	return fmt.Sprintf("%s%s: %s\n", prefix, label, input)
}

func checkboxGroup(title string, group *checkboxes, focused bool) string {
	var b strings.Builder
	focusPrefix := "  "
	if focused {
		focusPrefix = "> "
	}
	fmt.Fprintf(&b, "%s%s:\n", focusPrefix, title)
	for i, label := range group.options {
		mark := "[ ]"
		if group.selected[i] {
			mark = "[x]"
		}
		cursor := "  "
		if focused && i == group.cursor {
			cursor = "> "
		}
		fmt.Fprintf(&b, " %s%s %s\n", cursor, mark, label)
	}
	return b.String()
}

func cycleRow(label, value string, focused bool) string {
	prefix := "  "
	if focused {
		prefix = "> "
	}
	return fmt.Sprintf("%s%s: %s (<-/->)\n", prefix, label, value)
}

func toggleRow(label string, on bool, focused bool) string {
	prefix := "  "
	if focused {
		prefix = "> "
	}
	state := "off"
	if on {
		state = "on"
	}
	return fmt.Sprintf("%s%s: %s (space)\n", prefix, label, state)
}
