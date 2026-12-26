# Resume pipeline

Select verbatim facts from YAML into a named one-page resume variant, render LaTeX, build a PDF, and check that expected text survives extraction.

## Sub-features

- Initialize the preamble, resume facts, and variants templates.
- Parse inline bold and link markup during schema loading.
- Select sections and tagged items for one or all variants.
- Check project structure without compiling.
- Build with Tectonic, reject more than one page, and run pdftotext extraction checks.
- Resolve input and output directories through flags, environment, config, and XDG defaults.

## How to get to it (user POV)

Run `is-dl resume init`, edit the three files under the reported input directory, then run `resume check` and `resume build --variant <name>`.

## Driving it with the CLI harness

```bash
D=.agents/skills/verify-is-dl/scripts/drive.sh

$D resume path --json >"$EV/resume-path.json"
$D resume init --json >"$EV/resume-init.json"
$D resume check --json >"$EV/resume-check.json"
$D resume build --variant default --json >"$EV/resume-build.json"
```

### Proof

Initialization creates `preamble.tex`, `resume.yaml`, and `variants.yaml` inside the isolated config root. Check reports the expected variant and item count. A full build reports one page, an extraction result with `ok: true`, and a PDF at `resume/build/<variant>/resume.pdf` inside the isolated data root. `pdftotext` output contains the configured name and the selected content verbatim.

## Gotchas

- `resume check` needs no Tectonic. A PDF build needs both `tectonic` and `pdftotext`.
- A fresh isolated Tectonic cache needs network access to download its resource bundle. First builds can take longer; an existing resource cache can be copied into the isolated cache without changing the host cache.
- The pipeline selects existing prose. It never writes or rewrites resume sentences.
- Invalid inline markup fails while loading YAML.
- A `{` or `}` in a contact `url`, `rightUrl` or `[text](url)` is percent-encoded as `%7B` and `%7D`. To prove it, set a contact `url` to `"https://example.com/a}b{c"`, build, and the PDF's link points at `https://example.com/a%7Db%7Bc`. Links sit in compressed object streams, so inflate each stream with zlib before searching for `/URI`. Unescaped, the brace closed the `\href` and the rest of the URL was typeset as text.
- A good build leaves its `.aux` in `<variant>/.build/`, so repeating it takes one TeX pass instead of two. No other intermediate file carries over. To prove a bad `.aux` can't block a build, write junk into it and build again. The build passes.
- The `.tex`, `.log`, `.aux` and overflow probes land in `<variant>/.build/`. Preserve them when diagnosing a failure. Overflow detection uses binary search across `1..sections-1`, and `resume build --all` compiles up to 4 variants concurrently and reports every failing variant together.
- A build that fails a gate never replaces `<variant>/resume.pdf`, so compare its hash before and after to prove the last good PDF survived.
