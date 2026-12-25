package model

import "github.com/zytact/is-dl-tui/api"

type mockClient struct {
	startScrapeErr error
	abortScrapeErr error
	getResultOut   *api.ResultFile
	listResultsOut []api.ResultMeta
	listResultsErr error
	deleteErr      error
	exportPath     string

	startScrapeCalled bool
	startScrapeOpts   api.ScrapeOptions

	getResultCalls int
}

func (m *mockClient) StartScrape(opts api.ScrapeOptions) error {
	m.startScrapeCalled = true
	m.startScrapeOpts = opts
	return m.startScrapeErr
}

func (m *mockClient) AbortScrape() error {
	return m.abortScrapeErr
}

func (m *mockClient) ListResults() ([]api.ResultMeta, error) {
	return m.listResultsOut, m.listResultsErr
}

func (m *mockClient) GetResult(filename string) (*api.ResultFile, error) {
	m.getResultCalls++
	return m.getResultOut, nil
}

func (m *mockClient) DeleteResult(filename string) error {
	return m.deleteErr
}

func (m *mockClient) ExportZIP(destDir string) (string, error) {
	return m.exportPath, nil
}
