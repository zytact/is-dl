package model

import (
	"fmt"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/charmbracelet/bubbles/table"
	"github.com/charmbracelet/bubbles/viewport"
	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"

	"github.com/zytact/is-dl-tui/api"
	"github.com/zytact/is-dl-tui/ui"
)

type resultsView int

const (
	runListView resultsView = iota
	runView
	runConfirmDeleteView
	jobView
)

type ResultsModel struct {
	client api.APIClient
	width  int
	height int

	table table.Model
	rows  []api.ResultMeta

	view           resultsView
	detailResult   *api.ResultFile
	detailTable    table.Model
	detailViewport viewport.Model
	detailFilename string

	// Empty means every source. Jobs are always read through visibleJobs.
	sourceFilter string
	visibleJobs  []api.JobListing

	jobDetailViewport viewport.Model

	loading               bool
	loaded                bool
	deletingFilename      string
	confirmDeleteFilename string
	deleteCursor          int
	selectedJobIndex      int

	lastExportPath string
	lastError      string

	runs runCache
}

const runCacheLimit = 16

type runCache struct {
	byFilename map[string]*api.ResultFile
	order      []string
}

func (c *runCache) get(filename string) (*api.ResultFile, bool) {
	result, ok := c.byFilename[filename]
	if ok {
		c.order = append(slices.DeleteFunc(c.order, func(name string) bool { return name == filename }), filename)
	}
	return result, ok
}

func (c *runCache) put(filename string, result *api.ResultFile) {
	if c.byFilename == nil {
		c.byFilename = map[string]*api.ResultFile{}
	}
	c.remove(filename)
	c.byFilename[filename] = result
	c.order = append(c.order, filename)
	for len(c.order) > runCacheLimit {
		delete(c.byFilename, c.order[0])
		c.order = c.order[1:]
	}
}

func (c *runCache) remove(filename string) {
	delete(c.byFilename, filename)
	c.order = slices.DeleteFunc(c.order, func(name string) bool { return name == filename })
}

func (c *runCache) retain(rows []api.ResultMeta) {
	listed := make(map[string]bool, len(rows))
	for _, row := range rows {
		listed[row.Filename] = true
	}
	for _, filename := range slices.Clone(c.order) {
		if !listed[filename] {
			c.remove(filename)
		}
	}
}

func NewResults(client api.APIClient) *ResultsModel {
	t := table.New(
		table.WithColumns([]table.Column{
			{Title: "ID", Width: 4},
			{Title: "Query", Width: 24},
			{Title: "Jobs", Width: 5},
			{Title: "Location", Width: 12},
			{Title: "Scraped", Width: 12},
			{Title: "Filename", Width: 20},
		}),
		table.WithFocused(true),
	)
	t.SetStyles(ui.TableStyles())
	dv := viewport.New(0, 0)
	dv.SetContent("Select a job to inspect details.")
	return &ResultsModel{
		client:         client,
		table:          t,
		detailViewport: dv,
		deleteCursor:   -1,
	}
}

func (r *ResultsModel) Refresh() tea.Cmd {
	return tea.Batch(r.loadingCmd(), r.refreshCmd())
}

func (r *ResultsModel) inRun() bool {
	return r.view != runListView
}

func (r *ResultsModel) SetSize(width, height int) {
	r.width = width
	r.height = height
	innerW := r.innerWidth()
	innerH := r.innerHeight()
	r.table.SetHeight(max(innerH-3, 1)) // header (2) + footer (1)
	r.table.SetColumns(buildListColumns(innerW))
	if r.inRun() {
		jobsH, descH := r.detailHeights()
		r.detailTable.SetHeight(jobsH)
		r.detailViewport.Width = innerW
		r.detailViewport.Height = descH
		r.detailTable.SetColumns(buildDetailColumns(innerW))
	}
	if r.view == jobView {
		r.jobDetailViewport.Width = innerW
		r.showJob(r.selectedJobIndex)
	}
}

