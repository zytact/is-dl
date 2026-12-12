# Job notes

Keep markdown and binary attachments beside a job without tying them to an application record.

## Sub-features

- Add note text inline, from stdin, or from a file.
- Preserve the note body byte for byte.
- Fill company and role from a saved run.
- Edit body, title, or URL in place, preserving the note id, path, and creation date.
- Report unchanged edits without rewriting the file.
- Keep the `$EDITOR` draft and print its path when the editor fails or the save after it fails.
- List, show, locate, and remove notes.
- Read a note whose front matter does not parse as if it had none, so it never hides the other notes, and refuse to edit it.
- Copy attachments unchanged while sanitizing their names.
- Separate jobs by source when numeric ids collide.

## How to get to it (user POV)

Use a job id from a saved run and run `is-dl notes add <jobId>`. Notes may be created before applying. Attach a brief with `notes attach`.

## Driving it with the CLI harness

Use the launched session, `$EV`, and a nonempty saved Unstop search from the search recipe.

```bash
D=.agents/skills/verify-is-dl/scripts/drive.sh
JOB_ID="$(node -e 'const v=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")); process.stdout.write(v.jobs[0].jobId)' "$EV/search.json")"
printf 'Hiring process\n\nTechnical screen first.  \n' >"$EV/note-input.md"
printf 'brief bytes\n' >"$EV/take home.txt"

$D notes add "$JOB_ID" --source unstop --url https://example.com/brief --file "$EV/note-input.md" --json >"$EV/note-add.json"
$D notes attach "$JOB_ID" --source unstop --file "$EV/take home.txt" --json >"$EV/note-attach.json"
$D notes show "$JOB_ID" --source unstop --json >"$EV/note-show.json"
NOTE_ID="$(node -e 'const v=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")); process.stdout.write(v.note.noteId)' "$EV/note-add.json")"
$D notes edit "$JOB_ID" --source unstop --note "$NOTE_ID" --title 'After the call' --json >"$EV/note-title-edit.json"
$D notes edit "$JOB_ID" --source unstop --note "$NOTE_ID" --file "$EV/note-input.md" --json >"$EV/note-unchanged.json"
$D notes edit "$JOB_ID" --source unstop --note "$NOTE_ID" --url https://example.com/brief --json >"$EV/note-url.json"
$D notes edit "$JOB_ID" --source unstop --note "$NOTE_ID" --url ' ' --json >"$EV/note-blank-url.json"
$D notes edit "$JOB_ID" --source unstop --note "$NOTE_ID" --url ' ' --json >"$EV/note-blank-url-again.json"
VISUAL='' EDITOR='sed -i s/first/next/' $D --tty notes edit "$JOB_ID" --source unstop --note "$NOTE_ID" --json >"$EV/note-editor.json"
$D notes show "$JOB_ID" --source unstop --note "$NOTE_ID" --json >"$EV/note-after.json"
NOTE_FILE="$(node -e 'const v=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")); process.stdout.write(v.notes[0].file)' "$EV/note-after.json")"
VISUAL='' EDITOR="printf 'draft to keep\n' > note.md && rm '$NOTE_FILE' && true" $D --tty notes edit "$JOB_ID" --source unstop --note "$NOTE_ID" --quiet >"$EV/note-failed-save.txt"
echo "exit $?" >>"$EV/note-failed-save.txt"
```

A note with broken front matter, beside a good one on another job:

```bash
$D notes add 1 --source unstop --text 'good note' --json >"$EV/good-add.json"
$D notes add 2 --source unstop --text 'other' --json >"$EV/broken-add.json"
BROKEN="$(node -e 'const v=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")); process.stdout.write(v.note.file)' "$EV/broken-add.json")"
printf -- '---\ntitle: [unclosed\n---\n# Offer call\n' >"$BROKEN"
$D notes list --json >"$EV/broken-list.json"
$D notes show 2 --source unstop --json >"$EV/broken-show.json"
cp "$BROKEN" "$EV/broken-before.md"
$D notes edit 2 --source unstop --text 'replaced' --json >"$EV/broken-edit.json" 2>"$EV/broken-edit.err"; echo "exit $?" >>"$EV/broken-edit.err"
```

### Proof

`note-show.json` reports the note and attachment under `unstop:jobId`. The note file body exactly matches `note-input.md`, including the trailing spaces and final newline. The attached file is named `take-home.txt`, and a byte comparison with the input succeeds.

The title edit keeps the body and file path. Repeating the original body returns `changed: false`. Setting `--url` returns `changed: true` with that url. The first blank `--url` then returns `changed: true` and `url: null`, the second returns `changed: false`, and `notes show` agrees with both. The TTY editor changes `first` to `next`, and the final note retains its id, path, creation date, and updated title.

This edit runs last because it deletes the note while the editor is open. `note-failed-save.txt` contains `No note "<noteId>" for unstop:<jobId>. Draft kept at <file>.` and `exit 1`, and the named draft file still holds `draft to keep`. Delete the draft's `is-dl-note-*` directory afterwards.

The broken-front-matter `list` and `show` exit 0. `broken-list.json` lists the good note and the broken one. The broken note has title `Offer call`, body `# Offer call\n`, and a `createdAt` read from its note id. The edit exits 1. `broken-edit.json` holds `ok: false` and an error that names the file and says its front matter is not valid YAML, and the file still matches `broken-before.md`.

## Gotchas

- The source, job id, and note id come from the path. Front matter does not carry identity.
- Front matter that YAML cannot parse, or that is not a mapping, reads as empty. The title comes from the body and `createdAt` from the note id. `notes edit` refuses a note whose front matter YAML cannot parse, before any editor opens, so the user fixes it by hand. `notes edit` accepts a non-mapping block and replaces it with fresh front matter.
- `notes add` needs a saved run unless `--source` supplies the board.
- A title or URL-only edit leaves the body alone. Otherwise `--text` or `--file` supplies the body, a pipe supplies stdin, or a TTY opens `VISUAL` before `EDITOR`.
- Use `drive.sh --tty` for full-session notes. `cli.sh --tty` uses separate CLI-only state. Python 3 and the chosen editor are prerequisites for the TTY recipe.
- Editing a job with multiple notes requires `--note <noteId>`.
- A blank `--title` or `--url` reads back as no value: the title falls back to the body's first line and the url to null. `changed` compares how the note reads before and after the edit, and the returned note is what the file now reads as.
- Attachment names are sanitized rather than rejected.
- Note ids and job ids accept only `[A-Za-z0-9._-]` because they become path segments.
