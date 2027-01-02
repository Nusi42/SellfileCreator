# Pre-Release Checklist

This file is generated and maintained by `scripts/release/run-release-notes-catchup.sh`
(or its PowerShell twin `run-release-notes-catchup.ps1` on Windows),
which runs Claude worker/reducer agents during a release-notes pass and mechanically
prepends a `## v<version> — <date>` section of maintainer review items (prompts:
`docs/CREATE-RELEASE-NOTES.md`, `docs/CREATE-RELEASE-NOTES-WORKER.md`). It is a working
document, not an archive — act on items and delete them once handled. Newest section on top.

## Open follow-ups (carried over)

Distilled from the v1.0.9–v1.0.14 sections (all shipped). Routine "verify shipped
feature" notes were reviewed and removed; only still-open, actionable items remain.
Each was re-confirmed against current code.

- **WMDE table styling workaround** — markdown editors override `@uiw/react-md-editor`'s hardcoded table CSS with MUI vars ([src/components/NoteDialog.tsx:5752](src/components/NoteDialog.tsx#L5752), [src/components/HelpDialog.tsx:282](src/components/HelpDialog.tsx#L282)). Fragile if WMDE changes its table markup/classes; revisit for a sturdier approach. (2b5cd0a3)