func (r *ResultsModel) showJob(index int) {
	r.selectedJobIndex = index
	r.jobDetailViewport.Height = max(r.innerHeight()-4, 2)
	r.jobDetailViewport.SetContent(buildFullJobDetail(r.visibleJobs, index, r.innerWidth()))
}

// The job table and the description share whatever the header leaves behind.
func (r *ResultsModel) detailHeights() (jobs int, description int) {
	chrome := 6 // header block, two section titles and the footer
	if r.detailResult != nil && skippedSources(r.detailResult.Meta) != "" {
		chrome++
	}
	available := r.innerHeight() - chrome
	jobs = max(available/2, 2)
	return jobs, max(available-jobs, 2)
}

func jobsFilterNote(r *ResultsModel) string {
	if r.sourceFilter == "" {
		return ""
	}
	return ui.MetaText.Render("  " + r.sourceFilter + " only")
}

// The sources that actually returned jobs, in merge order.
func (r *ResultsModel) sourceOptions() []string {
	if r.detailResult == nil {
		return nil
	}
	seen := map[string]bool{}
	out := []string{}
	for _, job := range r.detailResult.Jobs {
		if job.Source != "" && !seen[job.Source] {
			seen[job.Source] = true
			out = append(out, job.Source)
		}
	}
	return out
}

// Rebuilds the job table for the current source filter and resets the cursor.
func (r *ResultsModel) applySourceFilter() {
	r.visibleJobs = nil
	if r.detailResult == nil {
		return
	}
	for _, job := range r.detailResult.Jobs {
		if r.sourceFilter == "" || job.Source == r.sourceFilter {
			r.visibleJobs = append(r.visibleJobs, job)
		}
	}
	innerW := r.innerWidth()
	r.detailTable = buildJobsTable(r.visibleJobs, innerW)
	r.describeJob(0)
}

func (r *ResultsModel) cycleSourceFilter() {
	options := append([]string{""}, r.sourceOptions()...)
	if len(options) < 3 {
		return
	}
	next := 0
	for i, option := range options {
		if option == r.sourceFilter {
			next = (i + 1) % len(options)
		}
	}
	r.sourceFilter = options[next]
	r.applySourceFilter()
}

