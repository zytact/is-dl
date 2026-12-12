package model

import "github.com/zytact/is-dl-tui/api"

type mockClient struct {
	startScrapeErr error
	abortScrapeErr error
	getResultOut   *api.ResultFile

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
	return nil, nil
}

func (m *mockClient) GetResult(filename string) (*api.ResultFile, error) {
	m.getResultCalls++
	return m.getResultOut, nil
}

func (m *mockClient) DeleteResult(filename string) error {
	return nil
}

func (m *mockClient) ExportZIP(destDir string) (string, error) {
	return "", nil
}