func (r *ResultsModel) Update(msg tea.Msg) (*ResultsModel, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.KeyMsg:
		if !r.loading {
			r.lastError = ""
			r.lastExportPath = ""
		}
		switch msg.String() {
		case "r":
			return r, r.Refresh()
		case "d":
			if r.inRun() {
				if r.detailFilename != "" {
					r.view = runConfirmDeleteView
				}
				return r, nil
			}
			filename := r.currentListFilename()
			if filename != "" {
				r.confirmDeleteFilename = filename
			}
			return r, nil
		case "y":
			if r.view == runConfirmDeleteView {
				filename := r.detailFilename
				r.view = runView
				r.deletingFilename = filename
				r.deleteCursor = r.table.Cursor()
				return r, r.deleteFilenameCmd(filename)
			}
			if r.confirmDeleteFilename != "" {
				filename := r.confirmDeleteFilename
				r.confirmDeleteFilename = ""
				r.deletingFilename = filename
				r.deleteCursor = r.table.Cursor()
				return r, r.deleteFilenameCmd(filename)
			}
		case "n", "esc", "b":
			if r.view == runConfirmDeleteView {
				r.view = runView
				return r, nil
			}
			if r.confirmDeleteFilename != "" {
				r.confirmDeleteFilename = ""
				return r, nil
			}
			if r.view == jobView {
				r.view = runView
				r.detailTable.SetCursor(r.selectedJobIndex)
				r.describeJob(r.selectedJobIndex)
				return r, nil
			}
			if r.inRun() {
				r.view = runListView
				r.detailResult = nil
				return r, nil
			}
		case "s":
			if r.view == runView || r.view == runConfirmDeleteView {
				r.cycleSourceFilter()
				return r, nil
			}
		case "x":
			if !r.inRun() {
				return r, r.exportCmd()
			}
		case "enter":
			if r.view == jobView {
				return r, nil
			}
			if r.inRun() {
				return r, r.openJobDetailCmd()
			}
			if r.confirmDeleteFilename != "" {
				return r, nil
			}
			return r, r.openDetailCmd()
		case "o":
			if r.view == jobView {
				return r, r.openURLCmd(r.selectedJobIndex)
			}
			if r.inRun() {
				return r, r.openURLCmd(r.detailTable.Cursor())
			}
		case "up", "down":
			if r.view == jobView {
				var cmd tea.Cmd
				r.jobDetailViewport, cmd = r.jobDetailViewport.Update(msg)
				return r, cmd
			}
			if r.inRun() {
				return r, r.updateJobsTable(msg)
			}
		case "left", "h", "right", "l":
			if r.view == jobView && r.detailResult != nil {
				step := 1
				if msg.String() == "left" || msg.String() == "h" {
					step = -1
				}
				r.showJob(min(max(r.selectedJobIndex+step, 0), len(r.visibleJobs)-1))
				r.jobDetailViewport.GotoTop()
				return r, nil
			}
		}
	case resultsLoadingMsg:
		r.loading = true
		r.lastError = ""
		r.lastExportPath = ""
		return r, nil
	case resultsListMsg:
		r.rows = msg.rows
		r.runs.retain(msg.rows)
		r.loading = false
		r.loaded = true
		r.confirmDeleteFilename = ""
		r.deletingFilename = ""
		innerW := r.innerWidth()
		r.table.SetColumns(buildListColumns(innerW))
		r.table.SetRows(buildResultRows(msg.rows, innerW))
		if r.deleteCursor == -1 && r.inRun() {
			r.deleteCursor = r.table.Cursor()
		}
		r.applyListCursorAfterRefresh()
		return r, nil
	case resultDetailMsg:
		r.runs.put(msg.filename, msg.result)
		r.view = runView
		r.detailResult = msg.result
		r.detailFilename = msg.filename
		r.sourceFilter = ""
		jobsH, descH := r.detailHeights()
		r.detailViewport = viewport.New(r.innerWidth(), descH)
		r.applySourceFilter()
		r.detailTable.SetHeight(jobsH)
		return r, nil
	case resultsErrMsg:
		r.lastError = msg.err.Error()
		r.loading = false
		r.loaded = true
		r.deletingFilename = ""
		return r, nil
	case resultDeletedMsg:
		r.runs.remove(msg.filename)
		if msg.filename == r.detailFilename {
			r.view = runListView
			r.detailResult = nil
			r.detailFilename = ""
		} else if r.view == runConfirmDeleteView {
			r.view = runView
		}
		r.deletingFilename = ""
		r.confirmDeleteFilename = ""
		return r, r.Refresh()
	case exportDoneMsg:
		r.lastExportPath = msg.path
		return r, nil
	}

	if r.view == jobView {
		var cmd tea.Cmd
		r.jobDetailViewport, cmd = r.jobDetailViewport.Update(msg)
		return r, cmd
	}
	if r.inRun() {
		return r, r.updateJobsTable(msg)
	}
	var cmd tea.Cmd
	r.table, cmd = r.table.Update(msg)
	return r, cmd
}

func (r *ResultsModel) updateJobsTable(msg tea.Msg) tea.Cmd {
	var cmd tea.Cmd
	r.detailTable, cmd = r.detailTable.Update(msg)
	if cursor := r.detailTable.Cursor(); cursor != r.selectedJobIndex {
		r.describeJob(cursor)
	}
	return cmd
}

func (r *ResultsModel) describeJob(index int) {
	r.selectedJobIndex = index
	r.detailViewport.SetContent(buildJobDescription(r.visibleJobs, index))
}

func (r *ResultsModel) View() string {
	panelH := r.panelContentHeight()
	panelW := r.panelContentWidth()

	var content string
	if r.view == jobView && r.detailResult != nil {
		total := len(r.visibleJobs)
		jobNav := fmt.Sprintf("Job %d / %d", r.selectedJobIndex+1, total)
		header := ui.PanelTitle.Render("JOB DETAIL") + "  " + ui.MetaText.Render(jobNav)
		meta := ui.MetaText.Render("File: " + r.detailFilename + "  Query: " + strings.TrimSpace(r.detailResult.Meta.Query))
		footer := ui.HelpText.Render("←/→ prev/next job   ↑/↓ scroll   o open URL   b/esc back")
		content = lipgloss.JoinVertical(lipgloss.Left,
			header,
			meta,
			r.jobDetailViewport.View(),
			footer,
		)
	} else if r.inRun() && r.detailResult != nil {
		footer := ui.HelpText.Render("↑↓ navigate jobs   enter: view job   o: open URL   s: source filter   b/esc: back   d: delete")
		if r.view == runConfirmDeleteView {
			footer = ui.WarningText.Render("Delete " + r.detailFilename + "? y/n")
		}
		if r.deletingFilename != "" {
			footer = ui.MutedText.Render("Deleting " + r.deletingFilename + "...")
		}
		if r.lastError != "" {
			footer = ui.ErrorText.Render(r.lastError)
		}
		content = lipgloss.JoinVertical(lipgloss.Left,
			renderDetailHeader(r),
			ui.PanelTitle.Render("JOBS")+jobsFilterNote(r),
			r.detailTable.View(),
			ui.PanelTitle.Render("DETAILS"),
			r.detailViewport.View(),
			footer,
		)
	} else {
		footer := ui.HelpText.Render("↑↓ navigate   enter: view jobs   d: delete   x: export ZIP   r: refresh")
		if r.confirmDeleteFilename != "" {
			footer = ui.WarningText.Render("Delete " + r.confirmDeleteFilename + "? y/n")
		}
		if r.deletingFilename != "" {
			footer = ui.MutedText.Render("Deleting " + r.deletingFilename + "...")
		}
		if r.lastExportPath != "" {
			footer = ui.SuccessText.Render("Exported to: " + r.lastExportPath)
		}
		if r.lastError != "" {
			footer = ui.ErrorText.Render(r.lastError)
		}
		content = lipgloss.JoinVertical(lipgloss.Left,
			renderListHeader(r),
			renderListBody(r),
			footer,
		)
	}

	return ui.Panel.Width(panelW).Height(panelH).Render(content)
}

func (r *ResultsModel) panelContentWidth() int {
	// ui.Panel adds two border cells and one cell of horizontal padding per side.
	return max(r.width-4, 10)
}

func (r *ResultsModel) panelContentHeight() int {
	// The root view renders a one-line tab header above this panel; the panel
	// border accounts for the other two cells.
	return max(r.height-3, 1)
}

func (r *ResultsModel) innerWidth() int {
	return max(r.panelContentWidth()-4, 6)
}

func (r *ResultsModel) innerHeight() int {
	return max(r.panelContentHeight()-2, 1)
}

type resultsListMsg struct {
	rows []api.ResultMeta
}

type resultDetailMsg struct {
	filename string
	result   *api.ResultFile
}

type resultsErrMsg struct {
	err error
}

type resultsLoadingMsg struct{}

type resultDeletedMsg struct {
	filename string
}

func (r *ResultsModel) refreshCmd() tea.Cmd {
	return func() tea.Msg {
		rows, err := r.client.ListResults()
		if err != nil {
			return resultsErrMsg{err: err}
		}
		return resultsListMsg{rows: rows}
	}
}

func (r *ResultsModel) loadingCmd() tea.Cmd {
	return func() tea.Msg {
		return resultsLoadingMsg{}
	}
}

func (r *ResultsModel) openDetailCmd() tea.Cmd {
	idx := r.table.Cursor()
	if idx < 0 || idx >= len(r.rows) {
		return nil
	}
	filename := r.rows[idx].Filename
	if cached, ok := r.runs.get(filename); ok {
		return func() tea.Msg {
			return resultDetailMsg{filename: filename, result: cached}
		}
	}
	return func() tea.Msg {
		res, err := r.client.GetResult(filename)
		if err != nil {
			return resultsErrMsg{err: err}
		}
		return resultDetailMsg{filename: filename, result: res}
	}
}

func (r *ResultsModel) deleteFilenameCmd(filename string) tea.Cmd {
	return func() tea.Msg {
		if err := r.client.DeleteResult(filename); err != nil {
			return resultsErrMsg{err: err}
		}
		return resultDeletedMsg{filename: filename}
	}
}

func (r *ResultsModel) exportCmd() tea.Cmd {
	return func() tea.Msg {
		cwd, err := os.Getwd()
		if err != nil {
			return resultsErrMsg{err: err}
		}
		path, err := r.client.ExportZIP(cwd)
		if err != nil {
			return resultsErrMsg{err: err}
		}
		return exportDoneMsg{path: path}
	}
}

type exportDoneMsg struct {
	path string
}

func (r *ResultsModel) openURLCmd(idx int) tea.Cmd {
	if r.detailResult == nil {
		return nil
	}
	if idx < 0 || idx >= len(r.visibleJobs) {
		return nil
	}
	url := r.visibleJobs[idx].JobURL
	if strings.TrimSpace(url) == "" {
		return func() tea.Msg {
			return resultsErrMsg{err: fmt.Errorf("no job URL for selected record")}
		}
	}
	return func() tea.Msg {
		cmd := exec.Command("xdg-open", url)
		if _, err := exec.LookPath("xdg-open"); err != nil {
			cmd = exec.Command("open", url)
		}
		if err := cmd.Start(); err != nil {
			return resultsErrMsg{err: err}
		}
		return nil
	}
}

func buildResultRows(results []api.ResultMeta, width int) []table.Row {
	columnWidths := listColumnWidths(width)
	rows := make([]table.Row, 0, len(results))
	for i, row := range results {
		query := strings.TrimSpace(row.Meta.Query)
		if query == "" {
			query = row.Filename
		}
		location := strings.TrimSpace(row.Meta.Location)
		if location == "" {
			location = "Any Region"
		}
		count := row.Meta.Count
		if count == 0 {
			count = row.Count
		}
		scrapedAt := formatScrapedAt(row.Meta.ScrapedAt)
		filename := shortenFilename(row.Filename, columnWidths.filename)
		rows = append(rows, table.Row{
			fmt.Sprintf("%03d", i+1),
			truncate(query, columnWidths.query),
			fmt.Sprintf("%d", count),
			truncate(location, columnWidths.location),
			truncate(scrapedAt, columnWidths.scraped),
			truncate(filename, columnWidths.filename),
		})
	}
	return rows
}

func buildJobsTable(jobs []api.JobListing, width int) table.Model {
	columnWidths := detailColumnWidths(width)
	t := table.New(
		table.WithColumns(buildDetailColumns(width)),
		table.WithFocused(true),
	)
	t.SetStyles(ui.TableStyles())
	rows := make([]table.Row, 0, len(jobs))
	for _, job := range jobs {
		rows = append(rows, table.Row{
			truncate(displayValue(job.Title, "(untitled)"), columnWidths.title),
			truncate(displayValue(job.CompanyName, "(unknown company)"), columnWidths.company),
			truncate(displayString(job.Source, "-"), columnWidths.source),
			truncate(displayValue(job.LocationText, "Any Region"), columnWidths.location),
			truncate(displayValue(job.PostedAtText, "-"), columnWidths.posted),
		})
	}
	t.SetRows(rows)
	return t
}

func buildDetailColumns(width int) []table.Column {
	columnWidths := detailColumnWidths(width)
	return []table.Column{
		{Title: "Title", Width: columnWidths.title},
		{Title: "Company", Width: columnWidths.company},
		{Title: "Source", Width: columnWidths.source},
		{Title: "Location", Width: columnWidths.location},
		{Title: "Posted", Width: columnWidths.posted},
	}
}

func buildJobDescription(jobs []api.JobListing, index int) string {
	if index < 0 || index >= len(jobs) {
		return ""
	}
	job := jobs[index]
	var b strings.Builder
	b.WriteString("Title: " + displayValue(job.Title, "(untitled)"))
	b.WriteString("\nCompany: " + displayValue(job.CompanyName, "(unknown company)"))
	b.WriteString("\nSource: " + displayString(job.Source, "-"))
	b.WriteString("\nPay: " + formatPay(job.Pay))
	b.WriteString("\nLocation: " + displayValue(job.LocationText, "Any Region"))
	b.WriteString("\nPosted: " + displayValue(job.PostedAtText, "-"))
	if job.JobType != nil && strings.TrimSpace(*job.JobType) != "" {
		b.WriteString("\nJob Type: " + strings.TrimSpace(*job.JobType))
	}
	if job.JobID != nil && strings.TrimSpace(*job.JobID) != "" {
		b.WriteString("\nJob ID: " + strings.TrimSpace(*job.JobID))
	}
	b.WriteString("\nJob URL: " + displayValue(&job.JobURL, "-"))
	if job.CompanyURL != nil && strings.TrimSpace(*job.CompanyURL) != "" {
		b.WriteString("\nCompany URL: " + strings.TrimSpace(*job.CompanyURL))
	}
	b.WriteString("\n\nDescription:\n")
	b.WriteString(displayValue(job.DescriptionText, "No description captured."))
	requirements := strings.TrimSpace(displayValue(job.RequirementsText, ""))
	description := strings.TrimSpace(displayValue(job.DescriptionText, ""))
	if requirements != "" && requirements != description {
		b.WriteString("\n\nRequirements:\n")
		b.WriteString(requirements)
	}
	return b.String()
}

func (r *ResultsModel) openJobDetailCmd() tea.Cmd {
	if len(r.visibleJobs) == 0 {
		return nil
	}
	r.jobDetailViewport = viewport.New(r.innerWidth(), 0)
	r.showJob(r.detailTable.Cursor())
	r.view = jobView
	return nil
}

func buildFullJobDetail(jobs []api.JobListing, index int, width int) string {
	if index < 0 || index >= len(jobs) {
		return ""
	}
	job := jobs[index]
	sep := strings.Repeat("─", max(width, 10))
	var b strings.Builder

	writeField := func(label, value string) {
		if strings.TrimSpace(value) != "" {
			b.WriteString(ui.PanelTitle.Render(label+":") + " " + value + "\n")
		}
	}

	writeField("Title", displayValue(job.Title, "(untitled)"))
	writeField("Company", displayValue(job.CompanyName, "(unknown company)"))
	writeField("Source", displayString(job.Source, "-"))
	writeField("Pay", formatPay(job.Pay))
	writeField("Pay Evidence", displayValue(payEvidence(job.Pay), ""))
	writeField("Location", displayValue(job.LocationText, "Any Region"))
	writeField("Job Type", displayValue(job.JobType, ""))
	writeField("Posted", displayValue(job.PostedAtText, ""))
	writeField("Posted ISO", displayValue(job.PostedAtIso, ""))
	writeField("Alumni Count", displayValue(job.AlumniCount, ""))
	writeField("Job URL", job.JobURL)
	writeField("Apply URL", displayValue(job.ApplyURL, ""))
	writeField("Company URL", displayValue(job.CompanyURL, ""))
	writeField("Job ID", displayValue(job.JobID, ""))

	b.WriteString(ui.MutedText.Render(sep) + "\n")

	desc := strings.TrimSpace(displayValue(job.DescriptionText, ""))
	if desc != "" {
		b.WriteString(ui.PanelTitle.Render("Description:") + "\n" + desc + "\n")
	} else {
		b.WriteString(ui.MutedText.Render("No description captured.") + "\n")
	}

	req := strings.TrimSpace(displayValue(job.RequirementsText, ""))
	if req != "" && req != desc {
		b.WriteString("\n" + ui.MutedText.Render(sep) + "\n")
		b.WriteString(ui.PanelTitle.Render("Requirements:") + "\n" + req + "\n")
	}

	return b.String()
}

func (r *ResultsModel) currentListFilename() string {
	idx := r.table.Cursor()
	if idx < 0 || idx >= len(r.rows) {
		return ""
	}
	return r.rows[idx].Filename
}

func (r *ResultsModel) applyListCursorAfterRefresh() {
	if len(r.rows) == 0 {
		r.table.SetCursor(0)
		r.deleteCursor = -1
		return
	}
	cursor := r.table.Cursor()
	if r.deleteCursor >= 0 {
		cursor = r.deleteCursor
	}
	if cursor < 0 {
		cursor = 0
	}
	if cursor >= len(r.rows) {
		cursor = len(r.rows) - 1
	}
	r.table.SetCursor(cursor)
	r.deleteCursor = -1
}

func renderListHeader(r *ResultsModel) string {
	count := len(r.rows)
	status := "Disconnected"
	statusStyle := ui.ErrorText
	if r.lastError == "" && (r.loaded || r.loading || r.confirmDeleteFilename != "" || r.deletingFilename != "") {
		status = "Connected"
		statusStyle = ui.SuccessText
	}
	header := ui.PanelTitle.Render("DATA REPOSITORIES")
	summary := fmt.Sprintf("Datasets: %d", count)
	meta := "API: " + statusStyle.Render(status)
	return header + "\n" + ui.MetaText.Render(summary+"  "+meta)
}

func renderListBody(r *ResultsModel) string {
	if r.loading {
		if r.loaded && len(r.rows) > 0 {
			notice := ui.MutedText.Render("Querying data store...")
			return lipgloss.JoinVertical(lipgloss.Left, notice, r.table.View())
		}
		return ui.MutedText.Render("Querying data store...")
	}
	if r.lastError != "" {
		return ui.ErrorText.Render("API error: " + r.lastError + " (r: retry)")
	}
	if r.loaded && len(r.rows) == 0 {
		return ui.MutedText.Render("No result JSON files found")
	}
	if !r.loaded {
		return ui.MutedText.Render("Press r to load results")
	}
	return r.table.View()
}

func renderDetailHeader(r *ResultsModel) string {
	meta := r.detailResult.Meta
	query := strings.TrimSpace(meta.Query)
	if query == "" {
		query = "(unknown query)"
	}
	location := strings.TrimSpace(meta.Location)
	if location == "" {
		location = "Any Region"
	}
	count := len(r.visibleJobs)
	filters := formatFilters(meta.Filters)
	if filters == "" {
		filters = "None"
	}
	header := ui.PanelTitle.Render("RESULT FILE")
	lines := []string{
		ui.MetaText.Render("File: " + r.detailFilename),
		ui.MetaText.Render("Query: " + query),
		ui.MetaText.Render("Location: " + location),
		ui.MetaText.Render("Sources: " + formatSourceRuns(meta) + "  Records: " + fmt.Sprintf("%d", count)),
		ui.MetaText.Render("Filters: " + filters),
	}
	if skipped := skippedSources(meta); skipped != "" {
		lines = append(lines, ui.WarningText.Render("Skipped: "+skipped))
	}
	return header + "\n" + strings.Join(lines, "\n")
}

func buildListColumns(width int) []table.Column {
	widths := listColumnWidths(width)
	return []table.Column{
		{Title: "ID", Width: widths.id},
		{Title: "Query", Width: widths.query},
		{Title: "Jobs", Width: widths.jobs},
		{Title: "Location", Width: widths.location},
		{Title: "Scraped", Width: widths.scraped},
		{Title: "Filename", Width: widths.filename},
	}
}

type listWidths struct {
	id       int
	query    int
	jobs     int
	location int
	scraped  int
	filename int
}

func listColumnWidths(width int) listWidths {
	w := max(width-10, 40)
	widths := listWidths{
		id:       3,
		jobs:     5,
		location: 12,
		scraped:  12,
	}
	remaining := w - (widths.id + widths.jobs + widths.location + widths.scraped)
	if remaining < 20 {
		widths.query = 10
		widths.filename = max(remaining-10, 8)
		return widths
	}
	widths.query = max(remaining/2, 12)
	widths.filename = max(remaining-widths.query, 12)
	return widths
}

type detailWidths struct {
	title    int
	company  int
	source   int
	location int
	posted   int
}

func detailColumnWidths(width int) detailWidths {
	w := max(width-10, 30)
	widths := detailWidths{posted: 10, source: 9}
	remaining := w - widths.posted - widths.source
	if remaining < 20 {
		widths.title = 10
		widths.company = 8
		widths.location = max(remaining-18, 6)
		return widths
	}
	widths.title = max(remaining/2, 12)
	widths.company = max(remaining/4, 10)
	widths.location = max(remaining-widths.title-widths.company, 8)
	return widths
}

func formatScrapedAt(value string) string {
	v := strings.TrimSpace(value)
	if v == "" {
		return "-"
	}
	if t, err := time.Parse(time.RFC3339, v); err == nil {
		return t.Format("Jan 02 15:04")
	}
	return truncate(v, 16)
}

func shortenFilename(filename string, limit int) string {
	if limit <= 0 {
		return ""
	}
	if len(filename) <= limit {
		return filename
	}
	if limit <= 6 {
		return truncate(filename, limit)
	}
	prefix := max(limit-6, 1)
	return filename[:prefix] + "..." + filename[len(filename)-3:]
}

func formatFilters(filters api.Filters) string {
	parts := []string{}
	if len(filters.ExperienceLevel) > 0 {
		parts = append(parts, "exp="+strings.Join(filters.ExperienceLevel, ","))
	}
	if filters.RemoteOnly != nil {
		if *filters.RemoteOnly {
			parts = append(parts, "remote=true")
		} else {
			parts = append(parts, "remote=false")
		}
	}
	if filters.PostedWithin != nil && strings.TrimSpace(*filters.PostedWithin) != "" {
		parts = append(parts, "posted="+strings.TrimSpace(*filters.PostedWithin))
	}
	if len(filters.JobType) > 0 {
		parts = append(parts, "type="+strings.Join(filters.JobType, ","))
	}
	return strings.Join(parts, " | ")
}

func displayValue(value *string, fallback string) string {
	if value == nil {
		return fallback
	}
	trimmed := strings.TrimSpace(*value)
	if trimmed == "" {
		return fallback
	}
	return trimmed
}

func displayString(value string, fallback string) string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return fallback
	}
	return trimmed
}

func truncate(value string, max int) string {
	if len(value) <= max {
		return value
	}
	if max <= 3 {
		return value[:max]
	}
	return value[:max-3] + "..."
}

// The board outcomes recorded with the run. Older run files only have the
// comma-joined name of the sources that returned jobs.
func formatSourceRuns(meta api.SearchMeta) string {
	if len(meta.Sources) == 0 {
		return displayString(meta.Source, "-")
	}
	parts := make([]string, 0, len(meta.Sources))
	for _, run := range meta.Sources {
		if run.Status == "ok" {
			parts = append(parts, fmt.Sprintf("%s %d", run.Source, run.Count))
		} else {
			parts = append(parts, run.Source+" skipped")
		}
	}
	return strings.Join(parts, "  ")
}

func skippedSources(meta api.SearchMeta) string {
	parts := []string{}
	for _, run := range meta.Sources {
		if run.Status != "ok" {
			parts = append(parts, run.Source+": "+displayString(run.Error, "no reason recorded"))
		}
	}
	return strings.Join(parts, " | ")
}

// Figures are only shown when the board published them; prose stays evidence.
func formatPay(pay *api.PayInfo) string {
	if pay == nil {
		return "-"
	}
	if pay.Amount == nil {
		return pay.Kind
	}
	figures := []string{}
	for _, value := range []*float64{pay.Amount.Min, pay.Amount.Max} {
		if value != nil {
			figure := strconv.FormatFloat(*value, 'f', -1, 64)
			if len(figures) == 0 || figures[0] != figure {
				figures = append(figures, figure)
			}
		}
	}
	if len(figures) == 0 {
		return pay.Kind
	}
	out := pay.Kind + ": " + pay.Amount.Currency + " " + strings.Join(figures, " - ")
	if pay.Amount.Period != "" && pay.Amount.Period != "unknown" {
		out += " / " + pay.Amount.Period
	}
	return out
}

func payEvidence(pay *api.PayInfo) *string {
	if pay == nil {
		return nil
	}
	return pay.Evidence
}
